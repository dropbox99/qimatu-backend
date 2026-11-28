import type { NextFunction, Request, Response } from "express";
import { and, desc, eq, gte, lte } from "drizzle-orm";
import { db } from "../db";
import { orders, staffUsers, tables, waiterTips } from "../db/schema";
import { verifySignedValue } from "../services/auth.service";
import { getCafeSettingsRow } from "../services/pricing.service";
import { eventHub } from "../services/events.service";
import { formatMoney, getParamString } from "../utils/common";
import { QR_COOKIE_NAME } from "../utils/constants";
import { createTipSchema, tipSummaryQuerySchema } from "../utils/zod/tip.schema";

export async function createOrderTip(req: Request, res: Response, next: NextFunction) {
  try {
    const rawCookie = req.cookies?.[QR_COOKIE_NAME] as string | undefined;
    const sessionId = verifySignedValue(rawCookie);
    if (!sessionId) {
      res.status(401).json({
        error: "QR_SESSION_REQUIRED",
        message: "Please leave a tip from the device that placed the order.",
      });
      return;
    }

    const body = createTipSchema.parse(req.body);
    const orderNumber = getParamString(req.params.orderNumber);

    const [order] = await db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        orderType: orders.orderType,
        status: orders.status,
        servedByStaffId: orders.servedByStaffId,
        servedByName: staffUsers.name,
      })
      .from(orders)
      .leftJoin(staffUsers, eq(staffUsers.id, orders.servedByStaffId))
      .where(and(eq(orders.orderNumber, orderNumber), eq(orders.sessionId, sessionId)))
      .limit(1);

    if (!order) {
      res.status(404).json({ error: "ORDER_NOT_FOUND", message: "Order not found." });
      return;
    }

    if (order.orderType !== "DINE_IN") {
      res.status(400).json({
        error: "TIP_NOT_ELIGIBLE",
        message: "Waiter tipping is only available for Dine-In orders.",
      });
      return;
    }

    if (order.status !== "COMPLETED") {
      res.status(400).json({
        error: "ORDER_NOT_COMPLETED",
        message: "You can leave a tip once your order has been served and completed.",
      });
      return;
    }

    if (!order.servedByStaffId) {
      res.status(400).json({
        error: "WAITER_NOT_RECORDED",
        message: "No waiter was assigned to this order, so tipping is unavailable.",
      });
      return;
    }

    const [existingTip] = await db
      .select({ id: waiterTips.id })
      .from(waiterTips)
      .where(eq(waiterTips.orderId, order.id))
      .limit(1);

    if (existingTip) {
      res.status(409).json({
        error: "ALREADY_TIPPED",
        message: "A tip has already been submitted for this order.",
      });
      return;
    }

    const settings = await getCafeSettingsRow();
    const currencyCode = settings.currencyCode.trim();

    const [created] = await db
      .insert(waiterTips)
      .values({
        orderId: order.id,
        waiterStaffId: order.servedByStaffId,
        amount: body.amount,
        note: body.note || null,
      })
      .returning();

    eventHub.broadcast(
      "order.status_changed",
      {
        orderId: order.id,
        orderNumber: order.orderNumber,
        tipAdded: true,
        tipAmount: created.amount,
      },
      order.orderNumber
    );

    res.status(201).json({
      tip: {
        id: created.id,
        amount: created.amount,
        amountFormatted: formatMoney(created.amount, currencyCode),
        note: created.note,
        waiterName: order.servedByName ?? "Waiter",
        createdAt: created.createdAt.toISOString(),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getTipAccumulation(req: Request, res: Response, next: NextFunction) {
  try {
    const query = tipSummaryQuerySchema.parse(req.query);
    const settings = await getCafeSettingsRow();
    const currencyCode = settings.currencyCode.trim();

    const conditions = [];
    const staffRole = req.staff!.role;
    if (staffRole === "SERVER") {
      conditions.push(eq(waiterTips.waiterStaffId, req.staff!.id));
    }

    if (query.dateFrom) {
      const fromDate = new Date(query.dateFrom);
      if (!Number.isNaN(fromDate.getTime())) {
        conditions.push(gte(waiterTips.createdAt, fromDate));
      }
    }

    if (query.dateTo) {
      const toStr = query.dateTo.length === 10 ? `${query.dateTo}T23:59:59.999Z` : query.dateTo;
      const toDate = new Date(toStr);
      if (!Number.isNaN(toDate.getTime())) {
        conditions.push(lte(waiterTips.createdAt, toDate));
      }
    }

    const rows = await db
      .select({
        id: waiterTips.id,
        amount: waiterTips.amount,
        rating: waiterTips.rating,
        note: waiterTips.note,
        createdAt: waiterTips.createdAt,
        waiterId: staffUsers.id,
        waiterName: staffUsers.name,
        waiterUsername: staffUsers.username,
        orderId: orders.id,
        orderNumber: orders.orderNumber,
        tableNumber: tables.tableNumber,
      })
      .from(waiterTips)
      .innerJoin(staffUsers, eq(staffUsers.id, waiterTips.waiterStaffId))
      .innerJoin(orders, eq(orders.id, waiterTips.orderId))
      .leftJoin(tables, eq(tables.id, orders.tableId))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(waiterTips.createdAt));

    const waiterMap = new Map<
      string,
      {
        waiterId: string;
        waiterName: string;
        waiterUsername: string;
        tipCount: number;
        totalAmount: number;
        ratingSum: number;
        ratingCount: number;
      }
    >();

    let grandTotal = 0;
    let totalTipsCount = 0;
    let overallRatingSum = 0;
    let overallRatingCount = 0;
    for (const r of rows) {
      grandTotal += r.amount;
      if (r.amount > 0) totalTipsCount += 1;
      if (typeof r.rating === "number") {
        overallRatingSum += r.rating;
        overallRatingCount += 1;
      }
      const existing = waiterMap.get(r.waiterId);
      if (existing) {
        if (r.amount > 0) existing.tipCount += 1;
        existing.totalAmount += r.amount;
        if (typeof r.rating === "number") {
          existing.ratingSum += r.rating;
          existing.ratingCount += 1;
        }
      } else {
        waiterMap.set(r.waiterId, {
          waiterId: r.waiterId,
          waiterName: r.waiterName,
          waiterUsername: r.waiterUsername,
          tipCount: r.amount > 0 ? 1 : 0,
          totalAmount: r.amount,
          ratingSum: typeof r.rating === "number" ? r.rating : 0,
          ratingCount: typeof r.rating === "number" ? 1 : 0,
        });
      }
    }

    const waiters = Array.from(waiterMap.values())
      .sort((a, b) => b.totalAmount - a.totalAmount)
      .map((w) => {
        const avg = w.tipCount > 0 ? Math.round(w.totalAmount / w.tipCount) : 0;
        const averageRating =
          w.ratingCount > 0 ? Number((w.ratingSum / w.ratingCount).toFixed(1)) : null;
        return {
          waiterId: w.waiterId,
          waiterName: w.waiterName,
          waiterUsername: w.waiterUsername,
          tipCount: w.tipCount,
          totalAmount: w.totalAmount,
          totalFormatted: formatMoney(w.totalAmount, currencyCode),
          averageAmount: avg,
          averageFormatted: formatMoney(avg, currencyCode),
          averageRating,
          ratingCount: w.ratingCount,
        };
      });

    const averageAmount = totalTipsCount > 0 ? Math.round(grandTotal / totalTipsCount) : 0;
    const averageRating =
      overallRatingCount > 0 ? Number((overallRatingSum / overallRatingCount).toFixed(1)) : null;

    res.json({
      scope: staffRole === "SERVER" ? "SELF" : "ALL",
      currencyCode,
      totalTipsCount,
      totalAmount: grandTotal,
      totalFormatted: formatMoney(grandTotal, currencyCode),
      averageAmount,
      averageFormatted: formatMoney(averageAmount, currencyCode),
      averageRating,
      ratingCount: overallRatingCount,
      waiters,
      tips: rows.map((r) => ({
        id: r.id,
        orderId: r.orderId,
        orderNumber: r.orderNumber,
        tableNumber: r.tableNumber,
        waiterId: r.waiterId,
        waiterName: r.waiterName,
        waiterUsername: r.waiterUsername,
        amount: r.amount,
        amountFormatted: formatMoney(r.amount, currencyCode),
        rating: r.rating ?? null,
        note: r.note,
        createdAt: r.createdAt.toISOString(),
      })),
    });
  } catch (err) {
    next(err);
  }
}
