// ============================================================================
// Domain Enums (Single Source of Truth for DB, Zod Schemas & Services)
// ============================================================================

export const TABLE_STATUSES = [
  "AVAILABLE",
  "OCCUPIED",
  "RESERVED",
  "CLEANING",
] as const;
export type TableStatus = (typeof TABLE_STATUSES)[number];

export const ORDER_TYPES = ["DINE_IN", "TAKEAWAY"] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

export const PREP_STATIONS = ["BARISTA", "KITCHEN", "PASTRY"] as const;
export type PrepStation = (typeof PREP_STATIONS)[number];

export const MODIFIER_SELECTION_TYPES = ["SINGLE", "MULTIPLE"] as const;
export type ModifierSelectionType = (typeof MODIFIER_SELECTION_TYPES)[number];

export const ORDER_STATUSES = [
  "PENDING",
  "CONFIRMED",
  "PREPARING",
  "READY",
  "SERVED",
  "COMPLETED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_STATUSES = [
  "UNPAID",
  "PARTIALLY_PAID",
  "PAID",
  "VOID",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_METHODS = [
  "CASH",
  "QRIS",
  "DEBIT_CARD",
  "CREDIT_CARD",
  "E_WALLET",
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const STAFF_ROLES = [
  "ADMIN",
  "MANAGER",
  "CASHIER",
  "BARISTA",
  "KITCHEN",
  "SERVER",
] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export interface RolePermissions {
  allowedRoutes: string[];
  defaultRoute: string;
  isReadOnly: boolean;
  canAccessDatabase: boolean;
  canManageStaff: boolean;
  canManageTablesAndQr: boolean;
  canShowDineInQr?: boolean;
  canShowTakeawayQr?: boolean;
  canReserveTable: boolean;
  canPrintBill: boolean;
  canPayOrder: boolean;
  canAdvanceKitchen: boolean;
  canCompleteServedOrder?: boolean;
  canEditMenu: boolean;
  canRespondInquiries: boolean;
}

export const DEFAULT_ROLE_DEFINITIONS: Array<{
  code: StaffRole;
  name: string;
  description: string;
  permissions: RolePermissions;
}> = [
  {
    code: "ADMIN",
    name: "Admin",
    description: "Full access to all cafe operations, staff accounts, and database.",
    permissions: {
      allowedRoutes: [
        "/admin/tables",
        "/admin/kds",
        "/admin/menu",
        "/admin/feedback",
        "/admin/inquiries",
        "/admin/tips",
        "/admin/staff",
      ],
      defaultRoute: "/admin/tables",
      isReadOnly: false,
      canAccessDatabase: true,
      canManageStaff: true,
      canManageTablesAndQr: true,
      canShowDineInQr: true,
      canShowTakeawayQr: true,
      canReserveTable: true,
      canPrintBill: true,
      canPayOrder: true,
      canAdvanceKitchen: true,
      canCompleteServedOrder: true,
      canEditMenu: true,
      canRespondInquiries: false,
    },
  },
  {
    code: "MANAGER",
    name: "Manager (View Only)",
    description: "Can monitor all views and sales reports without modifying floor or kitchen state.",
    permissions: {
      allowedRoutes: [
        "/admin/tables",
        "/admin/kds",
        "/admin/menu",
        "/admin/feedback",
        "/admin/inquiries",
        "/admin/tips",
      ],
      defaultRoute: "/admin/tables",
      isReadOnly: true,
      canAccessDatabase: false,
      canManageStaff: false,
      canManageTablesAndQr: false,
      canShowDineInQr: false,
      canShowTakeawayQr: false,
      canReserveTable: false,
      canPrintBill: false,
      canPayOrder: false,
      canAdvanceKitchen: false,
      canCompleteServedOrder: false,
      canEditMenu: false,
      canRespondInquiries: false,
    },
  },
  {
    code: "CASHIER",
    name: "Cashier",
    description: "Views table availability, prints customer bills, and records payments.",
    permissions: {
      allowedRoutes: ["/admin/tables"],
      defaultRoute: "/admin/tables",
      isReadOnly: false,
      canAccessDatabase: false,
      canManageStaff: false,
      canManageTablesAndQr: false,
      canShowDineInQr: false,
      canShowTakeawayQr: true,
      canReserveTable: false,
      canPrintBill: true,
      canPayOrder: true,
      canAdvanceKitchen: false,
      canCompleteServedOrder: false,
      canEditMenu: false,
      canRespondInquiries: false,
    },
  },
  {
    code: "BARISTA",
    name: "Barista",
    description: "Accesses Kitchen Display System (KDS) to prepare and update drink orders.",
    permissions: {
      allowedRoutes: ["/admin/kds"],
      defaultRoute: "/admin/kds",
      isReadOnly: false,
      canAccessDatabase: false,
      canManageStaff: false,
      canManageTablesAndQr: false,
      canShowDineInQr: false,
      canShowTakeawayQr: false,
      canReserveTable: false,
      canPrintBill: false,
      canPayOrder: false,
      canAdvanceKitchen: true,
      canCompleteServedOrder: false,
      canEditMenu: false,
      canRespondInquiries: false,
    },
  },
  {
    code: "KITCHEN",
    name: "Kitchen",
    description: "Accesses Kitchen Display System (KDS) to cook and update food orders.",
    permissions: {
      allowedRoutes: ["/admin/kds"],
      defaultRoute: "/admin/kds",
      isReadOnly: false,
      canAccessDatabase: false,
      canManageStaff: false,
      canManageTablesAndQr: false,
      canShowDineInQr: false,
      canShowTakeawayQr: false,
      canReserveTable: false,
      canPrintBill: false,
      canPayOrder: false,
      canAdvanceKitchen: true,
      canCompleteServedOrder: false,
      canEditMenu: false,
      canRespondInquiries: false,
    },
  },
  {
    code: "SERVER",
    name: "Staff / Waiter",
    description: "Views table availability, manages reservations, serves orders, replies to personal table feedback, and tracks personal tips.",
    permissions: {
      allowedRoutes: ["/admin/tables", "/admin/tips"],
      defaultRoute: "/admin/tables",
      isReadOnly: false,
      canAccessDatabase: false,
      canManageStaff: false,
      canManageTablesAndQr: false,
      canShowDineInQr: true,
      canShowTakeawayQr: false,
      canReserveTable: true,
      canPrintBill: false,
      canPayOrder: false,
      canAdvanceKitchen: false,
      canCompleteServedOrder: true,
      canEditMenu: false,
      canRespondInquiries: true,
    },
  },
];

export const PRINT_JOB_TYPES = [
  "KITCHEN_TICKET",
  "BARISTA_TICKET",
  "CUSTOMER_BILL",
  "PAYMENT_RECEIPT",
] as const;
export type PrintJobType = (typeof PRINT_JOB_TYPES)[number];

export const PRINT_JOB_STATUSES = [
  "QUEUED",
  "PRINTING",
  "PRINTED",
  "FAILED",
] as const;
export type PrintJobStatus = (typeof PRINT_JOB_STATUSES)[number];

export const INQUIRY_TYPES = [
  "CALL_STAFF",
  "REQUEST_BILL",
  "QUESTION",
  "COMPLAINT",
  "OTHER",
] as const;
export type InquiryType = (typeof INQUIRY_TYPES)[number];

export const INQUIRY_STATUSES = [
  "OPEN",
  "IN_PROGRESS",
  "RESOLVED",
] as const;
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number];

// ============================================================================
// Workflow & Auth Constants
// ============================================================================

export const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING: ["CONFIRMED", "PREPARING", "CANCELLED"],
  CONFIRMED: ["PREPARING", "READY", "CANCELLED"],
  PREPARING: ["READY", "CANCELLED"],
  READY: ["SERVED", "COMPLETED", "CANCELLED"],
  SERVED: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

export const QR_COOKIE_NAME = "qimatu_qr_sid";
export const STAFF_COOKIE_NAME = "qimatu_staff_sid";

export const STAFF_SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;
export const TABLE_CLEANING_DURATION_MS = 10 * 60 * 1000; // 10 minutes
export const QR_SESSION_TTL_SECONDS: Record<OrderType, number> = {
  DINE_IN: 120 * 60,
  TAKEAWAY: 30 * 60,
};
