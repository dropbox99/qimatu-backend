import { inArray } from "drizzle-orm";
import { db } from "../db";
import { orderItemModifiers, orderItems } from "../db/schema";
import { formatMoney } from "../utils/common";
import type { BaseOrderRow } from "../model/order.model";

export async function hydrateOrdersWithItems<T extends BaseOrderRow>(
  orderRows: T[],
  currencyCode: string,
  prepStationFilter?: string
) {
  const orderIds = orderRows.map((o) => o.id);
  const items =
    orderIds.length > 0
      ? await db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds))
      : [];

  const itemIds = items.map((i) => i.id);
  const mods =
    itemIds.length > 0
      ? await db
          .select()
          .from(orderItemModifiers)
          .where(inArray(orderItemModifiers.orderItemId, itemIds))
      : [];

  const modsByItem = new Map<string, typeof mods>();
  for (const m of mods) {
    const list = modsByItem.get(m.orderItemId) ?? [];
    list.push(m);
    modsByItem.set(m.orderItemId, list);
  }

  const itemsByOrder = new Map<string, typeof items>();
  for (const it of items) {
    if (prepStationFilter && it.prepStation !== prepStationFilter) continue;
    const list = itemsByOrder.get(it.orderId) ?? [];
    list.push(it);
    itemsByOrder.set(it.orderId, list);
  }

  return orderRows
    .map((order) => {
      const oItems = itemsByOrder.get(order.id) ?? [];
      return {
        ...order,
        currencyCode,
        subtotalFormatted: formatMoney(order.subtotalAmount, currencyCode),
        serviceChargeFormatted: formatMoney(order.serviceChargeAmount, currencyCode),
        taxFormatted: formatMoney(order.taxAmount, currencyCode),
        discountFormatted: formatMoney(order.discountAmount, currencyCode),
        totalFormatted: formatMoney(order.totalAmount, currencyCode),
        items: oItems.map((it) => ({
          id: it.id,
          name: it.itemNameSnapshot,
          prepStation: it.prepStation,
          quantity: it.quantity,
          unitBasePrice: it.unitBasePrice,
          modifiersTotal: it.modifiersTotal,
          lineTotal: it.lineTotal,
          lineTotalFormatted: formatMoney(it.lineTotal, currencyCode),
          specialInstructions: it.specialInstructions,
          isPrepared: it.isPrepared,
          preparedAt: it.preparedAt,
          modifiers: (modsByItem.get(it.id) ?? []).map((m) => ({
            groupName: m.groupNameSnapshot,
            optionName: m.optionNameSnapshot,
            priceDelta: m.priceDeltaSnapshot,
          })),
        })),
      };
    })
    .filter((order) => !prepStationFilter || order.items.length > 0);
}
