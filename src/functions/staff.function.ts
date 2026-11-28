import bcrypt from "bcryptjs";
import type { NextFunction, Request, Response } from "express";
import { and, asc, eq, ne } from "drizzle-orm";
import { db } from "../db";
import { payments, roles, staffUsers } from "../db/schema";
import { decryptSecret, encryptSecret } from "../utils/common";
import { uuidParamSchema } from "../utils/zod/admin.schema";
import {
  createRoleSchema,
  createStaffSchema,
  updateRoleSchema,
  updateStaffSchema,
} from "../utils/zod/staff.schema";

export async function listRoles(_req: Request, res: Response, next: NextFunction) {
  try {
    const allRoles = await db.select().from(roles).orderBy(asc(roles.name));
    res.json({ roles: allRoles });
  } catch (err) {
    next(err);
  }
}

function isPrivilegedRole(role: typeof roles.$inferSelect): boolean {
  return (
    role.code === "ADMIN" ||
    Boolean(role.permissions?.canAccessDatabase) ||
    Boolean(role.permissions?.canManageStaff)
  );
}

export async function createRole(req: Request, res: Response, next: NextFunction) {
  try {
    if (req.staff?.role !== "ADMIN") {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "Only ADMIN accounts can create roles.",
      });
      return;
    }

    const body = createRoleSchema.parse(req.body);

    const existing = await db
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.code, body.code))
      .limit(1);

    if (existing.length > 0) {
      res.status(409).json({
        error: "ROLE_CODE_TAKEN",
        message: `Role code "${body.code}" already exists.`,
      });
      return;
    }

    const allowedRoutes = Array.from(new Set(body.permissions.allowedRoutes));
    const defaultRoute = allowedRoutes.includes(body.permissions.defaultRoute)
      ? body.permissions.defaultRoute
      : allowedRoutes[0];

    const [created] = await db
      .insert(roles)
      .values({
        code: body.code,
        name: body.name,
        description: body.description || null,
        permissions: {
          ...body.permissions,
          allowedRoutes,
          defaultRoute,
        },
        isSystem: false,
      })
      .returning();

    res.status(201).json({ role: created });
  } catch (err) {
    next(err);
  }
}

export async function updateRole(req: Request, res: Response, next: NextFunction) {
  try {
    if (req.staff?.role !== "ADMIN") {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "Only ADMIN accounts can modify roles.",
      });
      return;
    }

    const id = uuidParamSchema.parse(req.params.id);
    const body = updateRoleSchema.parse(req.body);

    const [existing] = await db.select().from(roles).where(eq(roles.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: "ROLE_NOT_FOUND", message: "Role not found." });
      return;
    }

    if (existing.code === "ADMIN") {
      res.status(400).json({
        error: "CANNOT_EDIT_ADMIN_ROLE",
        message: "The built-in ADMIN role cannot be modified.",
      });
      return;
    }

    const updates: Partial<typeof roles.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (body.name !== undefined) updates.name = body.name;
    if (body.description !== undefined) updates.description = body.description;
    if (body.permissions !== undefined) {
      const allowedRoutes = Array.from(new Set(body.permissions.allowedRoutes));
      const defaultRoute = allowedRoutes.includes(body.permissions.defaultRoute)
        ? body.permissions.defaultRoute
        : allowedRoutes[0];
      updates.permissions = {
        ...body.permissions,
        allowedRoutes,
        defaultRoute,
      };
    }

    const [updated] = await db
      .update(roles)
      .set(updates)
      .where(eq(roles.id, id))
      .returning();

    res.json({ role: updated });
  } catch (err) {
    next(err);
  }
}

export async function deleteRole(req: Request, res: Response, next: NextFunction) {
  try {
    if (req.staff?.role !== "ADMIN") {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "Only ADMIN accounts can delete roles.",
      });
      return;
    }

    const id = uuidParamSchema.parse(req.params.id);

    const [existing] = await db.select().from(roles).where(eq(roles.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: "ROLE_NOT_FOUND", message: "Role not found." });
      return;
    }

    if (existing.isSystem) {
      res.status(400).json({
        error: "CANNOT_DELETE_SYSTEM_ROLE",
        message: "Built-in system roles cannot be deleted.",
      });
      return;
    }

    const assigned = await db
      .select({ id: staffUsers.id })
      .from(staffUsers)
      .where(eq(staffUsers.roleId, id))
      .limit(1);

    if (assigned.length > 0) {
      res.status(409).json({
        error: "ROLE_IN_USE",
        message: "Reassign or remove staff accounts using this role before deleting it.",
      });
      return;
    }

    await db.delete(roles).where(eq(roles.id, id));
    res.json({ ok: true, id });
  } catch (err) {
    next(err);
  }
}

