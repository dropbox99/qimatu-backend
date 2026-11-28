import type { NextFunction, Request, Response } from "express";
import { and, asc, desc, eq, ne, or } from "drizzle-orm";
import { db } from "../db";
import {
  cafeSettings,
  orderItems,
  orders,
  orderStatusLogs,
  payments,
  printJobs,
  qrCodes,
  qrSessions,
  staffUsers,
  tables,
  waiterTips,
  zones,
} from "../db/schema";
import { env } from "../config/env";
import { authenticateStaff, revokeStaffCookie } from "../services/auth.service";
import { eventHub } from "../services/events.service";
import { getCafeSettingsRow } from "../services/pricing.service";
import { dispatchPrintJobById, queueAndDispatchPrintJob } from "../services/printer.service";
import {
  generateQrSvg,
  getNextDailyRotationIso,
  readDemoTokenCache,
  readQrRotationState,
  rotateAllQrCodes,
  rotateChannelQr,
  rotateTableQr,
} from "../services/qr.service";
import {
  cancelTableCleaningTimer,
  scheduleTableCleaningTimer,
  sweepExpiredCleaningTables,
  syncTableAfterOrderChange,
} from "../services/table-lifecycle.service";
import {
  formatMoney,
  generateReceiptNumber,
  setStaffCookie,
} from "../utils/common";
import {
  ALLOWED_ORDER_TRANSITIONS,
  STAFF_COOKIE_NAME,
  TABLE_CLEANING_DURATION_MS,
  type OrderStatus,
  type PaymentStatus,
} from "../utils/constants";
import {
  createTableSchema,
  createZoneSchema,
  payOrderSchema,
  rotateQrSchema,
  staffLoginSchema,
  toggleOrderItemPreparedSchema,
  updateCafeSettingsSchema,
  updateOrderStatusSchema,
  updateTableStatusSchema,
  uuidParamSchema,
} from "../utils/zod/admin.schema";
import { hydrateOrdersWithItems } from "./order.function";

// ============================================================================
// Staff Auth
// ============================================================================

export async function staffLogin(req: Request, res: Response, next: NextFunction) {
  try {
    const body = staffLoginSchema.parse(req.body);
    const auth = await authenticateStaff(body.username, body.pin);
    if (!auth) {
      res.status(401).json({ error: "INVALID_CREDENTIALS", message: "Invalid username or PIN." });
      return;
    }

    setStaffCookie(res, auth.signedCookie);
    res.json({ staff: auth.staff });
  } catch (err) {
    next(err);
  }
}

export function staffLogout(req: Request, res: Response) {
  const rawCookie = req.cookies?.[STAFF_COOKIE_NAME] as string | undefined;
  revokeStaffCookie(rawCookie);
  res.clearCookie(STAFF_COOKIE_NAME, { path: "/" });
  res.json({ ok: true });
}

export function getCurrentStaff(req: Request, res: Response) {
  res.json({ staff: req.staff });
}

export function streamStaffEvents(req: Request, res: Response) {
  const unsubscribe = eventHub.subscribe(res, "staff");
  req.on("close", unsubscribe);
}

// ============================================================================
// Orders, KDS & Cashier Payments
// ============================================================================

export async function listAdminOrders(req: Request, res: Response, next: NextFunction) {
  try {
    const settings = await getCafeSettingsRow();
    const currencyCode = settings.currencyCode.trim();
    const statusFilter = req.query.status as OrderStatus | undefined;
    const paymentFilter = req.query.paymentStatus as PaymentStatus | undefined;
    const stationFilter = req.query.prepStation as string | undefined;

    const conditions = [];
    if (statusFilter) {
      conditions.push(eq(orders.status, statusFilter));
    }
    if (paymentFilter) {
      conditions.push(eq(orders.paymentStatus, paymentFilter));
    }

    const orderRows = await db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        orderType: orders.orderType,
        tableId: orders.tableId,
        tableNumber: tables.tableNumber,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        customerName: orders.customerName,
        customerNote: orders.customerNote,
        subtotalAmount: orders.subtotalAmount,
        serviceChargeAmount: orders.serviceChargeAmount,
        taxAmount: orders.taxAmount,
        discountAmount: orders.discountAmount,
        totalAmount: orders.totalAmount,
        billPrintedAt: orders.billPrintedAt,
        readyAt: orders.readyAt,
        completedAt: orders.completedAt,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .leftJoin(tables, eq(tables.id, orders.tableId))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(orders.createdAt))
      .limit(100);

    const enriched = await hydrateOrdersWithItems(orderRows, currencyCode, stationFilter);
    res.json({ orders: enriched });
  } catch (err) {
    next(err);
  }
}

