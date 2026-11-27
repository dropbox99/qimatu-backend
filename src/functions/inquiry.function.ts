import type { NextFunction, Request, Response } from "express";
import { and, desc, eq, gte, ilike, lte, or } from "drizzle-orm";
import { db } from "../db";
import { customerInquiries, orders, staffUsers, tables } from "../db/schema";
import { eventHub } from "../services/events.service";
import { getCafeSettingsRow } from "../services/pricing.service";
import { formatMoney } from "../utils/common";
import type { InquiryStatus } from "../utils/constants";
import { uuidParamSchema } from "../utils/zod/admin.schema";
import {
  createCustomerInquirySchema,
  orderInquiryQuerySchema,
  updateAdminInquirySchema,
} from "../utils/zod/inquiry.schema";
import { hydrateOrdersWithItems } from "./order.function";

// ============================================================================
// Customer Inquiries (Guest -> Staff)
// ============================================================================

export async function createCustomerInquiry(req: Request, res: Response, next: NextFunction) {
  try {
    const session = req.qrSession!;
    const body = createCustomerInquirySchema.parse(req.body);

    const [created] = await db
      .insert(customerInquiries)
      .values({
        sessionId: session.sessionId,
        orderType: session.orderType,
        tableId: session.tableId,
        assignedWaiterStaffId: session.waiterStaffId ?? null,
        type: body.type,
        status: "OPEN",
        customerName: body.customerName ?? session.customerName ?? null,
        message: body.message,
      })
      .returning();

    const payload = {
      ...created,
      tableNumber: session.tableNumber,
    };

    eventHub.broadcast("inquiry.created", payload);
    res.status(201).json({ inquiry: payload });
  } catch (err) {
    next(err);
  }
}

export async function listSessionInquiries(req: Request, res: Response, next: NextFunction) {
  try {
    const session = req.qrSession!;

    const rows = await db
      .select({
        id: customerInquiries.id,
        orderType: customerInquiries.orderType,
        tableNumber: tables.tableNumber,
        type: customerInquiries.type,
        status: customerInquiries.status,
        customerName: customerInquiries.customerName,
        message: customerInquiries.message,
        staffReply: customerInquiries.staffReply,
        resolvedAt: customerInquiries.resolvedAt,
        createdAt: customerInquiries.createdAt,
      })
      .from(customerInquiries)
      .leftJoin(tables, eq(tables.id, customerInquiries.tableId))
      .where(eq(customerInquiries.sessionId, session.sessionId))
      .orderBy(desc(customerInquiries.createdAt))
      .limit(20);

    res.json({ inquiries: rows });
  } catch (err) {
    next(err);
  }
}

