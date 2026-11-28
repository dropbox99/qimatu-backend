import { Router } from "express";
import { requireStaff } from "../services/auth.service";
import { staffLoginLimiter, staffLoginUsernameLimiter } from "../utils/security";
import {
  createTable,
  createZone,
  deleteZone,
  getCafeSettings,
  getCurrentStaff,
  listAdminOrders,
  listPrintJobs,
  listTablesAndQr,
  markOrderBillHanded,
  payOrder,
  printOrderBill,
  retryPrintJob,
  rotateAllQrCodesHandler,
  rotateQrCode,
  staffLogin,
  staffLogout,
  streamStaffEvents,
  toggleOrderItemPrepared,
  updateCafeSettings,
  updateOrderStatus,
  updateTableStatus,
} from "../functions/admin.function";
import {
  listAdminInquiries,
  queryOrderInquiry,
  updateAdminInquiry,
} from "../functions/inquiry.function";
import {
  createCategory,
  createMenuItem,
  deleteCategory,
  deleteMenuItem,
  listAdminMenu,
  updateCategory,
  updateMenuItem,
} from "../functions/menu.function";
import {
  createRole,
  createStaffUser,
  deleteRole,
  deleteStaffUser,
  listRoles,
  listStaffUsers,
  updateRole,
  updateStaffUser,
} from "../functions/staff.function";
import { getTipAccumulation } from "../functions/tip.function";
import { createAdminMidtransQris } from "../functions/midtrans.function";

export const adminRouter = Router();

// Staff Auth
adminRouter.post("/auth/login", staffLoginLimiter, staffLoginUsernameLimiter, staffLogin);
adminRouter.post("/auth/logout", staffLogout);
adminRouter.get("/auth/me", requireStaff(), getCurrentStaff);

// Live Staff SSE
adminRouter.get("/events", requireStaff(), streamStaffEvents);

// Orders, KDS & Cashier Payments
adminRouter.get(
  "/orders",
  requireStaff(
    ["ADMIN", "MANAGER", "BARISTA", "KITCHEN", "CASHIER"],
    (p) =>
      p.allowedRoutes.includes("/admin/kds") ||
      p.canAdvanceKitchen ||
      p.canPayOrder ||
      p.canPrintBill
  ),
  listAdminOrders
);
adminRouter.patch(
  "/orders/:id/status",
  requireStaff(
    ["ADMIN", "BARISTA", "KITCHEN", "SERVER"],
    (p) => p.canAdvanceKitchen || Boolean(p.canCompleteServedOrder)
  ),
  updateOrderStatus
);
adminRouter.post(
  "/orders/:id/bill-handed",
  requireStaff(["ADMIN", "SERVER"], (p) => Boolean(p.canCompleteServedOrder)),
  markOrderBillHanded
);
adminRouter.patch(
  "/order-items/:id/prepared",
  requireStaff(["ADMIN", "BARISTA", "KITCHEN"], (p) => p.canAdvanceKitchen),
  toggleOrderItemPrepared
);
adminRouter.post(
  "/orders/:id/pay",
  requireStaff(["ADMIN", "CASHIER"], (p) => p.canPayOrder),
  payOrder
);
adminRouter.post(
  "/orders/:id/midtrans/qris",
  requireStaff(["ADMIN", "CASHIER"], (p) => p.canPayOrder),
  createAdminMidtransQris
);

// Floor Zones, Tables & QR Code Management
adminRouter.post(
  "/zones",
  requireStaff(["ADMIN"], (p) => p.canManageTablesAndQr),
  createZone
);
adminRouter.delete(
  "/zones/:id",
  requireStaff(["ADMIN"], (p) => p.canManageTablesAndQr),
  deleteZone
);
adminRouter.get(
  "/tables",
  requireStaff(["ADMIN", "MANAGER", "CASHIER", "SERVER"], (p) =>
    p.allowedRoutes.includes("/admin/tables")
  ),
  listTablesAndQr
);
adminRouter.post(
  "/tables",
  requireStaff(["ADMIN"], (p) => p.canManageTablesAndQr),
  createTable
);
adminRouter.patch(
  "/tables/:id/status",
  requireStaff(["ADMIN", "SERVER"], (p) => p.canManageTablesAndQr || p.canReserveTable),
  updateTableStatus
);
adminRouter.post(
  "/qr-codes/rotate",
  requireStaff(["ADMIN"], (p) => p.canManageTablesAndQr),
  rotateQrCode
);
adminRouter.post(
  "/qr-codes/rotate-all",
  requireStaff(["ADMIN"], (p) => p.canManageTablesAndQr),
  rotateAllQrCodesHandler
);

