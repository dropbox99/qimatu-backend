import { sql } from "drizzle-orm";
import {
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  integer,
  boolean,
  timestamp,
  char,
  jsonb,
  primaryKey,
  uniqueIndex,
  index,
  check,
} from "drizzle-orm/pg-core";
import {
  INQUIRY_STATUSES,
  INQUIRY_TYPES,
  MODIFIER_SELECTION_TYPES,
  ORDER_STATUSES,
  ORDER_TYPES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PREP_STATIONS,
  PRINT_JOB_STATUSES,
  PRINT_JOB_TYPES,
  STAFF_ROLES,
  TABLE_STATUSES,
  type OrderType,
  type PrintJobType,
  type RolePermissions,
} from "../utils/constants";

// ============================================================================
// 1. PostgreSQL Enums
// ============================================================================

export const tableStatusEnum = pgEnum("table_status", TABLE_STATUSES);

export const orderTypeEnum = pgEnum("order_type", ORDER_TYPES);

export const prepStationEnum = pgEnum("prep_station", PREP_STATIONS);

export const modifierSelectionTypeEnum = pgEnum(
  "modifier_selection_type",
  MODIFIER_SELECTION_TYPES
);

export const orderStatusEnum = pgEnum("order_status", ORDER_STATUSES);

export const paymentStatusEnum = pgEnum("payment_status", PAYMENT_STATUSES);

export const paymentMethodEnum = pgEnum("payment_method", PAYMENT_METHODS);

export const staffRoleEnum = pgEnum("staff_role", STAFF_ROLES);

export const printJobTypeEnum = pgEnum("print_job_type", PRINT_JOB_TYPES);

export const printJobStatusEnum = pgEnum("print_job_status", PRINT_JOB_STATUSES);

export const inquiryTypeEnum = pgEnum("inquiry_type", INQUIRY_TYPES);

export const inquiryStatusEnum = pgEnum("inquiry_status", INQUIRY_STATUSES);

// ============================================================================
// 2. Floor Plan, Tables & QR Sessions
// ============================================================================

export const zones = pgTable("zones", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 60 }).notNull().unique(),
  description: text("description"),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const tables = pgTable(
  "tables",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    zoneId: uuid("zone_id").references(() => zones.id, { onDelete: "restrict" }),
    tableNumber: varchar("table_number", { length: 20 }).notNull().unique(),
    displayName: varchar("display_name", { length: 60 }),
    capacity: integer("capacity").notNull(),
    status: tableStatusEnum("status").notNull().default("AVAILABLE"),
    hasPowerOutlet: boolean("has_power_outlet").notNull().default(false),
    notes: text("notes"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("tables_capacity_positive", sql`${table.capacity} > 0`),
    index("idx_tables_zone_id").on(table.zoneId),
  ]
);

export const qrCodes = pgTable(
  "qr_codes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tokenHash: char("token_hash", { length: 64 }).notNull().unique(),
    rawToken: varchar("raw_token", { length: 128 }),
    orderType: orderTypeEnum("order_type").notNull(),
    tableId: uuid("table_id").references(() => tables.id, { onDelete: "restrict" }),
    label: varchar("label", { length: 80 }).notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "qr_table_matches_type",
      sql`(${table.orderType} = 'DINE_IN' AND ${table.tableId} IS NOT NULL) OR (${table.orderType} <> 'DINE_IN' AND ${table.tableId} IS NULL)`
    ),
    uniqueIndex("uq_active_qr_per_table")
      .on(table.tableId)
      .where(sql`${table.isActive} = true AND ${table.orderType} = 'DINE_IN'`),
  ]
);

export const qrSessions = pgTable(
  "qr_sessions",
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    qrCodeId: uuid("qr_code_id")
      .notNull()
      .references(() => qrCodes.id, { onDelete: "cascade" }),
    orderType: orderTypeEnum("order_type").notNull(),
    tableId: uuid("table_id").references(() => tables.id, { onDelete: "restrict" }),
    waiterStaffId: uuid("waiter_staff_id").references(() => staffUsers.id, {
      onDelete: "set null",
    }),
    customerName: varchar("customer_name", { length: 80 }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_qr_sessions_table_id").on(table.tableId),
    index("idx_qr_sessions_expires_at").on(table.expiresAt),
  ]
);

