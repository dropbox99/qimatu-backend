import { z } from "zod";
import { PREP_STATIONS } from "../constants";

export const createCategorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).nullable().optional(),
  sortOrder: z.number().int().min(0).max(999).default(0),
  isActive: z.boolean().default(true),
});

export const updateCategorySchema = createCategorySchema.partial();

const imageUrlSchema = z
  .string()
  .trim()
  .max(700_000, "Image is too large. Please upload a smaller image or use an image URL.")
  .refine(
    (val) =>
      val === "" ||
      /^https?:\/\/.+/.test(val) ||
      /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(val),
    "Image must be a valid http(s) URL or uploaded image."
  )
  .transform((val) => (val === "" ? null : val))
  .nullable()
  .optional();

export const createMenuItemSchema = z.object({
  categoryId: z.string().uuid(),
  sku: z.string().trim().max(40).nullable().optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(""),
  basePrice: z.number().int().nonnegative(),
  imageUrl: imageUrlSchema,
  prepStation: z.enum(PREP_STATIONS).default("KITCHEN"),
  prepTimeMinutes: z.number().int().min(1).max(180).default(10),
  isAvailable: z.boolean().default(true),
  availableForDineIn: z.boolean().default(true),
  availableForTakeaway: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(999).default(0),
  modifierGroupIds: z.array(z.string().uuid()).default([]),
});

export const updateMenuItemSchema = createMenuItemSchema.partial();
