import crypto from "crypto";
import type { Response } from "express";
import { env } from "../config/env";
import {
  QR_COOKIE_NAME,
  STAFF_COOKIE_NAME,
  STAFF_SESSION_MAX_AGE_MS,
} from "./constants";

// ============================================================================
// Currency & Basis-Point Formatting
// ============================================================================

export function formatMoney(amount: number, currencyCode = "IDR"): string {
  const code = currencyCode.trim().toUpperCase();
  if (code === "IDR") {
    const formatted = Math.round(amount)
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return `Rp ${formatted}`;
  }
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: code,
  }).format(amount / 100);
}

export function calculateBps(baseAmount: number, bps: number): number {
  return Math.round((baseAmount * bps) / 10000);
}

export function formatBpsPercent(bps: number): string {
  const pct = bps / 100;
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(2)}%`;
}

// ============================================================================
// Tokens, Identifiers & Params
// ============================================================================

export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function generateRawToken(byteLength = 32): string {
  return crypto.randomBytes(byteLength).toString("base64url");
}

export function generateOrderNumber(): string {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const rand = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `QMT-${yy}${mm}${dd}-${rand}`;
}

export function generateReceiptNumber(): string {
  const datePart = new Date().toISOString().slice(2, 10).replace(/-/g, "");
  const rand = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `RCP-${datePart}-${rand}`;
}

export function getParamString(param: string | string[] | undefined): string {
  if (Array.isArray(param)) return param[0] ?? "";
  return param ?? "";
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// ============================================================================
// Reversible AES-256-GCM Secret Encryption (for Admin Password Reveal)
// ============================================================================

function getEncryptionKey(): Buffer {
  return crypto.createHash("sha256").update(env.SESSION_SECRET).digest();
}

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptSecret(encoded: string | null | undefined): string | null {
  if (!encoded) return null;
  try {
    const parts = encoded.split(".");
    if (parts.length !== 3) return null;
    const iv = Buffer.from(parts[0], "base64url");
    const tag = Buffer.from(parts[1], "base64url");
    const ciphertext = Buffer.from(parts[2], "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", getEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// ============================================================================
// Cookie Helpers
// ============================================================================

export function setQrCookie(res: Response, signedCookie: string, maxAgeMs: number): void {
  res.cookie(QR_COOKIE_NAME, signedCookie, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    maxAge: maxAgeMs,
    path: "/",
  });
}

export function setStaffCookie(res: Response, signedCookie: string): void {
  res.cookie(STAFF_COOKIE_NAME, signedCookie, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.NODE_ENV === "production",
    maxAge: STAFF_SESSION_MAX_AGE_MS,
    path: "/",
  });
}