// ============================================================================
// 3. Menu & Modifiers
// ============================================================================

export const menuCategories = pgTable("menu_categories", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 80 }).notNull(),
  slug: varchar("slug", { length: 80 }).notNull().unique(),
  description: text("description"),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
});

export const menuItems = pgTable(
  "menu_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => menuCategories.id, { onDelete: "restrict" }),
    sku: varchar("sku", { length: 40 }).unique(),
    name: varchar("name", { length: 120 }).notNull(),
    description: text("description").notNull().default(""),
    basePrice: integer("base_price").notNull(),
    imageUrl: text("image_url"),
    prepStation: prepStationEnum("prep_station").notNull().default("KITCHEN"),
    prepTimeMinutes: integer("prep_time_minutes").notNull().default(10),
    isAvailable: boolean("is_available").notNull().default(true),
    availableForDineIn: boolean("available_for_dine_in").notNull().default(true),
    availableForTakeaway: boolean("available_for_takeaway").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("menu_items_base_price_non_neg", sql`${table.basePrice} >= 0`),
    index("idx_menu_items_category_id").on(table.categoryId),
  ]
);

export const modifierGroups = pgTable("modifier_groups", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 80 }).notNull(),
  selectionType: modifierSelectionTypeEnum("selection_type").notNull(),
  isRequired: boolean("is_required").notNull().default(false),
  minSelections: integer("min_selections").notNull().default(0),
  maxSelections: integer("max_selections").notNull().default(1),
  isActive: boolean("is_active").notNull().default(true),
});

export const modifierOptions = pgTable(
  "modifier_options",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => modifierGroups.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 80 }).notNull(),
    priceDelta: integer("price_delta").notNull().default(0),
    isDefault: boolean("is_default").notNull().default(false),
    isAvailable: boolean("is_available").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (table) => [index("idx_modifier_options_group_id").on(table.groupId)]
);

export const menuItemModifierGroups = pgTable(
  "menu_item_modifier_groups",
  {
    menuItemId: uuid("menu_item_id")
      .notNull()
      .references(() => menuItems.id, { onDelete: "cascade" }),
    modifierGroupId: uuid("modifier_group_id")
      .notNull()
      .references(() => modifierGroups.id, { onDelete: "cascade" }),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.menuItemId, table.modifierGroupId] }),
  ]
);

// ============================================================================
// 4. Roles, Staff & Cafe Configuration
// ============================================================================

