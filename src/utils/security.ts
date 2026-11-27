import type { NextFunction, Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { env } from "../config/env";

function createLimiter(windowMs: number, limit: number, message: string, skipSuccessful = false) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skipSuccessfulRequests: skipSuccessful,
    message: {
      error: "RATE_LIMIT_EXCEEDED",
      message,
    },
  });
}

// Strict brute-force protection for staff PIN login
export const staffLoginLimiter = createLimiter(
  15 * 60 * 1000,
  5,
  "Too many failed login attempts. Please wait 15 minutes before trying again.",
  true
);

// Public QR activation throttling
export const qrActivateLimiter = createLimiter(
  10 * 60 * 1000,
  30,
  "Too many QR scan attempts. Please wait a moment."
);

// Order & inquiry spam protection
export const orderCreateLimiter = createLimiter(
  10 * 60 * 1000,
  20,
  "Too many orders placed in a short period. Please wait a moment."
);

export const inquiryCreateLimiter = createLimiter(
  10 * 60 * 1000,
  15,
  "Too many inquiries sent in a short period. Please wait a moment."
);

// General API ceiling
export const apiGeneralLimiter = createLimiter(
  5 * 60 * 1000,
  400,
  "Too many requests. Please slow down."
);

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Defense-in-depth CSRF check: rejects state-changing requests whose Origin header
 * does not match the configured FRONTEND_ORIGIN.
 */
export function verifyOriginCsrf(req: Request, res: Response, next: NextFunction): void {
  if (!STATE_CHANGING_METHODS.has(req.method)) {
    next();
    return;
  }

  const origin = req.headers.origin;
  if (!origin) {
    // Non-browser clients / server-to-server Next.js route handlers have no Origin header
    next();
    return;
  }

  const allowedOrigin = env.FRONTEND_ORIGIN.replace(/\/+$/, "");
  if (origin.replace(/\/+$/, "") !== allowedOrigin) {
    res.status(403).json({
      error: "CSRF_ORIGIN_MISMATCH",
      message: "Request origin is not allowed.",
    });
    return;
  }

  next();
}
