import { z } from "zod";
import {
  INQUIRY_STATUSES,
  INQUIRY_TYPES,
  ORDER_STATUSES,
  ORDER_TYPES,
  PAYMENT_STATUSES,
} from "../constants";

export const createCustomerInquirySchema = z.object({
  type: z.enum(INQUIRY_TYPES).default("QUESTION"),
  customerName: z.string().trim().max(80).optional(),
  message: z.string().trim().min(1).max(500),
});

export const updateAdminInquirySchema = z.object({
  status: z.enum(INQUIRY_STATUSES),
  staffReply: z.string().trim().max(500).nullable().optional(),
});

export const orderInquiryQuerySchema = z.object({
  search: z.string().trim().max(80).optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
  orderType: z.enum(ORDER_TYPES).optional(),
  dateFrom: z.string().trim().optional(),
  dateTo: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