export const roles = pgTable("roles", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: varchar("code", { length: 30 }).notNull().unique(),
  name: varchar("name", { length: 60 }).notNull(),
  description: text("description"),
  permissions: jsonb("permissions").$type<RolePermissions>().notNull(),
  isSystem: boolean("is_system").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const staffUsers = pgTable(
  "staff_users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: varchar("name", { length: 80 }).notNull(),
    username: varchar("username", { length: 50 }).notNull().unique(),
    pinHash: text("pin_hash").notNull(),
    passwordEnc: text("password_enc"),
    role: varchar("role", { length: 30 }).notNull(),
    roleId: uuid("role_id").references(() => roles.id, { onDelete: "restrict" }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_staff_users_role_id").on(table.roleId)]
);

export const cafeSettings = pgTable(
  "cafe_settings",
  {
    id: integer("id").primaryKey(),
    cafeName: varchar("cafe_name", { length: 100 }).notNull(),
    address: text("address"),
    phone: varchar("phone", { length: 30 }),
    currencyCode: char("currency_code", { length: 3 }).notNull().default("IDR"),
    taxRateBps: integer("tax_rate_bps").notNull().default(1000), // 10.00%
    serviceChargeBps: integer("service_charge_bps").notNull().default(500), // 5.00%
    receiptFooterText: text("receipt_footer_text"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check("cafe_settings_single_row", sql`${table.id} = 1`)]
);

// ============================================================================
// 5. Orders, Receipts (Struk) & Cashier Payments
// ============================================================================

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderNumber: varchar("order_number", { length: 24 }).notNull().unique(),
    qrCodeId: uuid("qr_code_id")
      .notNull()
      .references(() => qrCodes.id, { onDelete: "restrict" }),
    sessionId: varchar("session_id", { length: 64 })
      .notNull()
      .references(() => qrSessions.id, { onDelete: "restrict" }),
    orderType: orderTypeEnum("order_type").notNull(),
    tableId: uuid("table_id").references(() => tables.id, { onDelete: "restrict" }),
    status: orderStatusEnum("status").notNull().default("PENDING"),
    paymentStatus: paymentStatusEnum("payment_status").notNull().default("UNPAID"),
    customerName: varchar("customer_name", { length: 80 }),
    customerNote: text("customer_note"),
    subtotalAmount: integer("subtotal_amount").notNull(),
    serviceChargeAmount: integer("service_charge_amount").notNull().default(0),
    taxAmount: integer("tax_amount").notNull().default(0),
    discountAmount: integer("discount_amount").notNull().default(0),
    totalAmount: integer("total_amount").notNull(),
    billPrintedAt: timestamp("bill_printed_at", { withTimezone: true }),
    billHandedAt: timestamp("bill_handed_at", { withTimezone: true }),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    servedAt: timestamp("served_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    preferredPaymentMethod: varchar("preferred_payment_method", { length: 20 }),
    servedByStaffId: uuid("served_by_staff_id").references(() => staffUsers.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "order_table_matches_type",
      sql`(${table.orderType} = 'DINE_IN' AND ${table.tableId} IS NOT NULL) OR (${table.orderType} <> 'DINE_IN' AND ${table.tableId} IS NULL)`
    ),
    index("idx_orders_status").on(table.status),
    index("idx_orders_payment_status").on(table.paymentStatus),
    index("idx_orders_created_at").on(table.createdAt),
    index("idx_orders_table_id").on(table.tableId),
  ]
);

export const orderItems = pgTable(
  "order_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    menuItemId: uuid("menu_item_id")
      .notNull()
      .references(() => menuItems.id, { onDelete: "restrict" }),
    itemNameSnapshot: varchar("item_name_snapshot", { length: 120 }).notNull(),
    prepStation: prepStationEnum("prep_station").notNull(),
    quantity: integer("quantity").notNull(),
    unitBasePrice: integer("unit_base_price").notNull(),
    modifiersTotal: integer("modifiers_total").notNull().default(0),
    lineTotal: integer("line_total").notNull(),
    specialInstructions: text("special_instructions"),
    isPrepared: boolean("is_prepared").notNull().default(false),
    preparedAt: timestamp("prepared_at", { withTimezone: true }),
  },
  (table) => [
    check("order_items_qty_positive", sql`${table.quantity} > 0`),
    index("idx_order_items_order_id").on(table.orderId),
  ]
);

export const orderItemModifiers = pgTable(
  "order_item_modifiers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderItemId: uuid("order_item_id")
      .notNull()
      .references(() => orderItems.id, { onDelete: "cascade" }),
    modifierOptionId: uuid("modifier_option_id").references(() => modifierOptions.id, {
      onDelete: "set null",
    }),
    groupNameSnapshot: varchar("group_name_snapshot", { length: 80 }).notNull(),
    optionNameSnapshot: varchar("option_name_snapshot", { length: 80 }).notNull(),
    priceDeltaSnapshot: integer("price_delta_snapshot").notNull(),
  },
  (table) => [index("idx_order_item_modifiers_order_item_id").on(table.orderItemId)]
);

