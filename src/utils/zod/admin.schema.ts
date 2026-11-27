import { z } from "zod";
import {
  ORDER_STATUSES,
  ORDER_TYPES,
  PAYMENT_METHODS,
  TABLE_STATUSES,
} from "../constants";

export const uuidParamSchema = z.string().uuid();

export const staffLoginSchema = z.object({
  username: z.string().trim().min(1),
  pin: z.string().min(4).max(64),
});

export const updateOrderStatusSchema = z.object({
  status: z.enum(ORDER_STATUSES),
  note: z.string().max(300).optional(),
  servedConfirmed: z.boolean().optional(),
  billHandedConfirmed: z.boolean().optional(),
});

export const toggleOrderItemPreparedSchema = z.object({
  isPrepared: z.boolean(),
});

export const payOrderSchema = z.object({
  method: z.enum(PAYMENT_METHODS),
  amountTendered: z.number().int().nonnegative().optional(),
  discountAmount: z.number().int().nonnegative().default(0),
  referenceCode: z.string().trim().max(100).optional(),
  printPaidReceipt: z.boolean().default(true),
});

export const createZoneSchema = z.object({
  name: z.string().trim().min(1, "Zone name is required.").max(60),
  description: z.string().trim().max(250).nullable().optional(),
  sortOrder: z.number().int().min(0).max(999).default(0),
});

export const createTableSchema = z.object({
  zoneId: z.string().uuid().nullable().optional(),
  tableNumber: z.string().trim().min(1).max(20),
  displayName: z.string().trim().max(60).optional(),
  capacity: z.number().int().min(1).max(30),
  hasPowerOutlet: z.boolean().default(false),
  notes: z.string().max(250).optional(),
});

export const updateTableStatusSchema = z.object({
  status: z.enum(TABLE_STATUSES),
  closeActiveSessions: z.boolean().default(false),
});

export const rotateQrSchema = z.object({
  orderType: z.enum(ORDER_TYPES),
  tableId: z.string().uuid().optional(),
});

export const updateCafeSettingsSchema = z.object({
  cafeName: z.string().trim().min(1).max(100).optional(),
  address: z.string().max(300).nullable().optional(),
  phone: z.string().max(30).nullable().optional(),
  taxRateBps: z.number().int().min(0).max(5000).optional(),
  serviceChargeBps: z.number().int().min(0).max(5000).optional(),
  receiptFooterText: z.string().max(400).nullable().optional(),
});