export async function listStaffUsers(req: Request, res: Response, next: NextFunction) {
  try {
    const callerIsAdmin = req.staff?.role === "ADMIN";
    const [allRoles, rows] = await Promise.all([
      db.select().from(roles).orderBy(asc(roles.name)),
      db
        .select({
          id: staffUsers.id,
          name: staffUsers.name,
          username: staffUsers.username,
          passwordEnc: staffUsers.passwordEnc,
          role: staffUsers.role,
          roleId: staffUsers.roleId,
          roleName: roles.name,
          roleDescription: roles.description,
          isActive: staffUsers.isActive,
          createdAt: staffUsers.createdAt,
        })
        .from(staffUsers)
        .leftJoin(roles, eq(roles.id, staffUsers.roleId))
        .orderBy(asc(staffUsers.createdAt), asc(staffUsers.name)),
    ]);

    res.json({
      roles: allRoles,
      staff: rows.map(({ passwordEnc, ...u }) => ({
        ...u,
        // Never leak decrypted credentials to non-ADMIN staff managers
        password: callerIsAdmin ? decryptSecret(passwordEnc) : null,
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function createStaffUser(req: Request, res: Response, next: NextFunction) {
  try {
    const body = createStaffSchema.parse(req.body);

    const [roleRow] = await db
      .select()
      .from(roles)
      .where(eq(roles.id, body.roleId))
      .limit(1);

    if (!roleRow) {
      res.status(400).json({ error: "INVALID_ROLE", message: "Selected role does not exist." });
      return;
    }

    if (req.staff?.role !== "ADMIN" && isPrivilegedRole(roleRow)) {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "Only ADMIN accounts can create privileged or ADMIN staff accounts.",
      });
      return;
    }

    const existing = await db
      .select({ id: staffUsers.id })
      .from(staffUsers)
      .where(eq(staffUsers.username, body.username))
      .limit(1);

    if (existing.length > 0) {
      res.status(409).json({
        error: "USERNAME_TAKEN",
        message: `Username "${body.username}" is already in use.`,
      });
      return;
    }

    const pinHash = await bcrypt.hash(body.password, 10);
    const passwordEnc = encryptSecret(body.password);

    const [created] = await db
      .insert(staffUsers)
      .values({
        name: body.name,
        username: body.username,
        pinHash,
        passwordEnc,
        role: roleRow.code,
        roleId: roleRow.id,
        isActive: body.isActive,
      })
      .returning({
        id: staffUsers.id,
        name: staffUsers.name,
        username: staffUsers.username,
        role: staffUsers.role,
        roleId: staffUsers.roleId,
        isActive: staffUsers.isActive,
        createdAt: staffUsers.createdAt,
      });

    res.status(201).json({
      staff: {
        ...created,
        roleName: roleRow.name,
        roleDescription: roleRow.description,
        password: body.password,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function updateStaffUser(req: Request, res: Response, next: NextFunction) {
  try {
    const id = uuidParamSchema.parse(req.params.id);
    const body = updateStaffSchema.parse(req.body);
    const callerIsAdmin = req.staff?.role === "ADMIN";

    const [existingUser] = await db
      .select()
      .from(staffUsers)
      .where(eq(staffUsers.id, id))
      .limit(1);

    if (!existingUser) {
      res.status(404).json({ error: "STAFF_NOT_FOUND", message: "Staff account not found." });
      return;
    }

    if (!callerIsAdmin && existingUser.role === "ADMIN") {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "Only ADMIN accounts can modify an ADMIN user.",
      });
      return;
    }

    let targetRole: typeof roles.$inferSelect | null = null;
    if (body.roleId) {
      const [foundRole] = await db
        .select()
        .from(roles)
        .where(eq(roles.id, body.roleId))
        .limit(1);

      if (!foundRole) {
        res.status(400).json({ error: "INVALID_ROLE", message: "Selected role does not exist." });
        return;
      }
      if (!callerIsAdmin && isPrivilegedRole(foundRole)) {
        res.status(403).json({
          error: "FORBIDDEN",
          message: "Only ADMIN accounts can assign ADMIN or privileged roles.",
        });
        return;
      }
      targetRole = foundRole;
    }

    if (id === req.staff!.id) {
      if (body.isActive === false) {
        res.status(400).json({
          error: "CANNOT_DEACTIVATE_SELF",
          message: "You cannot deactivate your own account.",
        });
        return;
      }
      if (!callerIsAdmin && targetRole && targetRole.id !== existingUser.roleId) {
        res.status(403).json({
          error: "FORBIDDEN",
          message: "You cannot change your own role.",
        });
        return;
      }
      if (callerIsAdmin && targetRole && targetRole.code !== "ADMIN") {
        res.status(400).json({
          error: "CANNOT_DEMOTE_SELF",
          message: "You cannot remove the ADMIN role from your own account.",
        });
        return;
      }
    }

    if (body.username) {
      const conflict = await db
        .select({ id: staffUsers.id })
        .from(staffUsers)
        .where(and(eq(staffUsers.username, body.username), ne(staffUsers.id, id)))
        .limit(1);

      if (conflict.length > 0) {
        res.status(409).json({
          error: "USERNAME_TAKEN",
          message: `Username "${body.username}" is already in use.`,
        });
        return;
      }
    }

    const updates: Partial<typeof staffUsers.$inferInsert> = {};
    if (body.name !== undefined) updates.name = body.name;
    if (body.username !== undefined) updates.username = body.username;
    if (targetRole) {
      updates.roleId = targetRole.id;
      updates.role = targetRole.code;
    }
    if (body.isActive !== undefined) updates.isActive = body.isActive;
    if (body.password) {
      updates.pinHash = await bcrypt.hash(body.password, 10);
      updates.passwordEnc = encryptSecret(body.password);
    }

    const [updated] = await db
      .update(staffUsers)
      .set(updates)
      .where(eq(staffUsers.id, id))
      .returning({
        id: staffUsers.id,
        name: staffUsers.name,
        username: staffUsers.username,
        passwordEnc: staffUsers.passwordEnc,
        role: staffUsers.role,
        roleId: staffUsers.roleId,
        isActive: staffUsers.isActive,
        createdAt: staffUsers.createdAt,
      });

    if (!updated) {
      res.status(404).json({ error: "STAFF_NOT_FOUND", message: "Staff account not found." });
      return;
    }

    const { passwordEnc, ...safeUser } = updated;
    res.json({
      staff: {
        ...safeUser,
        password: callerIsAdmin ? decryptSecret(passwordEnc) : null,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function deleteStaffUser(req: Request, res: Response, next: NextFunction) {
  try {
    const id = uuidParamSchema.parse(req.params.id);

    if (id === req.staff!.id) {
      res.status(400).json({
        error: "CANNOT_DELETE_SELF",
        message: "You cannot delete your own active account.",
      });
      return;
    }

    const [existingUser] = await db
      .select({ id: staffUsers.id, role: staffUsers.role })
      .from(staffUsers)
      .where(eq(staffUsers.id, id))
      .limit(1);

    if (!existingUser) {
      res.status(404).json({ error: "STAFF_NOT_FOUND", message: "Staff account not found." });
      return;
    }

    if (req.staff?.role !== "ADMIN" && existingUser.role === "ADMIN") {
      res.status(403).json({
        error: "FORBIDDEN",
        message: "Only ADMIN accounts can delete an ADMIN user.",
      });
      return;
    }

    const paymentRef = await db
      .select({ id: payments.id })
      .from(payments)
      .where(eq(payments.cashierStaffId, id))
      .limit(1);

    if (paymentRef.length > 0) {
      res.status(409).json({
        error: "STAFF_HAS_HISTORY",
        message:
          "This staff member has recorded payment history. Deactivate the account instead of deleting it.",
      });
      return;
    }

    const [deleted] = await db
      .delete(staffUsers)
      .where(eq(staffUsers.id, id))
      .returning({ id: staffUsers.id });

    if (!deleted) {
      res.status(404).json({ error: "STAFF_NOT_FOUND", message: "Staff account not found." });
      return;
    }

    res.json({ ok: true, id: deleted.id });
  } catch (err) {
    next(err);
  }
}