// Print Jobs (Admin & Cashier only)
adminRouter.get(
  "/print-jobs",
  requireStaff(["ADMIN", "CASHIER"], (p) => p.canPrintBill),
  listPrintJobs
);
adminRouter.post(
  "/orders/:id/print-bill",
  requireStaff(["ADMIN", "CASHIER"], (p) => p.canPrintBill),
  printOrderBill
);
adminRouter.post(
  "/print-jobs/:id/retry",
  requireStaff(["ADMIN", "CASHIER"], (p) => p.canPrintBill),
  retryPrintJob
);

// Cafe Settings
adminRouter.get(
  "/settings",
  requireStaff(["ADMIN", "MANAGER"], (p) => p.canManageTablesAndQr || p.isReadOnly),
  getCafeSettings
);
adminRouter.patch(
  "/settings",
  requireStaff(["ADMIN"], (p) => p.canManageTablesAndQr),
  updateCafeSettings
);

// Menu Management (Admin manages; Manager view-only)
adminRouter.get(
  "/menu",
  requireStaff(["ADMIN", "MANAGER"], (p) => p.allowedRoutes.includes("/admin/menu")),
  listAdminMenu
);
adminRouter.post(
  "/menu/categories",
  requireStaff(["ADMIN"], (p) => p.canEditMenu),
  createCategory
);
adminRouter.patch(
  "/menu/categories/:id",
  requireStaff(["ADMIN"], (p) => p.canEditMenu),
  updateCategory
);
adminRouter.delete(
  "/menu/categories/:id",
  requireStaff(["ADMIN"], (p) => p.canEditMenu),
  deleteCategory
);
adminRouter.post(
  "/menu/items",
  requireStaff(["ADMIN"], (p) => p.canEditMenu),
  createMenuItem
);
adminRouter.patch(
  "/menu/items/:id",
  requireStaff(["ADMIN"], (p) => p.canEditMenu),
  updateMenuItem
);
adminRouter.delete(
  "/menu/items/:id",
  requireStaff(["ADMIN"], (p) => p.canEditMenu),
  deleteMenuItem
);

// Guest Feedbacks (Admin & Manager view all read-only; Waiter sees & replies to own assigned tables)
// Order & Sales Inquiry (Admin & Manager only)
adminRouter.get(
  "/inquiries",
  requireStaff(["ADMIN", "MANAGER", "SERVER"], (p) =>
    p.allowedRoutes.includes("/admin/feedback")
  ),
  listAdminInquiries
);
adminRouter.patch(
  "/inquiries/:id",
  requireStaff(["SERVER"], (p) => p.canRespondInquiries),
  updateAdminInquiry
);
adminRouter.get(
  "/inquiries/orders",
  requireStaff(["ADMIN", "MANAGER"], (p) => p.allowedRoutes.includes("/admin/inquiries")),
  queryOrderInquiry
);

// Waiter Tips Accumulation (Admin & Manager see all; Waiter sees own tips)
adminRouter.get(
  "/tips",
  requireStaff(["ADMIN", "MANAGER", "SERVER"], (p) => p.allowedRoutes.includes("/admin/tips")),
  getTipAccumulation
);

// Roles & Staff Account Management
// Role mutations are strictly ADMIN-only to prevent privilege escalation.
adminRouter.get("/roles", requireStaff(["ADMIN"], (p) => p.canManageStaff), listRoles);
adminRouter.post("/roles", requireStaff(["ADMIN"]), createRole);
adminRouter.patch("/roles/:id", requireStaff(["ADMIN"]), updateRole);
adminRouter.delete("/roles/:id", requireStaff(["ADMIN"]), deleteRole);
adminRouter.get("/staff", requireStaff(["ADMIN"], (p) => p.canManageStaff), listStaffUsers);
adminRouter.post("/staff", requireStaff(["ADMIN"], (p) => p.canManageStaff), createStaffUser);
adminRouter.patch("/staff/:id", requireStaff(["ADMIN"], (p) => p.canManageStaff), updateStaffUser);
adminRouter.delete("/staff/:id", requireStaff(["ADMIN"], (p) => p.canManageStaff), deleteStaffUser);
