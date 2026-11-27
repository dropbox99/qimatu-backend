import { z } from "zod";

const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Username must be at least 3 characters.")
  .max(50)
  .regex(
    /^[a-z0-9._-]+$/,
    "Username may only contain lowercase letters, numbers, dots, underscores, or hyphens."
  );

export const createStaffSchema = z.object({
  name: z.string().trim().min(2, "Full name must be at least 2 characters.").max(80),
  username: usernameSchema,
  password: z.string().min(4, "Password must be at least 4 characters.").max(64),
  roleId: z.string().uuid("Please select a valid role."),
  isActive: z.boolean().default(true),
});

export const updateStaffSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  username: usernameSchema.optional(),
  password: z.string().min(4, "Password must be at least 4 characters.").max(64).optional(),
  roleId: z.string().uuid().optional(),
  isActive: z.boolean().optional(),
});

const roleCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(2, "Role code must be at least 2 characters.")
  .max(30, "Role code must be at most 30 characters.")
  .regex(/^[A-Z][A-Z0-9_]*$/, "Role code must start with a letter and use only A-Z, 0-9, or _.");

const VALID_ADMIN_ROUTES = [
  "/admin/tables",
  "/admin/kds",
  "/admin/menu",
  "/admin/feedback",
  "/admin/inquiries",
  "/admin/tips",
  "/admin/staff",
] as const;

export const rolePermissionsSchema = z.object({
  allowedRoutes: z.array(z.enum(VALID_ADMIN_ROUTES)).min(1, "Select at least one allowed page."),
  defaultRoute: z.enum(VALID_ADMIN_ROUTES),
  isReadOnly: z.boolean().default(false),
  canAccessDatabase: z.boolean().default(false),
  canManageStaff: z.boolean().default(false),
  canManageTablesAndQr: z.boolean().default(false),
  canShowDineInQr: z.boolean().default(false),
  canShowTakeawayQr: z.boolean().default(false),
  canReserveTable: z.boolean().default(false),
  canPrintBill: z.boolean().default(false),
  canPayOrder: z.boolean().default(false),
  canAdvanceKitchen: z.boolean().default(false),
  canCompleteServedOrder: z.boolean().default(false),
  canEditMenu: z.boolean().default(false),
  canRespondInquiries: z.boolean().default(false),
});

export const createRoleSchema = z.object({
  code: roleCodeSchema,
  name: z.string().trim().min(2, "Role name must be at least 2 characters.").max(60),
  description: z.string().trim().max(300).optional(),
  permissions: rolePermissionsSchema,
});

export const updateRoleSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  description: z.string().trim().max(300).nullable().optional(),
  permissions: rolePermissionsSchema.optional(),
});
