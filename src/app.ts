import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { ZodError } from "zod";
import { env } from "./config/env";
import { publicRouter } from "./routes/public.routes";
import { adminRouter } from "./routes/admin.routes";
import { handleMidtransWebhook } from "./functions/midtrans.function";
import { apiGeneralLimiter, verifyOriginCsrf } from "./utils/security";

export function createApp() {
  const app = express();

  // Trust first reverse proxy (Nginx / Cloudflare / Railway) for accurate client IP & secure cookies
  app.set("trust proxy", 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: "same-site" },
    })
  );
  app.use(
    cors({
      origin: env.FRONTEND_ORIGIN,
      credentials: true,
    })
  );
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());

  app.get("/health", (_req, res) => {
    res.json({
      status: "ok",
      service: "qimatu-backend",
      printerEnabled: env.PRINTER_ENABLED,
      timestamp: new Date().toISOString(),
    });
  });

  // Midtrans server-to-server webhook (verified via SHA-512 signature_key, no browser Origin)
  app.post("/api/webhooks/midtrans", handleMidtransWebhook);

  app.use("/api", apiGeneralLimiter, verifyOriginCsrf);
  app.use("/api", publicRouter);
  app.use("/api/admin", adminRouter);

  // 404 handler
  app.use((_req, res) => {
    res.status(404).json({ error: "NOT_FOUND", message: "Endpoint not found." });
  });

  // Centralized error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: "VALIDATION_ERROR",
        message: "Invalid request payload.",
        details: err.flatten(),
      });
      return;
    }

    console.error("[qimatu-backend] Unhandled error:", err);
    res.status(500).json({
      error: "INTERNAL_SERVER_ERROR",
      message: "An unexpected server error occurred.",
    });
  });

  return app;
}