export async function updateOrderStatus(req: Request, res: Response, next: NextFunction) {
  try {
    const orderId = uuidParamSchema.parse(req.params.id);
    const body = updateOrderStatusSchema.parse(req.body);

    const [existing] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!existing) {
      res.status(404).json({ error: "ORDER_NOT_FOUND", message: "Order not found." });
      return;
    }

    const allowed = ALLOWED_ORDER_TRANSITIONS[existing.status] ?? [];
    if (!allowed.includes(body.status)) {
      res.status(400).json({
        error: "INVALID_STATUS_TRANSITION",
        message: `Cannot transition order from ${existing.status} to ${body.status}.`,
      });
      return;
    }

    const staffRole = req.staff!.role;
    if (
      (staffRole === "BARISTA" || staffRole === "KITCHEN") &&
      (body.status === "SERVED" || body.status === "COMPLETED")
    ) {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "Kitchen and Barista can only advance orders up to READY. Waiter serves orders to the table.",
      });
      return;
    }
    if (
      staffRole === "SERVER" &&
      !(
        (existing.status === "READY" && body.status === "SERVED") ||
        (existing.status === "SERVED" && body.status === "COMPLETED")
      )
    ) {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "Waiter (Staff) can mark READY orders as SERVED or complete SERVED orders.",
      });
      return;
    }
    if (
      staffRole === "SERVER" &&
      existing.servedByStaffId &&
      existing.servedByStaffId !== req.staff!.id
    ) {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "This table order is assigned to another waiter.",
      });
      return;
    }

    if (body.status === "READY") {
      const itemsForOrder = await db
        .select({ id: orderItems.id, isPrepared: orderItems.isPrepared })
        .from(orderItems)
        .where(eq(orderItems.orderId, existing.id));

      const remaining = itemsForOrder.filter((it) => !it.isPrepared).length;
      if (remaining > 0) {
        res.status(400).json({
          error: "ITEMS_NOT_PREPARED",
          message: `Cannot mark order READY yet — ${remaining} item(s) still unchecked.`,
        });
        return;
      }
    }

    const logNote =
      body.note ??
      (existing.orderType === "DINE_IN" && body.status === "SERVED"
        ? "Order served to table — awaiting guest confirmation"
        : existing.orderType === "DINE_IN" && body.status === "COMPLETED"
        ? "Order completed by staff"
        : null);

    const now = new Date();
    const [updated] = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(orders)
        .set({
          status: body.status,
          readyAt: body.status === "READY" ? now : existing.readyAt,
          servedAt: body.status === "SERVED" ? now : existing.servedAt,
          completedAt: body.status === "COMPLETED" ? now : existing.completedAt,
          servedByStaffId:
            (body.status === "SERVED" || body.status === "COMPLETED") &&
            existing.orderType === "DINE_IN"
              ? existing.servedByStaffId ?? req.staff!.id
              : existing.servedByStaffId,
          updatedAt: now,
        })
        .where(eq(orders.id, existing.id))
        .returning();

      await tx.insert(orderStatusLogs).values({
        orderId: existing.id,
        fromStatus: existing.status,
        toStatus: body.status,
        changedByStaffId: req.staff!.id,
        note: logNote,
      });

      return [row];
    });

    let printJob = null;
    if (body.status === "READY") {
      printJob = await queueAndDispatchPrintJob(existing.id, "CUSTOMER_BILL");
    }

    if (updated.tableId) {
      await syncTableAfterOrderChange(
        updated.tableId,
        updated.status === "COMPLETED" && updated.paymentStatus === "PAID"
      );
    }

    eventHub.broadcast(
      "order.status_changed",
      {
        orderId: updated.id,
        orderNumber: updated.orderNumber,
        fromStatus: existing.status,
        toStatus: updated.status,
        paymentStatus: updated.paymentStatus,
        billPrintedAt: printJob?.printedAt ?? updated.billPrintedAt,
        printJobStatus: printJob?.status ?? null,
      },
      updated.orderNumber
    );

    res.json({ order: updated, printJob });
  } catch (err) {
    next(err);
  }
}

