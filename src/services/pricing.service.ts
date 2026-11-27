import { eq, inArray } from "drizzle-orm";
import { db } from "../db";
import {
  cafeSettings,
  menuItemModifierGroups,
  menuItems,
  modifierGroups,
  modifierOptions,
} from "../db/schema";
import { calculateBps, formatBpsPercent, formatMoney } from "../utils/common";
import type { OrderType, PrepStation } from "../utils/constants";

export interface CartItemInput {
  menuItemId: string;
  quantity: number;
  selectedModifierOptionIds: string[];
  specialInstructions?: string;
}

export interface PricedModifier {
  modifierOptionId: string;
  groupId: string;
  groupName: string;
  optionName: string;
  priceDelta: number;
  priceDeltaFormatted: string;
}

export interface PricedOrderItem {
  menuItemId: string;
  itemName: string;
  prepStation: PrepStation;
  quantity: number;
  unitBasePrice: number;
  modifiersTotal: number;
  unitPriceWithModifiers: number;
  lineTotal: number;
  lineTotalFormatted: string;
  specialInstructions: string | null;
  modifiers: PricedModifier[];
}

export interface OrderQuoteResult {
  currencyCode: string;
  items: PricedOrderItem[];
  subtotalAmount: number;
  subtotalFormatted: string;
  serviceChargeBps: number;
  serviceChargeLabel: string;
  serviceChargeAmount: number;
  serviceChargeFormatted: string;
  taxRateBps: number;
  taxLabel: string;
  taxAmount: number;
  taxFormatted: string;
  totalAmount: number;
  totalFormatted: string;
}

