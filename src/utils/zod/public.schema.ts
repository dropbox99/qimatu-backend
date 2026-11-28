import { z } from "zod";

export const activateQrSchema = z.object({
  token: z.string().min(10),
  waiterStaffId: z.string().uuid().optional(),
});

export const cartItemSchema = z.object({
  menuItemId: z.string().uuid(),
  quantity: z.number().int().min(1).max(99),
  selectedModifierOptionIds: z.array(z.string().uuid()).default([]),
  specialInstructions: z.string().max(300).optional(),
});

export const quoteOrderSchema = z.object({
  items: z.array(cartItemSchema).min(1),
});

export const createOrderSchema = z.object({
  items: z.array(cartItemSchema).min(1),
  customerName: z.string().trim().max(80).optional(),
  customerNote: z.string().trim().max(500).optional(),
  preferredPaymentMethod: z.enum(["QRIS", "CASH"]).optional(),
});

export const confirmOrderReceivedSchema = z.object({
  rating: z.number().int().min(1).max(5).optional(),
  tipAmount: z
    .number()
    .int()
    .refine((v) => v === 0 || (v >= 1000 && v <= 5_000_000), {
      message: "Tip must be 0 or at least Rp 1.000.",
    })
    .optional(),
  note: z.string().trim().max(250).optional(),
});
