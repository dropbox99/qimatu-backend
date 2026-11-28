import "dotenv/config";
import { z } from "zod";

const DEFAULT_DEV_SECRET = "dev-qimatu-session-secret-change-in-production";

const envSchema = z
  .object({
    PORT: z.coerce.number().int().positive().default(4000),
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    FRONTEND_ORIGIN: z.string().default("http://localhost:3000"),
    DATABASE_URL: z
      .string()
      .min(1)
      .default("postgresql://qimatu:qimatu_dev@localhost:5433/qimatu_cafe"),
    SESSION_SECRET: z.string().min(8).default(DEFAULT_DEV_SECRET),
    PRINTER_ENABLED: z
      .string()
      .transform((v) => v === "true")
      .default("false"),
    PRINTER_HOST: z.string().default("192.168.1.100"),
    PRINTER_PORT: z.coerce.number().int().positive().default(9100),
    PRINTER_PAPER_WIDTH: z.coerce.number().int().min(28).max(48).default(32),
    PRINTER_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
    QR_DAILY_ROTATION_HOUR: z.coerce.number().int().min(0).max(23).default(0),
    MIDTRANS_SERVER_KEY: z.string().trim().optional(),
    MIDTRANS_CLIENT_KEY: z.string().trim().optional(),
    MIDTRANS_WEBHOOK_SECRET: z.string().trim().optional(),
    MIDTRANS_IS_PRODUCTION: z
      .string()
      .transform((v) => v === "true")
      .default("false"),
  })
  .superRefine((val, ctx) => {
    if (val.NODE_ENV === "production") {
      if (val.SESSION_SECRET === DEFAULT_DEV_SECRET || val.SESSION_SECRET.length < 32) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["SESSION_SECRET"],
          message:
            "In production, SESSION_SECRET must be explicitly set to a strong random string of at least 32 characters.",
        });
      }
    }
  });

export const env = envSchema.parse(process.env);
