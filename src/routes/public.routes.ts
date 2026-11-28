import { Router } from "express";
import { requireQrSession } from "../services/auth.service";
import {
  inquiryCreateLimiter,
  orderCreateLimiter,
  qrActivateLimiter,
} from "../utils/security";
import {
  activateQr,
  clearSession,
  confirmOrderReceived,
  createOrder,
  getMenu,
  getOrderByNumber,
  getSession,
  quoteOrder,
  scanQrRedirect,
  streamOrderEvents,
} from "../functions/public.function";
import {
  createCustomerInquiry,
  listSessionInquiries,
} from "../functions/inquiry.function";
import { createOrderTip } from "../functions/tip.function";
import { createCustomerMidtransSnap } from "../functions/midtrans.function";

export const publicRouter = Router();

// QR Activation & Session
publicRouter.post("/qr/activate", qrActivateLimiter, activateQr);
publicRouter.get("/qr/:token", qrActivateLimiter, scanQrRedirect);
publicRouter.get("/session", getSession);
publicRouter.delete("/session", clearSession);

// Menu & Ordering
publicRouter.get("/menu", requireQrSession, getMenu);
publicRouter.post("/orders/quote", requireQrSession, quoteOrder);
publicRouter.post("/orders", requireQrSession, orderCreateLimiter, createOrder);
publicRouter.get("/orders/:orderNumber", getOrderByNumber);
publicRouter.post(
  "/orders/:orderNumber/confirm-received",
  inquiryCreateLimiter,
  confirmOrderReceived
);
publicRouter.post("/orders/:orderNumber/tip", inquiryCreateLimiter, createOrderTip);
publicRouter.post(
  "/orders/:orderNumber/midtrans/snap",
  inquiryCreateLimiter,
  createCustomerMidtransSnap
);

// Customer Inquiries & Table Calls
publicRouter.get("/inquiries", requireQrSession, listSessionInquiries);
publicRouter.post("/inquiries", requireQrSession, inquiryCreateLimiter, createCustomerInquiry);

// Live Order Tracker SSE (verifies signed session cookie ownership inside handler)
publicRouter.get("/events/orders/:orderNumber", streamOrderEvents);
