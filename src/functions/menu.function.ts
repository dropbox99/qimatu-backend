import type { NextFunction, Request, Response } from "express";
import { asc, eq } from "drizzle-orm";
import { db } from "../db";
import {
  menuCategories,
  menuItemModifierGroups,
  menuItems,
  modifierGroups,
  orderItems,
} from "../db/schema";
import { getCafeSettingsRow } from "../services/pricing.service";
import { formatMoney, slugify } from "../utils/common";
import { uuidParamSchema } from "../utils/zod/admin.schema";
import {
  createCategorySchema,
  createMenuItemSchema,
  updateCategorySchema,
  updateMenuItemSchema,
} from "../utils/zod/menu.schema";

export async function listAdminMenu(_req: Request, res: Response, next: NextFunction) {
  try {
    const settings = await getCafeSettingsRow();
    const currencyCode = settings.currencyCode.trim();

    const [categories, items, groups, itemGroupLinks] = await Promise.all([
      db
        .select()
        .from(menuCategories)
        .orderBy(asc(menuCategories.sortOrder), asc(menuCategories.name)),
      db
        .select()
        .from(menuItems)
        .orderBy(asc(menuItems.sortOrder), asc(menuItems.name)),
      db.select().from(modifierGroups).orderBy(asc(modifierGroups.name)),
      db
        .select()
        .from(menuItemModifierGroups)
        .orderBy(asc(menuItemModifierGroups.sortOrder)),
    ]);

    const groupIdsByItem = new Map<string, string[]>();
    for (const link of itemGroupLinks) {
      const list = groupIdsByItem.get(link.menuItemId) ?? [];
      list.push(link.modifierGroupId);
      groupIdsByItem.set(link.menuItemId, list);
    }

    res.json({
      currencyCode,
      categories,
      modifierGroups: groups,
      items: items.map((item) => ({
        ...item,
        basePriceFormatted: formatMoney(item.basePrice, currencyCode),
        modifierGroupIds: groupIdsByItem.get(item.id) ?? [],
      })),
    });
  } catch (err) {
    next(err);
  }
}

export async function createCategory(req: Request, res: Response, next: NextFunction) {
  try {
    const body = createCategorySchema.parse(req.body);
    const baseSlug = slugify(body.name) || "category";
    const existing = await db
      .select({ id: menuCategories.id })
      .from(menuCategories)
      .where(eq(menuCategories.slug, baseSlug))
      .limit(1);

    const slug = existing.length > 0 ? `${baseSlug}-${Date.now().toString(36)}` : baseSlug;

    const [created] = await db
      .insert(menuCategories)
      .values({
        name: body.name,
        slug,
        description: body.description ?? null,
        sortOrder: body.sortOrder,
        isActive: body.isActive,
      })
      .returning();

    res.status(201).json({ category: created });
  } catch (err) {
    next(err);
  }
}

export async function updateCategory(req: Request, res: Response, next: NextFunction) {
  try {
    const id = uuidParamSchema.parse(req.params.id);
    const body = updateCategorySchema.parse(req.body);

    const [updated] = await db
      .update(menuCategories)
      .set(body)
      .where(eq(menuCategories.id, id))
      .returning();

    if (!updated) {
      res.status(404).json({ error: "CATEGORY_NOT_FOUND", message: "Category not found." });
      return;
    }

    res.json({ category: updated });
  } catch (err) {
    next(err);
  }
}

export async function deleteCategory(req: Request, res: Response, next: NextFunction) {
  try {
    const id = uuidParamSchema.parse(req.params.id);

    const attached = await db
      .select({ id: menuItems.id })
      .from(menuItems)
      .where(eq(menuItems.categoryId, id))
      .limit(1);

    if (attached.length > 0) {
      res.status(409).json({
        error: "CATEGORY_IN_USE",
        message: "Cannot delete a category that still has menu items.",
      });
      return;
    }

    const [deleted] = await db
      .delete(menuCategories)
      .where(eq(menuCategories.id, id))
      .returning();

    if (!deleted) {
      res.status(404).json({ error: "CATEGORY_NOT_FOUND", message: "Category not found." });
      return;
    }

    res.json({ ok: true, id: deleted.id });
  } catch (err) {
    next(err);
  }
}

export async function createMenuItem(req: Request, res: Response, next: NextFunction) {
  try {
    const body = createMenuItemSchema.parse(req.body);
    const { modifierGroupIds, ...itemFields } = body;

    const created = await db.transaction(async (tx) => {
      const [item] = await tx
        .insert(menuItems)
        .values({
          ...itemFields,
          sku: itemFields.sku || null,
          imageUrl: itemFields.imageUrl || null,
        })
        .returning();

      if (modifierGroupIds.length > 0) {
        await tx.insert(menuItemModifierGroups).values(
          modifierGroupIds.map((groupId, idx) => ({
            menuItemId: item.id,
            modifierGroupId: groupId,
            sortOrder: idx + 1,
          }))
        );
      }

      return item;
    });

    res.status(201).json({ item: { ...created, modifierGroupIds } });
  } catch (err) {
    next(err);
  }
}

export async function updateMenuItem(req: Request, res: Response, next: NextFunction) {
  try {
    const id = uuidParamSchema.parse(req.params.id);
    const body = updateMenuItemSchema.parse(req.body);
    const { modifierGroupIds, ...itemFields } = body;

    const updated = await db.transaction(async (tx) => {
      const [item] = await tx
        .update(menuItems)
        .set({
          ...itemFields,
          updatedAt: new Date(),
        })
        .where(eq(menuItems.id, id))
        .returning();

      if (!item) return null;

      if (modifierGroupIds !== undefined) {
        await tx
          .delete(menuItemModifierGroups)
          .where(eq(menuItemModifierGroups.menuItemId, item.id));

        if (modifierGroupIds.length > 0) {
          await tx.insert(menuItemModifierGroups).values(
            modifierGroupIds.map((groupId, idx) => ({
              menuItemId: item.id,
              modifierGroupId: groupId,
              sortOrder: idx + 1,
            }))
          );
        }
      }

      return item;
    });

    if (!updated) {
      res.status(404).json({ error: "ITEM_NOT_FOUND", message: "Menu item not found." });
      return;
    }

    res.json({ item: updated });
  } catch (err) {
    next(err);
  }
}

export async function deleteMenuItem(req: Request, res: Response, next: NextFunction) {
  try {
    const id = uuidParamSchema.parse(req.params.id);

    const usedInOrder = await db
      .select({ id: orderItems.id })
      .from(orderItems)
      .where(eq(orderItems.menuItemId, id))
      .limit(1);

    if (usedInOrder.length > 0) {
      res.status(409).json({
        error: "ITEM_IN_ORDER_HISTORY",
        message: "This item appears in past orders. Mark it Sold Out instead of deleting.",
      });
      return;
    }

    const [deleted] = await db
      .delete(menuItems)
      .where(eq(menuItems.id, id))
      .returning();

    if (!deleted) {
      res.status(404).json({ error: "ITEM_NOT_FOUND", message: "Menu item not found." });
      return;
    }

    res.json({ ok: true, id: deleted.id });
  } catch (err) {
    next(err);
  }
}
