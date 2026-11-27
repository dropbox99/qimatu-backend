import crypto from "crypto";
import bcrypt from "bcryptjs";
import type { Request, Response, NextFunction } from "express";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "../db";
import { qrCodes, qrSessions, roles, staffUsers, tables } from "../db/schema";
import { env } from "../config/env";
import { generateRawToken, hashToken } from "../utils/common";
import {
  DEFAULT_ROLE_DEFINITIONS,
  QR_COOKIE_NAME,
  QR_SESSION_TTL_SECONDS,
  STAFF_COOKIE_NAME,
  STAFF_SESSION_MAX_AGE_MS,
  type OrderType,
  type RolePermissions,
} from "../utils/constants";

// Tracks logged-out staff token nonces until their natural expiration
const revokedStaffTokens = new Map<string, number>();

function pruneRevokedStaffTokens(): void {
  const now = Date.now();
  for (const [nonce, exp] of revokedStaffTokens.entries()) {
    if (exp <= now) revokedStaffTokens.delete(nonce);
  }
}

export interface ActiveQrSession {
  sessionId: string;
  qrCodeId: string;
  orderType: OrderType;
  tableId: string | null;
  tableNumber: string | null;
  tableDisplayName: string | null;
  waiterStaffId: string | null;
  customerName: string | null;
  expiresAt: string;
}

export interface AuthenticatedStaff {
  id: string;
  name: string;
  username: string;
  role: string;
  roleId: string | null;
  roleName: string | null;
  permissions: RolePermissions;
}

function resolveFallbackPermissions(roleCode: string): RolePermissions {
  const def = DEFAULT_ROLE_DEFINITIONS.find((r) => r.code === roleCode);
  if (def) return def.permissions;
  return {
    allowedRoutes: ["/admin/tables"],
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
  };
}

declare global {
  namespace Express {
    interface Request {
      qrSession?: ActiveQrSession;
      staff?: AuthenticatedStaff;
    }
  }
}

export function signValue(value: string): string {
  const sig = crypto
    .createHmac("sha256", env.SESSION_SECRET)
    .update(value)
    .digest("base64url");
  return `${value}.${sig}`;
}

export function verifySignedValue(signed: string | undefined): string | null {
  if (!signed) return null;
  const idx = signed.lastIndexOf(".");
  if (idx <= 0) return null;
  const value = signed.slice(0, idx);
  const providedSig = signed.slice(idx + 1);
  const expectedSig = crypto
    .createHmac("sha256", env.SESSION_SECRET)
    .update(value)
    .digest("base64url");

  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  return value;
}

export async function createSessionFromQrToken(
  rawToken: string,
  waiterStaffId?: string
): Promise<{
  signedCookie: string;
  maxAgeMs: number;
  session: ActiveQrSession;
} | null> {
  const tokenHash = hashToken(rawToken);

  const [row] = await db
    .select({
      qrId: qrCodes.id,
      orderType: qrCodes.orderType,
      tableId: qrCodes.tableId,
      qrActive: qrCodes.isActive,
      tableNumber: tables.tableNumber,
      tableDisplayName: tables.displayName,
      tableActive: tables.isActive,
      tableStatus: tables.status,
    })
    .from(qrCodes)
    .leftJoin(tables, eq(qrCodes.tableId, tables.id))
    .where(eq(qrCodes.tokenHash, tokenHash))
    .limit(1);

  if (!row || !row.qrActive) return null;
  if (row.orderType === "DINE_IN" && (!row.tableActive || row.tableStatus === "CLEANING")) {
    return null;
  }

  let validatedWaiterId: string | null = null;
  if (waiterStaffId && row.orderType === "DINE_IN") {
    const [waiter] = await db
      .select({ id: staffUsers.id })
      .from(staffUsers)
      .where(and(eq(staffUsers.id, waiterStaffId), eq(staffUsers.isActive, true)))
      .limit(1);
    if (waiter) {
      validatedWaiterId = waiter.id;
    }
  }

  const sessionId = generateRawToken(24);
  const maxAgeSeconds = QR_SESSION_TTL_SECONDS[row.orderType];
  const expiresAt = new Date(Date.now() + maxAgeSeconds * 1000);

  await db.insert(qrSessions).values({
    id: sessionId,
    qrCodeId: row.qrId,
    orderType: row.orderType,
    tableId: row.tableId,
    waiterStaffId: validatedWaiterId,
    expiresAt,
  });

  return {
    signedCookie: signValue(sessionId),
    maxAgeMs: maxAgeSeconds * 1000,
    session: {
      sessionId,
      qrCodeId: row.qrId,
      orderType: row.orderType,
      tableId: row.tableId,
      tableNumber: row.tableNumber ?? null,
      tableDisplayName: row.tableDisplayName ?? null,
      waiterStaffId: validatedWaiterId,
      customerName: null,
      expiresAt: expiresAt.toISOString(),
    },
  };
}