export async function toggleOrderItemPrepared(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const orderItemId = uuidParamSchema.parse(req.params.id);
    const body = toggleOrderItemPreparedSchema.parse(req.body);

    const [item] = await db
      .select({
        id: orderItems.id,
        orderId: orderItems.orderId,
        prepStation: orderItems.prepStation,
        orderNumber: orders.orderNumber,
        orderStatus: orders.status,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(eq(orderItems.id, orderItemId))
      .limit(1);

    if (!item) {
      res.status(404).json({ error: "ORDER_ITEM_NOT_FOUND", message: "Order item not found." });
      return;
    }

    if (item.orderStatus !== "PREPARING") {
      res.status(400).json({
        error: "ORDER_NOT_PREPARING",
        message: "Items can only be checked off while the order is in PREPARING status.",
      });
      return;
    }

    const role = req.staff!.role;
    if (role === "BARISTA" && item.prepStation !== "BARISTA") {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "Barista can only check off drink (BARISTA) items.",
      });
      return;
    }
    if (role === "KITCHEN" && item.prepStation === "BARISTA") {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "Kitchen can only check off food/pastry (KITCHEN / PASTRY) items.",
      });
      return;
    }

    const now = new Date();
    const [updated] = await db
      .update(orderItems)
      .set({
        isPrepared: body.isPrepared,
        preparedAt: body.isPrepared ? now : null,
      })
      .where(eq(orderItems.id, item.id))
      .returning();

    eventHub.broadcast(
      "order.status_changed",
      {
        orderId: item.orderId,
        orderNumber: item.orderNumber,
        orderItemId: updated.id,
        isPrepared: updated.isPrepared,
      },
      item.orderNumber
    );

    res.json({ item: updated });
  } catch (err) {
    next(err);
  }
}

export async function payOrder(req: Request, res: Response, next: NextFunction) {
  try {
    const orderId = uuidParamSchema.parse(req.params.id);
    const body = payOrderSchema.parse(req.body);

    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);

    if (!order) {
      res.status(404).json({ error: "ORDER_NOT_FOUND", message: "Order not found." });
      return;
    }
    if (order.paymentStatus === "PAID") {
      res.status(400).json({ error: "ALREADY_PAID", message: "Order is already paid." });
      return;
    }
    if (order.status === "CANCELLED") {
      res.status(400).json({ error: "ORDER_CANCELLED", message: "Cannot pay a cancelled order." });
      return;
    }
    if (order.orderType === "DINE_IN" && order.status !== "COMPLETED") {
      res.status(400).json({
        error: "ORDER_NOT_COMPLETED",
        message: "Dine-In orders can only be marked as paid after the order is COMPLETED.",
      });
      return;
    }
    if (order.orderType === "DINE_IN" && !order.billHandedAt) {
      res.status(400).json({
        error: "BILL_NOT_HANDED",
        message: "Waiter must hand the bill to the guest before payment can be processed.",
      });
      return;
    }
    if (
      order.orderType === "TAKEAWAY" &&
      order.status !== "READY" &&
      order.status !== "COMPLETED"
    ) {
      res.status(400).json({
        error: "ORDER_NOT_READY",
        message: "Take-Away orders can only be marked as paid once READY or COMPLETED.",
      });
      return;
    }

    const [orderTip] = await db
      .select({ amount: waiterTips.amount })
      .from(waiterTips)
      .where(eq(waiterTips.orderId, order.id))
      .limit(1);

    const tipAmount = orderTip?.amount ?? 0;
    const finalAmountDue = Math.max(0, order.totalAmount - body.discountAmount) + tipAmount;
    const amountTendered =
      body.method === "CASH" ? (body.amountTendered ?? finalAmountDue) : finalAmountDue;

    if (amountTendered < finalAmountDue) {
      res.status(400).json({
        error: "INSUFFICIENT_PAYMENT",
        message: `Amount tendered (${amountTendered}) is less than amount due (${finalAmountDue}).`,
      });
      return;
    }

    const changeAmount = amountTendered - finalAmountDue;
    const receiptNumber = generateReceiptNumber();
    const now = new Date();

    const { payment, updatedOrder } = await db.transaction(async (tx) => {
      const [payRow] = await tx
        .insert(payments)
        .values({
          orderId: order.id,
          receiptNumber,
          method: body.method,
          amountDue: finalAmountDue,
          amountTendered,
          changeAmount,
          referenceCode: body.referenceCode ?? null,
          cashierStaffId: req.staff!.id,
          paidAt: now,
        })
        .returning();

      const nextStatus = order.status === "READY" ? "COMPLETED" : order.status;
      const [ordRow] = await tx
        .update(orders)
        .set({
          discountAmount: body.discountAmount,
          totalAmount: finalAmountDue,
          paymentStatus: "PAID",
          status: nextStatus,
          completedAt: nextStatus === "COMPLETED" ? now : order.completedAt,
          updatedAt: now,
        })
        .where(eq(orders.id, order.id))
        .returning();

      if (nextStatus !== order.status) {
        await tx.insert(orderStatusLogs).values({
          orderId: order.id,
          fromStatus: order.status,
          toStatus: nextStatus,
          changedByStaffId: req.staff!.id,
          note: `Paid via ${body.method} (${receiptNumber})`,
        });
      }

      return { payment: payRow, updatedOrder: ordRow };
    });

    let printJob = null;
    if (body.printPaidReceipt) {
      printJob = await queueAndDispatchPrintJob(order.id, "PAYMENT_RECEIPT");
    }

    if (updatedOrder.tableId) {
      await syncTableAfterOrderChange(
        updatedOrder.tableId,
        updatedOrder.status === "COMPLETED" && updatedOrder.paymentStatus === "PAID"
      );
    }

    eventHub.broadcast(
      "order.paid",
      {
        orderId: updatedOrder.id,
        orderNumber: updatedOrder.orderNumber,
        paymentStatus: updatedOrder.paymentStatus,
        status: updatedOrder.status,
        receiptNumber: payment.receiptNumber,
        method: payment.method,
      },
      updatedOrder.orderNumber
    );

    res.status(201).json({ payment, order: updatedOrder, printJob });
  } catch (err) {
    next(err);
  }
}

