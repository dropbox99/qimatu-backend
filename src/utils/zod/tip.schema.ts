import { z } from "zod";

export const createTipSchema = z.object({
  amount: z.number().int().min(1000, "Minimum tip is Rp 1.000.").max(5_000_000),
  note: z.string().trim().max(250).optional(),
});

export const tipSummaryQuerySchema = z.object({
  dateFrom: z.string().trim().optional(),
  dateTo: z.string().trim().optional(),
});
