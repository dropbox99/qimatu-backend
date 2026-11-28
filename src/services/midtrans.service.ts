import crypto from "crypto";
import { env } from "../config/env";
import type { PaymentMethod } from "../utils/constants";
import { generateQrSvg } from "./qr.service";

const SANDBOX_SNAP_BASE = "https://app.sandbox.midtrans.com";
const PROD_SNAP_BASE = "https://app.midtrans.com";
const SANDBOX_API_BASE = "https://api.sandbox.midtrans.com";
const PROD_API_BASE = "https://api.midtrans.com";

export function isMidtransConfigured(): boolean {
  return Boolean(env.MIDTRANS_SERVER_KEY && env.MIDTRANS_SERVER_KEY.length > 0);
}

function getAuthHeader(): string {
  const key = env.MIDTRANS_SERVER_KEY ?? "";
  return `Basic ${Buffer.from(`${key}:`).toString("base64")}`;
}

export function buildMidtransOrderId(orderNumber: string): string {
  const suffix = Date.now().toString(36).slice(-5).toUpperCase();
  return `${orderNumber}-${suffix}`;
}

export function extractOrderNumberFromMidtransId(midtransOrderId: string): string {
  // Format: QMT-YYMMDD-XXXX-SUFFIX -> QMT-YYMMDD-XXXX
  const parts = midtransOrderId.split("-");
  if (parts.length >= 4 && parts[0] === "QMT") {
    return parts.slice(0, 3).join("-");
  }
  return midtransOrderId;
}

export interface MidtransSnapResult {
  token: string;
  redirectUrl: string;
  midtransOrderId: string;
  amount: number;
  clientKey: string | null;
  isProduction: boolean;
}

export async function createMidtransSnapTransaction(params: {
  orderNumber: string;
  grossAmount: number;
  customerName?: string | null;
  finishUrl: string;
}): Promise<MidtransSnapResult> {
  if (!isMidtransConfigured()) {
    throw new Error("Midtrans is not configured on this server.");
  }

  const baseUrl = env.MIDTRANS_IS_PRODUCTION ? PROD_SNAP_BASE : SANDBOX_SNAP_BASE;
  const midtransOrderId = buildMidtransOrderId(params.orderNumber);

  const res = await fetch(`${baseUrl}/snap/v1/transactions`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: getAuthHeader(),
    },
    body: JSON.stringify({
      transaction_details: {
        order_id: midtransOrderId,
        gross_amount: Math.round(params.grossAmount),
      },
      customer_details: {
        first_name: params.customerName?.trim() || "Qimatu Guest",
      },
      callbacks: {
        finish: params.finishUrl,
      },
    }),
  });

  const data = (await res.json().catch(() => ({}))) as {
    token?: string;
    redirect_url?: string;
    error_messages?: string[];
  };

  if (!res.ok || !data.token || !data.redirect_url) {
    throw new Error(
      data.error_messages?.join(", ") || `Midtrans Snap request failed (${res.status}).`
    );
  }

  return {
    token: data.token,
    redirectUrl: data.redirect_url,
    midtransOrderId,
    amount: Math.round(params.grossAmount),
    clientKey: env.MIDTRANS_CLIENT_KEY ?? null,
    isProduction: env.MIDTRANS_IS_PRODUCTION,
  };
}

export interface MidtransQrisResult {
  midtransOrderId: string;
  transactionId: string | null;
  qrString: string | null;
  qrUrl: string | null;
  qrSvg: string | null;
  amount: number;
  expiryTime: string | null;
}

export async function createMidtransQrisCharge(params: {
  orderNumber: string;
  grossAmount: number;
}): Promise<MidtransQrisResult> {
  if (!isMidtransConfigured()) {
    throw new Error("Midtrans is not configured on this server.");
  }

  const baseUrl = env.MIDTRANS_IS_PRODUCTION ? PROD_API_BASE : SANDBOX_API_BASE;
  const midtransOrderId = buildMidtransOrderId(params.orderNumber);

  const res = await fetch(`${baseUrl}/v2/charge`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: getAuthHeader(),
    },
    body: JSON.stringify({
      payment_type: "qris",
      transaction_details: {
        order_id: midtransOrderId,
        gross_amount: Math.round(params.grossAmount),
      },
      qris: {
        acquirer: "gopay",
      },
    }),
  });

  const data = (await res.json().catch(() => ({}))) as {
    status_code?: string;
    status_message?: string;
    transaction_id?: string;
    qr_string?: string;
    expiry_time?: string;
    actions?: Array<{ name: string; url: string }>;
  };

  if (!res.ok || (data.status_code && !["200", "201"].includes(data.status_code))) {
    throw new Error(data.status_message || `Midtrans QRIS charge failed (${res.status}).`);
  }

  const qrString = data.qr_string ?? null;
  const qrUrl = data.actions?.find((a) => a.name === "generate-qr-code")?.url ?? null;
  const qrSvg = qrString ? await generateQrSvg(qrString) : null;

  return {
    midtransOrderId,
    transactionId: data.transaction_id ?? null,
    qrString,
    qrUrl,
    qrSvg,
    amount: Math.round(params.grossAmount),
    expiryTime: data.expiry_time ?? null,
  };
}

export function verifyMidtransWebhookSignature(params: {
  orderId: string;
  statusCode: string;
  grossAmount: string;
  signatureKey: string;
}): boolean {
  const secrets = [env.MIDTRANS_WEBHOOK_SECRET, env.MIDTRANS_SERVER_KEY].filter(
    (s): s is string => Boolean(s && s.length > 0)
  );
  if (secrets.length === 0) return false;

  const provided = Buffer.from(params.signatureKey);
  for (const secret of secrets) {
    const expected = crypto
      .createHash("sha512")
      .update(`${params.orderId}${params.statusCode}${params.grossAmount}${secret}`)
      .digest("hex");
    const expectedBuf = Buffer.from(expected);
    if (
      provided.length === expectedBuf.length &&
      crypto.timingSafeEqual(provided, expectedBuf)
    ) {
      return true;
    }
  }
  return false;
}

export function mapMidtransPaymentMethod(paymentType: string | undefined): PaymentMethod {
  switch ((paymentType ?? "").toLowerCase()) {
    case "qris":
      return "QRIS";
    case "gopay":
    case "shopeepay":
    case "dana":
      return "E_WALLET";
    case "credit_card":
      return "CREDIT_CARD";
    case "bank_transfer":
    case "echannel":
    case "permata":
    case "cstore":
      return "DEBIT_CARD";
    default:
      return "QRIS";
  }
}