export class QuoteValidationError extends Error {
  public readonly statusCode = 400;
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export async function getCafeSettingsRow() {
  const [settings] = await db.select().from(cafeSettings).where(eq(cafeSettings.id, 1)).limit(1);
  if (!settings) {
    return {
      id: 1,
      cafeName: "Qimatu Coffee & Eatery",
      address: null,
      phone: null,
      currencyCode: "IDR",
      taxRateBps: 1000,
      serviceChargeBps: 500,
      receiptFooterText: "Mohon bawa struk ini ke kasir untuk pembayaran.",
      updatedAt: new Date(),
    };
  }
  return settings;
}

export async function calculateOrderQuote(
  cartItems: CartItemInput[],
  orderType: OrderType
): Promise<OrderQuoteResult> {
  if (!cartItems || cartItems.length === 0) {
    throw new QuoteValidationError("EMPTY_CART", "Cart must contain at least one item.");
  }

  const settings = await getCafeSettingsRow();
  const currencyCode = settings.currencyCode.trim();

  const itemIds = [...new Set(cartItems.map((i) => i.menuItemId))];
  const dbItems = await db.select().from(menuItems).where(inArray(menuItems.id, itemIds));
  const itemMap = new Map(dbItems.map((i) => [i.id, i]));

  // Load attached modifier groups for all items in the cart
  const itemGroupLinks = await db
    .select({
      menuItemId: menuItemModifierGroups.menuItemId,
      groupId: modifierGroups.id,
      groupName: modifierGroups.name,
      selectionType: modifierGroups.selectionType,
      isRequired: modifierGroups.isRequired,
      minSelections: modifierGroups.minSelections,
      maxSelections: modifierGroups.maxSelections,
      isActive: modifierGroups.isActive,
    })
    .from(menuItemModifierGroups)
    .innerJoin(modifierGroups, eq(modifierGroups.id, menuItemModifierGroups.modifierGroupId))
    .where(inArray(menuItemModifierGroups.menuItemId, itemIds));

  const groupIds = [...new Set(itemGroupLinks.map((g) => g.groupId))];
  const dbOptions =
    groupIds.length > 0
      ? await db.select().from(modifierOptions).where(inArray(modifierOptions.groupId, groupIds))
      : [];
  const optionMap = new Map(dbOptions.map((o) => [o.id, o]));

  const groupsByItem = new Map<string, typeof itemGroupLinks>();
  for (const link of itemGroupLinks) {
    if (!link.isActive) continue;
    const list = groupsByItem.get(link.menuItemId) ?? [];
    list.push(link);
    groupsByItem.set(link.menuItemId, list);
  }

  const pricedItems: PricedOrderItem[] = [];
  let subtotalAmount = 0;

  for (const input of cartItems) {
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new QuoteValidationError("INVALID_QUANTITY", "Item quantity must be a positive integer.");
    }

    const menuItem = itemMap.get(input.menuItemId);
    if (!menuItem) {
      throw new QuoteValidationError("ITEM_NOT_FOUND", `Menu item ${input.menuItemId} not found.`);
    }
    if (!menuItem.isAvailable) {
      throw new QuoteValidationError("ITEM_UNAVAILABLE", `"${menuItem.name}" is currently sold out.`);
    }
    if (orderType === "DINE_IN" && !menuItem.availableForDineIn) {
      throw new QuoteValidationError(
        "CHANNEL_NOT_ALLOWED",
        `"${menuItem.name}" is not available for Dine-In.`
      );
    }
    if (orderType === "TAKEAWAY" && !menuItem.availableForTakeaway) {
      throw new QuoteValidationError(
        "CHANNEL_NOT_ALLOWED",
        `"${menuItem.name}" is not available for Take-Away.`
      );
    }

    const attachedGroups = groupsByItem.get(menuItem.id) ?? [];
    const allowedGroupIds = new Set(attachedGroups.map((g) => g.groupId));
    const uniqueOptionIds = [...new Set(input.selectedModifierOptionIds ?? [])];

    // Group selected options by modifier group
    const selectedByGroup = new Map<string, PricedModifier[]>();
    const pricedModifiers: PricedModifier[] = [];

    for (const optionId of uniqueOptionIds) {
      const opt = optionMap.get(optionId);
      if (!opt || !allowedGroupIds.has(opt.groupId)) {
        throw new QuoteValidationError(
          "INVALID_MODIFIER",
          `Invalid modifier option selected for "${menuItem.name}".`
        );
      }
      if (!opt.isAvailable) {
        throw new QuoteValidationError(
          "MODIFIER_UNAVAILABLE",
          `Modifier "${opt.name}" is currently unavailable.`
        );
      }

      const group = attachedGroups.find((g) => g.groupId === opt.groupId)!;
      const pricedMod: PricedModifier = {
        modifierOptionId: opt.id,
        groupId: group.groupId,
        groupName: group.groupName,
        optionName: opt.name,
        priceDelta: opt.priceDelta,
        priceDeltaFormatted: opt.priceDelta > 0 ? `+${formatMoney(opt.priceDelta, currencyCode)}` : "Free",
      };
      pricedModifiers.push(pricedMod);
      const list = selectedByGroup.get(group.groupId) ?? [];
      list.push(pricedMod);
      selectedByGroup.set(group.groupId, list);
    }

    // Validate required, min, and max selections for every attached group
    for (const group of attachedGroups) {
      const chosen = selectedByGroup.get(group.groupId) ?? [];
      const effectiveMin = group.isRequired ? Math.max(1, group.minSelections) : group.minSelections;
      const effectiveMax = group.selectionType === "SINGLE" ? 1 : group.maxSelections;

      if (chosen.length < effectiveMin) {
        throw new QuoteValidationError(
          "MODIFIER_REQUIRED",
          `"${menuItem.name}" requires at least ${effectiveMin} selection(s) for "${group.groupName}".`
        );
      }
      if (chosen.length > effectiveMax) {
        throw new QuoteValidationError(
          "MODIFIER_MAX_EXCEEDED",
          `"${menuItem.name}" allows at most ${effectiveMax} selection(s) for "${group.groupName}".`
        );
      }
    }

    const modifiersTotal = pricedModifiers.reduce((sum, m) => sum + m.priceDelta, 0);
    const unitPriceWithModifiers = menuItem.basePrice + modifiersTotal;
    const lineTotal = unitPriceWithModifiers * input.quantity;
    subtotalAmount += lineTotal;

    pricedItems.push({
      menuItemId: menuItem.id,
      itemName: menuItem.name,
      prepStation: menuItem.prepStation,
      quantity: input.quantity,
      unitBasePrice: menuItem.basePrice,
      modifiersTotal,
      unitPriceWithModifiers,
      lineTotal,
      lineTotalFormatted: formatMoney(lineTotal, currencyCode),
      specialInstructions: input.specialInstructions?.trim() || null,
      modifiers: pricedModifiers,
    });
  }

  // Standard Indonesian cafe calculation: Service Charge on subtotal, PB1 Tax on (subtotal + service charge)
  const serviceChargeAmount = calculateBps(subtotalAmount, settings.serviceChargeBps);
  const taxAmount = calculateBps(subtotalAmount + serviceChargeAmount, settings.taxRateBps);
  const totalAmount = subtotalAmount + serviceChargeAmount + taxAmount;

  return {
    currencyCode,
    items: pricedItems,
    subtotalAmount,
    subtotalFormatted: formatMoney(subtotalAmount, currencyCode),
    serviceChargeBps: settings.serviceChargeBps,
    serviceChargeLabel: `Service (${formatBpsPercent(settings.serviceChargeBps)})`,
    serviceChargeAmount,
    serviceChargeFormatted: formatMoney(serviceChargeAmount, currencyCode),
    taxRateBps: settings.taxRateBps,
    taxLabel: `Tax PB1 (${formatBpsPercent(settings.taxRateBps)})`,
    taxAmount,
    taxFormatted: formatMoney(taxAmount, currencyCode),
    totalAmount,
    totalFormatted: formatMoney(totalAmount, currencyCode),
  };
}