// ============================================================================
// Floor Zones, Tables & QR Code Management
// ============================================================================

export async function listTablesAndQr(req: Request, res: Response, next: NextFunction) {
  try {
    await sweepExpiredCleaningTables();
    const settings = await getCafeSettingsRow();
    const currencyCode = settings.currencyCode.trim();

    const allZones = await db
      .select()
      .from(zones)
      .where(eq(zones.isActive, true))
      .orderBy(asc(zones.sortOrder), asc(zones.name));

    const allTables = await db
      .select()
      .from(tables)
      .where(eq(tables.isActive, true))
      .orderBy(asc(tables.tableNumber));

    const activeOrders = await db
      .select({
        id: orders.id,
        tableId: orders.tableId,
        orderType: orders.orderType,
        orderNumber: orders.orderNumber,
        customerName: orders.customerName,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        totalAmount: orders.totalAmount,
        billPrintedAt: orders.billPrintedAt,
        billHandedAt: orders.billHandedAt,
        servedByStaffId: orders.servedByStaffId,
        assignedWaiterName: staffUsers.name,
        preferredPaymentMethod: orders.preferredPaymentMethod,
        tipAmount: waiterTips.amount,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .leftJoin(staffUsers, eq(staffUsers.id, orders.servedByStaffId))
      .leftJoin(waiterTips, eq(waiterTips.orderId, orders.id))
      .where(
        and(
          ne(orders.status, "CANCELLED"),
          or(ne(orders.status, "COMPLETED"), ne(orders.paymentStatus, "PAID"))
        )
      )
      .orderBy(desc(orders.createdAt));

    const activeOrderByTable = new Map<string, (typeof activeOrders)[number]>();
    for (const ord of activeOrders) {
      if (ord.tableId && !activeOrderByTable.has(ord.tableId)) {
        activeOrderByTable.set(ord.tableId, ord);
      }
    }

    const activeTakeawayOrders = activeOrders
      .filter((ord) => ord.orderType === "TAKEAWAY")
      .map((ord) => ({
        id: ord.id,
        orderNumber: ord.orderNumber,
        customerName: ord.customerName,
        status: ord.status,
        paymentStatus: ord.paymentStatus,
        totalFormatted: formatMoney(ord.totalAmount, currencyCode),
        billPrintedAt: ord.billPrintedAt?.toISOString() ?? null,
        createdAt: ord.createdAt.toISOString(),
      }));

    const demoCache = readDemoTokenCache();
    const activeDbQrs = await db
      .select({
        orderType: qrCodes.orderType,
        tableId: qrCodes.tableId,
        rawToken: qrCodes.rawToken,
      })
      .from(qrCodes)
      .where(eq(qrCodes.isActive, true));

    const dbTokenByTableId = new Map<string, string>();
    let dbTakeawayToken: string | null = null;
    for (const q of activeDbQrs) {
      if (!q.rawToken) continue;
      if (q.orderType === "DINE_IN" && q.tableId) {
        dbTokenByTableId.set(q.tableId, q.rawToken);
      } else if (q.orderType === "TAKEAWAY") {
        dbTakeawayToken = q.rawToken;
      }
    }

    const waiterQrSuffix =
      req.staff?.role === "SERVER" ? `?w=${encodeURIComponent(req.staff.id)}` : "";

    const tablesWithQr = await Promise.all(
      allTables.map(async (t) => {
        const rawToken =
          dbTokenByTableId.get(t.id) ??
          demoCache.find((d) => d.orderType === "DINE_IN" && d.tableId === t.id)?.rawToken ??
          null;
        const qrUrl = rawToken
          ? `${env.FRONTEND_ORIGIN}/q/${rawToken}${waiterQrSuffix}`
          : null;
        const qrSvg = qrUrl ? await generateQrSvg(qrUrl) : null;
        const cleaningEndsAt =
          t.status === "CLEANING"
            ? new Date(t.updatedAt.getTime() + TABLE_CLEANING_DURATION_MS).toISOString()
            : null;
        const activeOrd = activeOrderByTable.get(t.id);
        return {
          ...t,
          cleaningEndsAt,
          activeOrder: activeOrd
            ? {
                id: activeOrd.id,
                orderNumber: activeOrd.orderNumber,
                status: activeOrd.status,
                paymentStatus: activeOrd.paymentStatus,
                tipAmount: activeOrd.tipAmount ?? 0,
                tipFormatted:
                  (activeOrd.tipAmount ?? 0) > 0
                    ? formatMoney(activeOrd.tipAmount!, currencyCode)
                    : null,
                totalFormatted: formatMoney(
                  activeOrd.totalAmount + (activeOrd.tipAmount ?? 0),
                  currencyCode
                ),
                billPrintedAt: activeOrd.billPrintedAt?.toISOString() ?? null,
                billHandedAt: activeOrd.billHandedAt?.toISOString() ?? null,
                preferredPaymentMethod: activeOrd.preferredPaymentMethod ?? null,
                assignedWaiterStaffId: activeOrd.servedByStaffId ?? null,
                assignedWaiterName: activeOrd.assignedWaiterName ?? null,
              }
            : null,
          qrUrl,
          qrSvg,
        };
      })
    );

    const takeawayToken =
      dbTakeawayToken ??
      demoCache.find((d) => d.orderType === "TAKEAWAY")?.rawToken ??
      null;
    const takeawayUrl = takeawayToken
      ? `${env.FRONTEND_ORIGIN}/q/${takeawayToken}`
      : null;
    const takeawaySvg = takeawayUrl ? await generateQrSvg(takeawayUrl) : null;

    const rotationState = readQrRotationState();

    const waiters =
      req.staff?.role === "ADMIN" || req.staff?.permissions.canManageTablesAndQr
        ? await db
            .select({
              id: staffUsers.id,
              name: staffUsers.name,
              username: staffUsers.username,
            })
            .from(staffUsers)
            .where(and(eq(staffUsers.role, "SERVER"), eq(staffUsers.isActive, true)))
            .orderBy(asc(staffUsers.name))
        : [];

    res.json({
      zones: allZones,
      tables: tablesWithQr,
      activeTakeawayOrders,
      takeaway: {
        qrUrl: takeawayUrl,
        qrSvg: takeawaySvg,
      },
      waiters,
      qrRotation: {
        lastRotatedAt: rotationState?.lastRotatedAt ?? null,
        nextRotationAt: getNextDailyRotationIso(env.QR_DAILY_ROTATION_HOUR),
        rotationHour: env.QR_DAILY_ROTATION_HOUR,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createZone(req: Request, res: Response, next: NextFunction) {
  try {
    const body = createZoneSchema.parse(req.body);

    const existing = await db
      .select({ id: zones.id })
      .from(zones)
      .where(eq(zones.name, body.name))
      .limit(1);

    if (existing.length > 0) {
      res.status(409).json({
        error: "ZONE_EXISTS",
        message: `Zone "${body.name}" already exists.`,
      });
      return;
    }

    const [created] = await db
      .insert(zones)
      .values({
        name: body.name,
        description: body.description ?? null,
        sortOrder: body.sortOrder,
      })
      .returning();

    eventHub.broadcast("table.updated", { zone: created });
    res.status(201).json({ zone: created });
  } catch (err) {
    next(err);
  }
}

export async function deleteZone(req: Request, res: Response, next: NextFunction) {
  try {
    const zoneId = uuidParamSchema.parse(req.params.id);

    const attached = await db
      .select({ id: tables.id })
      .from(tables)
      .where(eq(tables.zoneId, zoneId))
      .limit(1);

    if (attached.length > 0) {
      res.status(409).json({
        error: "ZONE_IN_USE",
        message: "Cannot delete a zone that still has tables assigned to it.",
      });
      return;
    }

    const [deleted] = await db.delete(zones).where(eq(zones.id, zoneId)).returning();
    if (!deleted) {
      res.status(404).json({ error: "ZONE_NOT_FOUND", message: "Zone not found." });
      return;
    }

    eventHub.broadcast("table.updated", { deletedZoneId: deleted.id });
    res.json({ ok: true, id: deleted.id });
  } catch (err) {
    next(err);
  }
}

export async function createTable(req: Request, res: Response, next: NextFunction) {
  try {
    const body = createTableSchema.parse(req.body);

    const existing = await db
      .select({ id: tables.id })
      .from(tables)
      .where(eq(tables.tableNumber, body.tableNumber))
      .limit(1);

    if (existing.length > 0) {
      res.status(409).json({
        error: "TABLE_EXISTS",
        message: `Table "${body.tableNumber}" already exists.`,
      });
      return;
    }

    const [created] = await db
      .insert(tables)
      .values({
        zoneId: body.zoneId ?? null,
        tableNumber: body.tableNumber,
        displayName: body.displayName ?? null,
        capacity: body.capacity,
        hasPowerOutlet: body.hasPowerOutlet,
        notes: body.notes ?? null,
      })
      .returning();

    const qr = await rotateTableQr(created.id, env.FRONTEND_ORIGIN);
    eventHub.broadcast("table.updated", { table: created });
    res.status(201).json({ table: created, qr });
  } catch (err) {
    next(err);
  }
}

export async function updateTableStatus(req: Request, res: Response, next: NextFunction) {
  try {
    const tableId = uuidParamSchema.parse(req.params.id);
    const body = updateTableStatusSchema.parse(req.body);

    const now = new Date();
    const [updated] = await db
      .update(tables)
      .set({ status: body.status, updatedAt: now })
      .where(eq(tables.id, tableId))
      .returning();

    if (!updated) {
      res.status(404).json({ error: "TABLE_NOT_FOUND", message: "Table not found." });
      return;
    }

    if (body.status === "CLEANING") {
      scheduleTableCleaningTimer(updated.id, TABLE_CLEANING_DURATION_MS);
    } else {
      cancelTableCleaningTimer(updated.id);
    }

    if (body.closeActiveSessions || body.status === "AVAILABLE") {
      await db
        .update(qrSessions)
        .set({ closedAt: now })
        .where(eq(qrSessions.tableId, updated.id));
    }

    eventHub.broadcast("table.updated", { table: updated });
    res.json({ table: updated });
  } catch (err) {
    next(err);
  }
}

export async function rotateQrCode(req: Request, res: Response, next: NextFunction) {
  try {
    const body = rotateQrSchema.parse(req.body);

    if (body.orderType === "DINE_IN") {
      if (!body.tableId) {
        res.status(400).json({
          error: "TABLE_ID_REQUIRED",
          message: "tableId is required for DINE_IN.",
        });
        return;
      }
      const result = await rotateTableQr(body.tableId, env.FRONTEND_ORIGIN);
      res.json(result);
      return;
    }

    const result = await rotateChannelQr("TAKEAWAY", env.FRONTEND_ORIGIN);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

export async function rotateAllQrCodesHandler(
  _req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const result = await rotateAllQrCodes(env.FRONTEND_ORIGIN);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

// ============================================================================
// Print Jobs & Cafe Settings
// ============================================================================

export async function listPrintJobs(_req: Request, res: Response, next: NextFunction) {
  try {
    const jobs = await db.select().from(printJobs).orderBy(desc(printJobs.createdAt)).limit(50);
    res.json({ printJobs: jobs });
  } catch (err) {
    next(err);
  }
}

export async function markOrderBillHanded(req: Request, res: Response, next: NextFunction) {
  try {
    const orderId = uuidParamSchema.parse(req.params.id);
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);

    if (!order) {
      res.status(404).json({ error: "ORDER_NOT_FOUND", message: "Order not found." });
      return;
    }
    if (order.orderType !== "DINE_IN") {
      res.status(400).json({
        error: "NOT_DINE_IN",
        message: "Bill handoff confirmation only applies to Dine-In orders.",
      });
      return;
    }
    if (order.status !== "COMPLETED") {
      res.status(400).json({
        error: "ORDER_NOT_COMPLETED",
        message: "Guest must confirm and complete the order before handing the bill.",
      });
      return;
    }
    if (!order.billPrintedAt) {
      res.status(400).json({
        error: "BILL_NOT_PRINTED",
        message: "Cashier must print the bill before it can be handed to the guest.",
      });
      return;
    }
    if (
      req.staff?.role === "SERVER" &&
      order.servedByStaffId &&
      order.servedByStaffId !== req.staff.id
    ) {
      res.status(403).json({
        error: "ASSIGNED_TO_ANOTHER_WAITER",
        message: "This table is assigned to another waiter.",
      });
      return;
    }

    const now = new Date();
    const [updated] = await db
      .update(orders)
      .set({
        billHandedAt: order.billHandedAt ?? now,
        updatedAt: now,
      })
      .where(eq(orders.id, order.id))
      .returning();

    eventHub.broadcast(
      "order.status_changed",
      {
        orderId: updated.id,
        orderNumber: updated.orderNumber,
        status: updated.status,
        billHandedAt: updated.billHandedAt?.toISOString() ?? null,
      },
      updated.orderNumber
    );
    eventHub.broadcast("table.updated", { orderId: updated.id, reason: "bill_handed" });

    res.json({ order: updated });
  } catch (err) {
    next(err);
  }
}

export async function printOrderBill(req: Request, res: Response, next: NextFunction) {
  try {
    const orderId = uuidParamSchema.parse(req.params.id);
    const [order] = await db
      .select({
        id: orders.id,
        orderType: orders.orderType,
        status: orders.status,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!order) {
      res.status(404).json({ error: "ORDER_NOT_FOUND", message: "Order not found." });
      return;
    }
    if (order.orderType === "DINE_IN" && order.status !== "COMPLETED") {
      res.status(400).json({
        error: "ORDER_NOT_COMPLETED",
        message: "Bill can only be printed after the guest completes the order.",
      });
      return;
    }
    if (
      order.orderType === "TAKEAWAY" &&
      order.status !== "READY" &&
      order.status !== "COMPLETED"
    ) {
      res.status(400).json({
        error: "ORDER_NOT_READY",
        message: "Take-Away bill can only be printed once the order is READY.",
      });
      return;
    }

    const job = await queueAndDispatchPrintJob(orderId, "CUSTOMER_BILL");
    eventHub.broadcast("table.updated", { orderId, reason: "bill_printed" });
    res.status(201).json({ printJob: job });
  } catch (err) {
    next(err);
  }
}

export async function retryPrintJob(req: Request, res: Response, next: NextFunction) {
  try {
    const jobId = uuidParamSchema.parse(req.params.id);
    const job = await dispatchPrintJobById(jobId);
    res.json({ printJob: job });
  } catch (err) {
    next(err);
  }
}

export async function getCafeSettings(_req: Request, res: Response, next: NextFunction) {
  try {
    const settings = await getCafeSettingsRow();
    res.json({ settings });
  } catch (err) {
    next(err);
  }
}

export async function updateCafeSettings(req: Request, res: Response, next: NextFunction) {
  try {
    const body = updateCafeSettingsSchema.parse(req.body);

    const [updated] = await db
      .update(cafeSettings)
      .set({ ...body, updatedAt: new Date() })
      .where(eq(cafeSettings.id, 1))
      .returning();

    res.json({ settings: updated });
  } catch (err) {
    next(err);
  }
}
