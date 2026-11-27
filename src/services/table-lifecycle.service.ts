import { and, eq, lte, ne, or } from "drizzle-orm";
import { db } from "../db";
import { orders, qrSessions, tables } from "../db/schema";
import { TABLE_CLEANING_DURATION_MS } from "../utils/constants";
import { eventHub } from "./events.service";

const cleaningTimers = new Map<string, NodeJS.Timeout>();

export function cancelTableCleaningTimer(tableId: string): void {
  const existing = cleaningTimers.get(tableId);
  if (existing) {
    clearTimeout(existing);
    cleaningTimers.delete(tableId);
  }
}

export function scheduleTableCleaningTimer(
  tableId: string,
  delayMs = TABLE_CLEANING_DURATION_MS
): void {
  cancelTableCleaningTimer(tableId);
  const timer = setTimeout(() => {
    cleaningTimers.delete(tableId);
    void completeTableCleaningIfElapsed(tableId);
  }, Math.max(0, delayMs));
  cleaningTimers.set(tableId, timer);
}

export async function markTableOccupied(tableId: string): Promise<void> {
  cancelTableCleaningTimer(tableId);
  const now = new Date();
  const [updated] = await db
    .update(tables)
    .set({ status: "OCCUPIED", updatedAt: now })
    .where(eq(tables.id, tableId))
    .returning();

  if (updated) {
    eventHub.broadcast("table.updated", { table: updated });
  }
}

export async function completeTableCleaningIfElapsed(tableId: string): Promise<void> {
  const now = new Date();
  const [updated] = await db
    .update(tables)
    .set({ status: "AVAILABLE", updatedAt: now })
    .where(and(eq(tables.id, tableId), eq(tables.status, "CLEANING")))
    .returning();

  if (updated) {
    await db
      .update(qrSessions)
      .set({ closedAt: now })
      .where(eq(qrSessions.tableId, tableId));
    eventHub.broadcast("table.updated", { table: updated });
  }
}

/**
 * Re-evaluates a Dine-In table's status whenever one of its orders changes status or payment.
 * - If any non-cancelled order is still unfinished (status != COMPLETED) OR unpaid (paymentStatus != PAID),
 *   the table stays OCCUPIED.
 * - Once all orders for the table are finished and paid, the table transitions to CLEANING for 10 minutes,
 *   then automatically becomes AVAILABLE.
 */
export async function syncTableAfterOrderChange(
  tableId: string,
  wasFinishedAndPaid: boolean
): Promise<void> {
  const activeOrders = await db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.tableId, tableId),
        ne(orders.status, "CANCELLED"),
        or(ne(orders.status, "COMPLETED"), ne(orders.paymentStatus, "PAID"))
      )
    )
    .limit(1);

  if (activeOrders.length > 0) {
    await markTableOccupied(tableId);
    return;
  }

  const now = new Date();
  if (wasFinishedAndPaid) {
    const [updated] = await db
      .update(tables)
      .set({ status: "CLEANING", updatedAt: now })
      .where(eq(tables.id, tableId))
      .returning();

    if (updated) {
      await db
        .update(qrSessions)
        .set({ closedAt: now })
        .where(eq(qrSessions.tableId, tableId));
      scheduleTableCleaningTimer(tableId, TABLE_CLEANING_DURATION_MS);
      eventHub.broadcast("table.updated", { table: updated });
    }
    return;
  }

  // If the last active order was cancelled (nothing to clean), return OCCUPIED -> AVAILABLE
  const [updated] = await db
    .update(tables)
    .set({ status: "AVAILABLE", updatedAt: now })
    .where(and(eq(tables.id, tableId), eq(tables.status, "OCCUPIED")))
    .returning();

  if (updated) {
    cancelTableCleaningTimer(tableId);
    eventHub.broadcast("table.updated", { table: updated });
  }
}

export async function sweepExpiredCleaningTables(): Promise<void> {
  const cutoff = new Date(Date.now() - TABLE_CLEANING_DURATION_MS);
  const expired = await db
    .select({ id: tables.id })
    .from(tables)
    .where(and(eq(tables.status, "CLEANING"), lte(tables.updatedAt, cutoff)));

  for (const row of expired) {
    await completeTableCleaningIfElapsed(row.id);
  }
}

export function startTableCleaningSweeper(): void {
  void sweepExpiredCleaningTables().catch((err) =>
    console.error("[table-lifecycle] Initial cleaning sweep failed:", err)
  );
  setInterval(() => {
    void sweepExpiredCleaningTables().catch((err) =>
      console.error("[table-lifecycle] Cleaning sweep failed:", err)
    );
  }, 30_000);
}
