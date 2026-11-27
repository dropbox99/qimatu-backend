import { z } from "zod";
import { PREP_STATIONS } from "../constants";

export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).nullable().optional(),
  sortOrder: z.number().int().min(0).max(999).default(0),
  isActive: z.boolean().default(true),
});

export const updateCategorySchema = createCategorySchema.partial();

export const createMenuItemSchema = z.object({
  categoryId: z.string().uuid(),
  sku: z.string().trim().max(40).nullable().optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(""),
  basePrice: z.number().int().nonnegative(),
  imageUrl: z.string().trim().url().nullable().optional(),
  prepStation: z.enum(PREP_STATIONS).default("KITCHEN"),
  prepTimeMinutes: z.number().int().min(1).max(180).default(10),
  isAvailable: z.boolean().default(true),
  availableForDineIn: z.boolean().default(true),
  availableForTakeaway: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(999).default(0),
  modifierGroupIds: z.array(z.string().uuid()).default([]),
});

export const updateMenuItemSchema = createMenuItemSchema.partial();
