import type { NextFunction, Request, Response } from "express";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { orders, orderStatusLogs, payments, waiterTips } from "../db/schema";
import { env } from "../config/env";
import { verifySignedValue } from "../services/auth.service";
import { eventHub } from "../services/events.service";
import {
  createMidtransQrisCharge,
  createMidtransSnapTransaction,
  extractOrderNumberFromMidtransId,
  isMidtransConfigured,
  mapMidtransPaymentMethod,
  verifyMidtransWebhookSignature,
} from "../services/midtrans.service";
import { getCafeSettingsRow } from "../services/pricing.service";
import { queueAndDispatchPrintJob } from "../services/printer.service";
import { syncTableAfterOrderChange } from "../services/table-lifecycle.service";
import { formatMoney, generateReceiptNumber, getParamString } from "../utils/common";
import { QR_COOKIE_NAME } from "../utils/constants";
import { uuidParamSchema } from "../utils/zod/admin.schema";

async function getTipAmountForOrder(orderId: string): Promise<number> {
  const [tip] = await db
    .select({ amount: waiterTips.amount })
    .from(waiterTips)
    .where(eq(waiterTips.orderId, orderId))
    .limit(1);
  return tip?.amount ?? 0;
}

export async function createCustomerMidtransSnap(
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    if (!isMidtransConfigured()) {
      res.status(503).json({
        error: "MIDTRANS_NOT_CONFIGURED",
        message: "Online payment is not configured yet. Please pay at the cashier.",
      });
      return;
    }

    const rawCookie = req.cookies?.[QR_COOKIE_NAME] as string | undefined;
    const sessionId = verifySignedValue(rawCookie);
    if (!sessionId) {
      res.status(401).json({
        error: "QR_SESSION_REQUIRED",
        message: "Please open your order from the device that placed it.",
      });
      return;
    }

    const orderNumber = getParamString(req.params.orderNumber);
    const [order] = await db
      .select()
      .from(orders)
      .where(and(eq(orders.orderNumber, orderNumber), eq(orders.sessionId, sessionId)))
      .limit(1);

    if (!order) {
      res.status(404).json({ error: "ORDER_NOT_FOUND", message: "Order not found." });
      return;
    }
    if (order.paymentStatus === "PAID") {
      res.status(400).json({ error: "ALREADY_PAID", message: "This order is already paid." });
      return;
    }
    if (order.status === "CANCELLED") {
      res.status(400).json({ error: "ORDER_CANCELLED", message: "Cannot pay a cancelled order." });
      return;
    }
    if (order.orderType === "DINE_IN" && order.status !== "COMPLETED") {
      res.status(400).json({
        error: "ORDER_NOT_COMPLETED",
        message: "Online payment opens once your order has been served and completed.",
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
        message: "Online payment opens once your take-away order is ready.",
      });
      return;
    }

    const tipAmount = await getTipAmountForOrder(order.id);
    const grossAmount = order.totalAmount + tipAmount;
    const settings = await getCafeSettingsRow();
    const currencyCode = settings.currencyCode.trim();

    const snap = await createMidtransSnapTransaction({
      orderNumber: order.orderNumber,
      grossAmount,
      customerName: order.customerName,
      finishUrl: `${env.FRONTEND_ORIGIN}/order/${encodeURIComponent(order.orderNumber)}`,
    });

    res.status(201).json({
      payment: {
        ...snap,
        amountFormatted: formatMoney(snap.amount, currencyCode),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function createAdminMidtransQris(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isMidtransConfigured()) {
      res.status(503).json({
        error: "MIDTRANS_NOT_CONFIGURED",
        message: "Midtrans is not configured yet. Add MIDTRANS_SERVER_KEY in environment variables.",
      });
      return;
    }

    const orderId = uuidParamSchema.parse(req.params.id);
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);

    if (!order) {
      res.status(404).json({ error: "ORDER_NOT_FOUND", message: "Order not found." });
      return;
    }
    if (order.paymentStatus === "PAID") {
      res.status(400).json({ error: "ALREADY_PAID", message: "Order is already paid." });
      return;
    }
    if (order.orderType === "DINE_IN" && order.status !== "COMPLETED") {
      res.status(400).json({
        error: "ORDER_NOT_COMPLETED",
        message: "Dine-In orders can only be paid once COMPLETED.",
      });
      return;
    }
    if (order.orderType === "DINE_IN" && !order.billHandedAt) {
      res.status(400).json({
        error: "BILL_NOT_HANDED",
        message: "Waiter must hand the bill to the guest before generating QRIS payment.",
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
        message: "Take-Away orders can only be paid once READY or COMPLETED.",
      });
      return;
    }

    const tipAmount = await getTipAmountForOrder(order.id);
    const grossAmount = order.totalAmount + tipAmount;
    const settings = await getCafeSettingsRow();
    const currencyCode = settings.currencyCode.trim();

    const qris = await createMidtransQrisCharge({
      orderNumber: order.orderNumber,
      grossAmount,
    });

    res.status(201).json({
      qris: {
        ...qris,
        orderId: order.id,
        orderNumber: order.orderNumber,
        amountFormatted: formatMoney(qris.amount, currencyCode),
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function handleMidtransWebhook(req: Request, res: Response, next: NextFunction) {
  try {
    const body = req.body as Record<string, unknown>;
    const midtransOrderId = String(body.order_id ?? "");
    const statusCode = String(body.status_code ?? "");
    const grossAmountRaw = String(body.gross_amount ?? "");
    const signatureKey = String(body.signature_key ?? "");
    const transactionStatus = String(body.transaction_status ?? "");
    const fraudStatus = body.fraud_status ? String(body.fraud_status) : undefined;
    const paymentType = body.payment_type ? String(body.payment_type) : undefined;
    const transactionId = body.transaction_id ? String(body.transaction_id) : midtransOrderId;

    if (!midtransOrderId || !statusCode || !grossAmountRaw || !signatureKey) {
      res.status(400).json({ error: "INVALID_WEBHOOK", message: "Missing required Midtrans fields." });
      return;
    }

    const validSig = verifyMidtransWebhookSignature({
      orderId: midtransOrderId,
      statusCode,
      grossAmount: grossAmountRaw,
      signatureKey,
    });

    if (!validSig) {
      res.status(401).json({ error: "INVALID_SIGNATURE", message: "Invalid Midtrans signature." });
      return;
    }

    if (midtransOrderId.startsWith("payment_notif_test_")) {
      res.json({ ok: true, testNotification: true });
      return;
    }

    const isSettled =
      transactionStatus === "settlement" ||
      (transactionStatus === "capture" && (!fraudStatus || fraudStatus === "accept"));

    if (!isSettled) {
      res.json({ ok: true, ignoredStatus: transactionStatus });
      return;
    }

    const orderNumber = extractOrderNumberFromMidtransId(midtransOrderId);
    const [order] = await db
      .select()
      .from(orders)
      .where(eq(orders.orderNumber, orderNumber))
      .limit(1);

    if (!order) {
      res.status(404).json({ error: "ORDER_NOT_FOUND", message: `Order ${orderNumber} not found.` });
      return;
    }

    if (order.paymentStatus === "PAID") {
      res.json({ ok: true, alreadyPaid: true });
      return;
    }

    const paidAmount = Math.round(Number(grossAmountRaw)) || order.totalAmount;
    const method = mapMidtransPaymentMethod(paymentType);
    const receiptNumber = generateReceiptNumber();
    const now = new Date();

    const { payment, updatedOrder } = await db.transaction(async (tx) => {
      const [payRow] = await tx
        .insert(payments)
        .values({
          orderId: order.id,
          receiptNumber,
          method,
          amountDue: paidAmount,
          amountTendered: paidAmount,
          changeAmount: 0,
          referenceCode: transactionId,
          cashierStaffId: null,
          paidAt: now,
        })
        .returning();

      const nextStatus = order.status === "READY" ? "COMPLETED" : order.status;

      const [ordRow] = await tx
        .update(orders)
        .set({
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
          changedByStaffId: null,
          note: `Paid online via Midtrans ${paymentType ?? method} (${receiptNumber})`,
        });
      }

      return { payment: payRow, updatedOrder: ordRow };
    });

    // Queue paid receipt in background (non-blocking)
    queueAndDispatchPrintJob(order.id, "PAYMENT_RECEIPT").catch((err) => {
      console.error("[midtrans] Failed to queue payment receipt:", err);
    });

    // Both Cash and QRIS are paid at the cashier counter as the guest leaves,
    // so transition the table straight to CLEANING (matching Cash payment).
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
        viaMidtrans: true,
      },
      updatedOrder.orderNumber
    );

    res.json({ ok: true, orderNumber: updatedOrder.orderNumber, receiptNumber });
  } catch (err) {
    next(err);
  }
}