export const orderStatusLogs = pgTable(
  "order_status_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    fromStatus: orderStatusEnum("from_status"),
    toStatus: orderStatusEnum("to_status").notNull(),
    changedByStaffId: uuid("changed_by_staff_id").references(() => staffUsers.id, {
      onDelete: "set null",
    }),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_order_status_logs_order_id").on(table.orderId)]
);

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    receiptNumber: varchar("receipt_number", { length: 32 }).notNull().unique(),
    method: paymentMethodEnum("method").notNull(),
    amountDue: integer("amount_due").notNull(),
    amountTendered: integer("amount_tendered").notNull(),
    changeAmount: integer("change_amount").notNull().default(0),
    referenceCode: varchar("reference_code", { length: 100 }),
    cashierStaffId: uuid("cashier_staff_id").references(() => staffUsers.id, {
      onDelete: "restrict",
    }),
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("idx_payments_order_id").on(table.orderId)]
);

export interface ReceiptPayload {
  cafeName: string;
  address: string | null;
  phone: string | null;
  footerText: string | null;
  currencyCode: string;
  jobType: PrintJobType;
  orderNumber: string;
  orderType: OrderType;
  tableNumber: string | null;
  customerName: string | null;
  createdAt: string;
  items: Array<{
    name: string;
    quantity: number;
    unitBasePrice: number;
    modifiersTotal: number;
    lineTotal: number;
    specialInstructions: string | null;
    modifiers: Array<{
      groupName: string;
      optionName: string;
      priceDelta: number;
    }>;
  }>;
  subtotalAmount: number;
  serviceChargeAmount: number;
  serviceChargeLabel: string;
  taxAmount: number;
  taxLabel: string;
  discountAmount: number;
  tipAmount?: number;
  tipWaiterName?: string | null;
  totalAmount: number;
  payQrUrl?: string | null;
  payQrSvg?: string | null;
  payment?: {
    receiptNumber: string;
    method: string;
    amountTendered: number;
    changeAmount: number;
    paidAt: string;
  };
}

export const printJobs = pgTable(
  "print_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    jobType: printJobTypeEnum("job_type").notNull(),
    status: printJobStatusEnum("status").notNull().default("QUEUED"),
    payloadJson: jsonb("payload_json").$type<ReceiptPayload>().notNull(),
    attempts: integer("attempts").notNull().default(0),
    errorMessage: text("error_message"),
    printedAt: timestamp("printed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_print_jobs_order_id").on(table.orderId),
    index("idx_print_jobs_status").on(table.status),
  ]
);

// ============================================================================
// 6. Customer Inquiries & Table Service Calls
// ============================================================================

export const customerInquiries = pgTable(
  "customer_inquiries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sessionId: varchar("session_id", { length: 64 }).references(() => qrSessions.id, {
      onDelete: "set null",
    }),
    orderType: orderTypeEnum("order_type").notNull(),
    tableId: uuid("table_id").references(() => tables.id, { onDelete: "set null" }),
    assignedWaiterStaffId: uuid("assigned_waiter_staff_id").references(() => staffUsers.id, {
      onDelete: "set null",
    }),
    type: inquiryTypeEnum("type").notNull().default("QUESTION"),
    status: inquiryStatusEnum("status").notNull().default("OPEN"),
    customerName: varchar("customer_name", { length: 80 }),
    message: text("message").notNull(),
    staffReply: text("staff_reply"),
    resolvedByStaffId: uuid("resolved_by_staff_id").references(() => staffUsers.id, {
      onDelete: "set null",
    }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_customer_inquiries_status").on(table.status),
    index("idx_customer_inquiries_created_at").on(table.createdAt),
    index("idx_customer_inquiries_table_id").on(table.tableId),
    index("idx_customer_inquiries_waiter_id").on(table.assignedWaiterStaffId),
  ]
);

// ============================================================================
// 7. Waiter Tips
// ============================================================================

export const waiterTips = pgTable(
  "waiter_tips",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .unique()
      .references(() => orders.id, { onDelete: "cascade" }),
    waiterStaffId: uuid("waiter_staff_id")
      .notNull()
      .references(() => staffUsers.id, { onDelete: "restrict" }),
    amount: integer("amount").notNull().default(0),
    rating: integer("rating"),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("waiter_tips_amount_non_negative", sql`${table.amount} >= 0`),
    index("idx_waiter_tips_waiter_staff_id").on(table.waiterStaffId),
    index("idx_waiter_tips_created_at").on(table.createdAt),
  ]
);