export async function getActiveQrSessionFromCookie(
  rawCookie: string | undefined
): Promise<ActiveQrSession | null> {
  const sessionId = verifySignedValue(rawCookie);
  if (!sessionId) return null;

  const [row] = await db
    .select({
      sessionId: qrSessions.id,
      qrCodeId: qrSessions.qrCodeId,
      orderType: qrSessions.orderType,
      tableId: qrSessions.tableId,
      waiterStaffId: qrSessions.waiterStaffId,
      customerName: qrSessions.customerName,
      expiresAt: qrSessions.expiresAt,
      qrActive: qrCodes.isActive,
      tableNumber: tables.tableNumber,
      tableDisplayName: tables.displayName,
      tableActive: tables.isActive,
    })
    .from(qrSessions)
    .innerJoin(qrCodes, eq(qrCodes.id, qrSessions.qrCodeId))
    .leftJoin(tables, eq(tables.id, qrSessions.tableId))
    .where(
      and(
        eq(qrSessions.id, sessionId),
        isNull(qrSessions.closedAt),
        gt(qrSessions.expiresAt, new Date())
      )
    )
    .limit(1);

  if (!row || !row.qrActive) return null;
  if (row.orderType === "DINE_IN" && !row.tableActive) return null;

  return {
    sessionId: row.sessionId,
    qrCodeId: row.qrCodeId,
    orderType: row.orderType,
    tableId: row.tableId,
    tableNumber: row.tableNumber ?? null,
    tableDisplayName: row.tableDisplayName ?? null,
    waiterStaffId: row.waiterStaffId ?? null,
    customerName: row.customerName ?? null,
    expiresAt: row.expiresAt.toISOString(),
  };
}

export async function closeQrSessionFromCookie(rawCookie: string | undefined): Promise<void> {
  const sessionId = verifySignedValue(rawCookie);
  if (!sessionId) return;
  await db
    .update(qrSessions)
    .set({ closedAt: new Date() })
    .where(and(eq(qrSessions.id, sessionId), isNull(qrSessions.closedAt)));
}

export async function authenticateStaff(
  username: string,
  pin: string
): Promise<{ staff: AuthenticatedStaff; signedCookie: string } | null> {
  const [user] = await db
    .select({
      id: staffUsers.id,
      name: staffUsers.name,
      username: staffUsers.username,
      pinHash: staffUsers.pinHash,
      role: staffUsers.role,
      roleId: staffUsers.roleId,
      roleName: roles.name,
      rolePermissions: roles.permissions,
    })
    .from(staffUsers)
    .leftJoin(roles, eq(roles.id, staffUsers.roleId))
    .where(and(eq(staffUsers.username, username.trim().toLowerCase()), eq(staffUsers.isActive, true)))
    .limit(1);

  if (!user) return null;
  const ok = await bcrypt.compare(pin, user.pinHash);
  if (!ok) return null;

  const staff: AuthenticatedStaff = {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
    roleId: user.roleId,
    roleName: user.roleName ?? user.role,
    permissions: user.rolePermissions ?? resolveFallbackPermissions(user.role),
  };

  const expiresAtMs = Date.now() + STAFF_SESSION_MAX_AGE_MS;
  const nonce = generateRawToken(12);
  const tokenPayload = `${user.id}:${expiresAtMs}:${nonce}`;

  return {
    staff,
    signedCookie: signValue(tokenPayload),
  };
}

export function revokeStaffCookie(rawCookie: string | undefined): void {
  pruneRevokedStaffTokens();
  const payload = verifySignedValue(rawCookie);
  if (!payload) return;
  const parts = payload.split(":");
  if (parts.length !== 3) return;
  const exp = Number(parts[1]);
  const nonce = parts[2];
  if (nonce && Number.isFinite(exp) && exp > Date.now()) {
    revokedStaffTokens.set(nonce, exp);
  }
}

export async function getStaffFromCookie(
  rawCookie: string | undefined
): Promise<AuthenticatedStaff | null> {
  pruneRevokedStaffTokens();
  const payload = verifySignedValue(rawCookie);
  if (!payload) return null;

  const parts = payload.split(":");
  if (parts.length !== 3) return null;
  const [staffId, expRaw, nonce] = parts;
  const exp = Number(expRaw);
  if (!staffId || !nonce || !Number.isFinite(exp) || exp <= Date.now()) {
    return null;
  }
  if (revokedStaffTokens.has(nonce)) {
    return null;
  }

  const [user] = await db
    .select({
      id: staffUsers.id,
      name: staffUsers.name,
      username: staffUsers.username,
      role: staffUsers.role,
      roleId: staffUsers.roleId,
      roleName: roles.name,
      rolePermissions: roles.permissions,
    })
    .from(staffUsers)
    .leftJoin(roles, eq(roles.id, staffUsers.roleId))
    .where(and(eq(staffUsers.id, staffId), eq(staffUsers.isActive, true)))
    .limit(1);

  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
    roleId: user.roleId,
    roleName: user.roleName ?? user.role,
    permissions: user.rolePermissions ?? resolveFallbackPermissions(user.role),
  };
}

export async function requireQrSession(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const rawCookie = req.cookies?.[QR_COOKIE_NAME] as string | undefined;
    const session = await getActiveQrSessionFromCookie(rawCookie);
    if (!session) {
      res.status(401).json({
        error: "QR_SESSION_REQUIRED",
        message: "Please scan a valid table or take-away QR code to order.",
      });
      return;
    }
    req.qrSession = session;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireStaff(
  allowedRoles?: string[],
  permissionCheck?: (permissions: RolePermissions) => boolean
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const rawCookie = req.cookies?.[STAFF_COOKIE_NAME] as string | undefined;
      const staff = await getStaffFromCookie(rawCookie);
      if (!staff) {
        res.status(401).json({
          error: "STAFF_AUTH_REQUIRED",
          message: "Staff authentication required.",
        });
        return;
      }
      if (allowedRoles && allowedRoles.length > 0) {
        const hasRole = allowedRoles.includes(staff.role);
        const hasPermission = permissionCheck ? permissionCheck(staff.permissions) : false;
        if (!hasRole && !hasPermission) {
          res.status(403).json({
            error: "FORBIDDEN",
            message: `Role ${staff.role} is not authorized for this action.`,
          });
          return;
        }
      }
      req.staff = staff;
      next();
    } catch (err) {
      next(err);
    }
  };
}