export async function listAdminInquiries(req: Request, res: Response, next: NextFunction) {
  try {
    const statusFilter = req.query.status as InquiryStatus | undefined;
    const isWaiter = req.staff!.role === "SERVER";

    const conditions = [];
    if (statusFilter) {
      conditions.push(eq(customerInquiries.status, statusFilter));
    }
    if (isWaiter) {
      conditions.push(eq(customerInquiries.assignedWaiterStaffId, req.staff!.id));
    }

    const rows = await db
      .select({
        id: customerInquiries.id,
        orderType: customerInquiries.orderType,
        tableId: customerInquiries.tableId,
        tableNumber: tables.tableNumber,
        assignedWaiterStaffId: customerInquiries.assignedWaiterStaffId,
        type: customerInquiries.type,
        status: customerInquiries.status,
        customerName: customerInquiries.customerName,
        message: customerInquiries.message,
        staffReply: customerInquiries.staffReply,
        resolvedByName: staffUsers.name,
        resolvedAt: customerInquiries.resolvedAt,
        createdAt: customerInquiries.createdAt,
        updatedAt: customerInquiries.updatedAt,
      })
      .from(customerInquiries)
      .leftJoin(tables, eq(tables.id, customerInquiries.tableId))
      .leftJoin(staffUsers, eq(staffUsers.id, customerInquiries.resolvedByStaffId))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(customerInquiries.createdAt))
      .limit(100);

    const waiterIds = Array.from(
      new Set(rows.map((r) => r.assignedWaiterStaffId).filter((id): id is string => Boolean(id)))
    );
    const waiterNameById = new Map<string, string>();
    if (waiterIds.length > 0) {
      const staffList = await db
        .select({ id: staffUsers.id, name: staffUsers.name })
        .from(staffUsers);
      for (const s of staffList) {
        waiterNameById.set(s.id, s.name);
      }
    }

    res.json({
      inquiries: rows.map((r) => ({
        ...r,
        assignedWaiterName: r.assignedWaiterStaffId
          ? waiterNameById.get(r.assignedWaiterStaffId) ?? null
          : null,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function updateAdminInquiry(req: Request, res: Response, next: NextFunction) {
  try {
    const id = uuidParamSchema.parse(req.params.id);
    const body = updateAdminInquirySchema.parse(req.body);
    const staffRole = req.staff!.role;

    if (staffRole === "ADMIN" || staffRole === "MANAGER") {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "Only the assigned waiter can reply to customer feedback.",
      });
      return;
    }

    const [existing] = await db
      .select({
        id: customerInquiries.id,
        assignedWaiterStaffId: customerInquiries.assignedWaiterStaffId,
      })
      .from(customerInquiries)
      .where(eq(customerInquiries.id, id))
      .limit(1);

    if (!existing) {
      res.status(404).json({ error: "INQUIRY_NOT_FOUND", message: "Feedback not found." });
      return;
    }

    if (staffRole === "SERVER" && existing.assignedWaiterStaffId !== req.staff!.id) {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "You can only reply to feedback from tables assigned to you.",
      });
      return;
    }

    const now = new Date();

    const [updated] = await db
      .update(customerInquiries)
      .set({
        status: body.status,
        staffReply: body.staffReply !== undefined ? body.staffReply : undefined,
        resolvedByStaffId: body.status === "RESOLVED" ? req.staff!.id : null,
        resolvedAt: body.status === "RESOLVED" ? now : null,
        updatedAt: now,
      })
      .where(eq(customerInquiries.id, id))
      .returning();

    eventHub.broadcast("inquiry.updated", { inquiry: updated });
    res.json({ inquiry: updated });
  } catch (err) {
    next(err);
  }
}

// ============================================================================
// Order & Sales Inquiry (Staff Search + Revenue Summary)
// ============================================================================

export async function queryOrderInquiry(req: Request, res: Response, next: NextFunction) {
  try {
    const query = orderInquiryQuerySchema.parse(req.query);
    const settings = await getCafeSettingsRow();
    const currencyCode = settings.currencyCode.trim();

    const conditions = [];
    if (query.status) {
      conditions.push(eq(orders.status, query.status));
    }
    if (query.paymentStatus) {
      conditions.push(eq(orders.paymentStatus, query.paymentStatus));
    }
    if (query.orderType) {
      conditions.push(eq(orders.orderType, query.orderType));
    }
    if (query.dateFrom) {
      const start = new Date(`${query.dateFrom}T00:00:00.000Z`);
      if (!Number.isNaN(start.getTime())) {
        conditions.push(gte(orders.createdAt, start));
      }
    }
    if (query.dateTo) {
      const end = new Date(`${query.dateTo}T23:59:59.999Z`);
      if (!Number.isNaN(end.getTime())) {
        conditions.push(lte(orders.createdAt, end));
      }
    }
    if (query.search) {
      const pattern = `%${query.search}%`;
      conditions.push(
        or(
          ilike(orders.orderNumber, pattern),
          ilike(orders.customerName, pattern),
          ilike(tables.tableNumber, pattern)
        )
      );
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
      .limit(query.limit);

    const hydrated = await hydrateOrdersWithItems(orderRows, currencyCode);

    let paidOrders = 0;
    let unpaidOrders = 0;
    let cancelledOrders = 0;
    let grossRevenue = 0;
    let paidRevenue = 0;
    let unpaidRevenue = 0;

    for (const order of hydrated) {
      if (order.status === "CANCELLED") {
        cancelledOrders += 1;
        continue;
      }
      grossRevenue += order.totalAmount;
      if (order.paymentStatus === "PAID") {
        paidOrders += 1;
        paidRevenue += order.totalAmount;
      } else {
        unpaidOrders += 1;
        unpaidRevenue += order.totalAmount;
      }
    }

    res.json({
      summary: {
        currencyCode,
        totalOrders: hydrated.length,
        paidOrders,
        unpaidOrders,
        cancelledOrders,
        grossRevenue,
        grossRevenueFormatted: formatMoney(grossRevenue, currencyCode),
        paidRevenue,
        paidRevenueFormatted: formatMoney(paidRevenue, currencyCode),
        unpaidRevenue,
        unpaidRevenueFormatted: formatMoney(unpaidRevenue, currencyCode),
      },
      orders: hydrated,
    });
  } catch (err) {
    next(err);
  }
}
