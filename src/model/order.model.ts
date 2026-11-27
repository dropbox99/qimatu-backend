import type { OrderType } from "../utils/constants";

export interface BaseOrderRow {
  id: string;
  orderNumber: string;
  orderType: OrderType;
  tableId?: string | null;
  tableNumber: string | null;
  status: string;
  paymentStatus: string;
  customerName: string | null;
  customerNote: string | null;
  subtotalAmount: number;
  serviceChargeAmount: number;
  taxAmount: number;
  discountAmount: number;
  totalAmount: number;
  billPrintedAt: Date | null;
  readyAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
}
