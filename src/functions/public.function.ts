import type { NextFunction, Request, Response } from "express";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "../db";
import {
  menuCategories,
  menuItemModifierGroups,
  menuItems,
  modifierGroups,
  modifierOptions,
  orderItemModifiers,
  orderItems,
  orders,
  orderStatusLogs,
  staffUsers,
  tables,
  waiterTips,
} from "../db/schema";
import { env } from "../config/env";
import {
  closeQrSessionFromCookie,
  createSessionFromQrToken,
  getActiveQrSessionFromCookie,
  verifySignedValue,
} from "../services/auth.service";
import {
  calculateOrderQuote,
  getCafeSettingsRow,
  QuoteValidationError,
} from "../services/pricing.service";
import { eventHub } from "../services/events.service";
import { markTableOccupied } from "../services/table-lifecycle.service";
import {
  formatMoney,
  generateOrderNumber,
  getParamString,
  setQrCookie,
} from "../utils/common";
import { QR_COOKIE_NAME } from "../utils/constants";
import {
  activateQrSchema,
  confirmOrderReceivedSchema,
  createOrderSchema,
  quoteOrderSchema,
} from "../utils/zod/public.schema";
import { hydrateOrdersWithItems } from "./order.function";

export async function activateQr(req: Request, res: Response, next: NextFunction) {
  try {
    const body = activateQrSchema.parse(req.body);
    const created = await createSessionFromQrToken(body.token, body.waiterStaffId);
    if (!created) {
      res.status(404).json({
        error: "INVALID_QR",
        message: "This QR code is invalid or has been revoked.",
      });
      return;
    }

    setQrCookie(res, created.signedCookie, created.maxAgeMs);
    res.json({ session: created.session });
  } catch (err) {
    next(err);
  }
}

export async function scanQrRedirect(req: Request, res: Response, next: NextFunction) {
  try {
    const token = getParamString(req.params.token);
    const waiterParam = typeof req.query.w === "string" ? req.query.w : undefined;
    const created = await createSessionFromQrToken(token, waiterParam);
    if (!created) {
      res.redirect(`${env.FRONTEND_ORIGIN}/scan-required?reason=invalid`);
      return;
    }

    setQrCookie(res, created.signedCookie, created.maxAgeMs);
    res.redirect(`${env.FRONTEND_ORIGIN}/menu`);
  } catch (err) {
    next(err);
  }
}

export async function getSession(req: Request, res: Response, next: NextFunction) {
  try {
    const rawCookie = req.cookies?.[QR_COOKIE_NAME] as string | undefined;
    const session = await getActiveQrSessionFromCookie(rawCookie);
    const settings = await getCafeSettingsRow();

    let activeOrderNumber: string | null = null;
    if (session) {
      const [latestOrder] = await db
        .select({ orderNumber: orders.orderNumber })
        .from(orders)
        .where(
          and(
            eq(orders.sessionId, session.sessionId),
            ne(orders.status, "CANCELLED")
          )
        )
        .orderBy(desc(orders.createdAt))
        .limit(1);
      activeOrderNumber = latestOrder?.orderNumber ?? null;
    }

    res.json({
      session: session ? { ...session, activeOrderNumber } : null,
      cafe: {
        name: settings.cafeName,
        currencyCode: settings.currencyCode.trim(),
        taxRateBps: settings.taxRateBps,
        serviceChargeBps: settings.serviceChargeBps,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function clearSession(req: Request, res: Response, next: NextFunction) {
  try {
    const rawCookie = req.cookies?.[QR_COOKIE_NAME] as string | undefined;
    await closeQrSessionFromCookie(rawCookie);
    res.clearCookie(QR_COOKIE_NAME, { path: "/" });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
}

export async function getMenu(req: Request, res: Response, next: NextFunction) {
  try {
    const session = req.qrSession!;
    const settings = await getCafeSettingsRow();
    const currencyCode = settings.currencyCode.trim();

    const categories = await db
      .select()
      .from(menuCategories)
      .where(eq(menuCategories.isActive, true))
      .orderBy(asc(menuCategories.sortOrder), asc(menuCategories.name));

    const allItems = await db
      .select()
      .from(menuItems)
      .orderBy(asc(menuItems.sortOrder), asc(menuItems.name));

    const visibleItems = allItems.filter((item) => {
      if (session.orderType === "DINE_IN") return item.availableForDineIn;
      if (session.orderType === "TAKEAWAY") return item.availableForTakeaway;
      return true;
    });

    const itemIds = visibleItems.map((i) => i.id);
    const itemGroupLinks =
      itemIds.length > 0
        ? await db
            .select({
              menuItemId: menuItemModifierGroups.menuItemId,
              sortOrder: menuItemModifierGroups.sortOrder,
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
            .where(inArray(menuItemModifierGroups.menuItemId, itemIds))
            .orderBy(asc(menuItemModifierGroups.sortOrder))
        : [];

    const activeGroupIds = [
      ...new Set(itemGroupLinks.filter((g) => g.isActive).map((g) => g.groupId)),
    ];
    const options =
      activeGroupIds.length > 0
        ? await db
            .select()
            .from(modifierOptions)
            .where(inArray(modifierOptions.groupId, activeGroupIds))
            .orderBy(asc(modifierOptions.sortOrder), asc(modifierOptions.name))
        : [];

    const optionsByGroup = new Map<string, typeof options>();
    for (const opt of options) {
      const list = optionsByGroup.get(opt.groupId) ?? [];
      list.push(opt);
      optionsByGroup.set(opt.groupId, list);
    }

    const groupsByItem = new Map<string, typeof itemGroupLinks>();
    for (const link of itemGroupLinks) {
      if (!link.isActive) continue;
      const list = groupsByItem.get(link.menuItemId) ?? [];
      list.push(link);
      groupsByItem.set(link.menuItemId, list);
    }

    const structuredCategories = categories
      .map((cat) => ({
        id: cat.id,
        name: cat.name,
        slug: cat.slug,
        description: cat.description,
        items: visibleItems
          .filter((item) => item.categoryId === cat.id)
          .map((item) => ({
            id: item.id,
            sku: item.sku,
            name: item.name,
            description: item.description,
            basePrice: item.basePrice,
            basePriceFormatted: formatMoney(item.basePrice, currencyCode),
            imageUrl: item.imageUrl,
            prepStation: item.prepStation,
            prepTimeMinutes: item.prepTimeMinutes,
            isAvailable: item.isAvailable,
            modifierGroups: (groupsByItem.get(item.id) ?? []).map((g) => ({
              id: g.groupId,
              name: g.groupName,
              selectionType: g.selectionType,
              isRequired: g.isRequired,
              minSelections: g.minSelections,
              maxSelections: g.maxSelections,
              options: (optionsByGroup.get(g.groupId) ?? []).map((o) => ({
                id: o.id,
                name: o.name,
                priceDelta: o.priceDelta,
                priceDeltaFormatted:
                  o.priceDelta > 0 ? `+${formatMoney(o.priceDelta, currencyCode)}` : "Free",
                isDefault: o.isDefault,
                isAvailable: o.isAvailable,
              })),
            })),
          })),
      }))
      .filter((cat) => cat.items.length > 0);

    res.json({
      session,
      currencyCode,
      categories: structuredCategories,
    });
  } catch (err) {
    next(err);
  }
}

export async function quoteOrder(req: Request, res: Response, next: NextFunction) {
  try {
    const parsed = quoteOrderSchema.parse(req.body);
    const quote = await calculateOrderQuote(parsed.items, req.qrSession!.orderType);
    res.json({ quote });
  } catch (err) {
    if (err instanceof QuoteValidationError) {
      res.status(err.statusCode).json({ error: err.code, message: err.message });
      return;
    }
    next(err);
  }
}

export async function createOrder(req: Request, res: Response, next: NextFunction) {
  try {
    const session = req.qrSession!;
    const parsed = createOrderSchema.parse(req.body);
    const quote = await calculateOrderQuote(parsed.items, session.orderType);
    const orderNumber = generateOrderNumber();

    const createdOrder = await db.transaction(async (tx) => {
      const [order] = await tx
        .insert(orders)
        .values({
          orderNumber,
          qrCodeId: session.qrCodeId,
          sessionId: session.sessionId,
          orderType: session.orderType,
          tableId: session.tableId,
          servedByStaffId: session.waiterStaffId ?? null,
          preferredPaymentMethod: parsed.preferredPaymentMethod ?? null,
          status: "PENDING",
          paymentStatus: "UNPAID",
          customerName: parsed.customerName ?? session.customerName ?? null,
          customerNote: parsed.customerNote ?? null,
          subtotalAmount: quote.subtotalAmount,
          serviceChargeAmount: quote.serviceChargeAmount,
          taxAmount: quote.taxAmount,
          discountAmount: 0,
          totalAmount: quote.totalAmount,
        })
        .returning();

      for (const item of quote.items) {
        const [insertedItem] = await tx
          .insert(orderItems)
          .values({
            orderId: order.id,
            menuItemId: item.menuItemId,
            itemNameSnapshot: item.itemName,
            prepStation: item.prepStation,
            quantity: item.quantity,
            unitBasePrice: item.unitBasePrice,
            modifiersTotal: item.modifiersTotal,
            lineTotal: item.lineTotal,
            specialInstructions: item.specialInstructions,
          })
          .returning();

        if (item.modifiers.length > 0) {
          await tx.insert(orderItemModifiers).values(
            item.modifiers.map((m) => ({
              orderItemId: insertedItem.id,
              modifierOptionId: m.modifierOptionId,
              groupNameSnapshot: m.groupName,
              optionNameSnapshot: m.optionName,
              priceDeltaSnapshot: m.priceDelta,
            }))
          );
        }
      }

      await tx.insert(orderStatusLogs).values({
        orderId: order.id,
        fromStatus: null,
        toStatus: "PENDING",
        changedByStaffId: null,
        note: "Order placed via QR",
      });

      return order;
    });

    if (session.orderType === "DINE_IN" && session.tableId) {
      await markTableOccupied(session.tableId);
    }

    eventHub.broadcast(
      "order.created",
      {
        orderId: createdOrder.id,
        orderNumber: createdOrder.orderNumber,
        orderType: createdOrder.orderType,
        tableNumber: session.tableNumber,
        status: createdOrder.status,
        totalAmount: createdOrder.totalAmount,
        totalFormatted: quote.totalFormatted,
        createdAt: createdOrder.createdAt.toISOString(),
      },
      createdOrder.orderNumber
    );

    res.status(201).json({
      order: {
        id: createdOrder.id,
        orderNumber: createdOrder.orderNumber,
        orderType: createdOrder.orderType,
        tableNumber: session.tableNumber,
        status: createdOrder.status,
        paymentStatus: createdOrder.paymentStatus,
        quote,
        createdAt: createdOrder.createdAt.toISOString(),
      },
    });
  } catch (err) {
    if (err instanceof QuoteValidationError) {
      res.status(err.statusCode).json({ error: err.code, message: err.message });
      return;
    }
    next(err);
  }
}

export async function getOrderByNumber(req: Request, res: Response, next: NextFunction) {
  try {
    const rawCookie = req.cookies?.[QR_COOKIE_NAME] as string | undefined;
    const sessionId = verifySignedValue(rawCookie);
    if (!sessionId) {
      res.status(401).json({
        error: "QR_SESSION_REQUIRED",
        message: "Please open your order from the device that placed it.",
      });
      return;
    }

    const settings = await getCafeSettingsRow();
    const currencyCode = settings.currencyCode.trim();
    const orderNumber = getParamString(req.params.orderNumber);

    const rows = await db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        orderType: orders.orderType,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        customerName: orders.customerName,
        customerNote: orders.customerNote,
        subtotalAmount: orders.subtotalAmount,
        serviceChargeAmount: orders.serviceChargeAmount,
        taxAmount: orders.taxAmount,
        discountAmount: orders.discountAmount,
        totalAmount: orders.totalAmount,
        billPrintedAt: orders.billPrintedAt,
        readyAt: orders.readyAt,
        servedAt: orders.servedAt,
        completedAt: orders.completedAt,
        preferredPaymentMethod: orders.preferredPaymentMethod,
        createdAt: orders.createdAt,
        tableNumber: tables.tableNumber,
        servedByName: staffUsers.name,
      })
      .from(orders)
      .leftJoin(tables, eq(tables.id, orders.tableId))
      .leftJoin(staffUsers, eq(staffUsers.id, orders.servedByStaffId))
      .where(and(eq(orders.orderNumber, orderNumber), eq(orders.sessionId, sessionId)))
      .limit(1);

    if (rows.length === 0) {
      res.status(404).json({ error: "ORDER_NOT_FOUND", message: "Order not found." });
      return;
    }

    const [existingTip] = await db
      .select({
        id: waiterTips.id,
        amount: waiterTips.amount,
        rating: waiterTips.rating,
        note: waiterTips.note,
        createdAt: waiterTips.createdAt,
      })
      .from(waiterTips)
      .where(eq(waiterTips.orderId, rows[0].id))
      .limit(1);

    const [hydrated] = await hydrateOrdersWithItems(rows, currencyCode);
    res.json({
      order: {
        ...hydrated,
        servedAt: rows[0].servedAt?.toISOString() ?? null,
        preferredPaymentMethod: rows[0].preferredPaymentMethod ?? null,
        servedByName: rows[0].servedByName ?? null,
        tip: existingTip
          ? {
              id: existingTip.id,
              amount: existingTip.amount,
              amountFormatted: formatMoney(existingTip.amount, currencyCode),
              rating: existingTip.rating ?? null,
              note: existingTip.note,
              createdAt: existingTip.createdAt.toISOString(),
            }
          : null,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function confirmOrderReceived(req: Request, res: Response, next: NextFunction) {
  try {
    const rawCookie = req.cookies?.[QR_COOKIE_NAME] as string | undefined;
    const sessionId = verifySignedValue(rawCookie);
    if (!sessionId) {
      res.status(401).json({
        error: "QR_SESSION_REQUIRED",
        message: "Please confirm your order from the device that placed it.",
      });
      return;
    }

    const body = confirmOrderReceivedSchema.parse(req.body ?? {});
    const orderNumber = getParamString(req.params.orderNumber);

    const [order] = await db
      .select()
      .from(orders)
      .where(and(eq(orders.orderNumber, orderNumber), eq(orders.sessionId, sessionId)))
      .limit(1);

    if (!order) {
      res.status(404).json({ error: "ORDER_NOT_FOUND", message: "Order not found." });
      return;
    }

    if (order.status === "COMPLETED") {
      res.json({ ok: true, alreadyCompleted: true });
      return;
    }

    if (order.status !== "SERVED") {
      res.status(400).json({
        error: "ORDER_NOT_SERVED",
        message: "You can confirm receipt once your waiter has served the order to your table.",
      });
      return;
    }

    const now = new Date();
    const tipAmount = body.tipAmount ?? 0;
    const hasRatingOrTip = Boolean(body.rating) || tipAmount > 0;

    await db.transaction(async (tx) => {
      await tx
        .update(orders)
        .set({
          status: "COMPLETED",
          completedAt: now,
          updatedAt: now,
        })
        .where(eq(orders.id, order.id));

      await tx.insert(orderStatusLogs).values({
        orderId: order.id,
        fromStatus: "SERVED",
        toStatus: "COMPLETED",
        changedByStaffId: null,
        note: "Guest confirmed order received",
      });

      if (hasRatingOrTip && order.servedByStaffId) {
        const [existingTip] = await tx
          .select({ id: waiterTips.id })
          .from(waiterTips)
          .where(eq(waiterTips.orderId, order.id))
          .limit(1);

        if (!existingTip) {
          await tx.insert(waiterTips).values({
            orderId: order.id,
            waiterStaffId: order.servedByStaffId,
            amount: tipAmount,
            rating: body.rating ?? null,
            note: body.note || null,
          });
        }
      }
    });

    eventHub.broadcast(
      "order.status_changed",
      {
        orderId: order.id,
        orderNumber: order.orderNumber,
        fromStatus: "SERVED",
        toStatus: "COMPLETED",
        paymentStatus: order.paymentStatus,
      },
      order.orderNumber
    );

    res.json({ ok: true, status: "COMPLETED" });
  } catch (err) {
    next(err);
  }
}

export async function streamOrderEvents(req: Request, res: Response, next: NextFunction) {
  try {
    const rawCookie = req.cookies?.[QR_COOKIE_NAME] as string | undefined;
    const sessionId = verifySignedValue(rawCookie);
    if (!sessionId) {
      res.status(401).json({
        error: "QR_SESSION_REQUIRED",
        message: "Please open your order from the device that placed it.",
      });
      return;
    }

    const orderNumber = getParamString(req.params.orderNumber);

    const [owned] = await db
      .select({ id: orders.id })
      .from(orders)
      .where(and(eq(orders.orderNumber, orderNumber), eq(orders.sessionId, sessionId)))
      .limit(1);

    if (!owned) {
      res.status(404).json({ error: "ORDER_NOT_FOUND", message: "Order not found." });
      return;
    }

    const unsubscribe = eventHub.subscribe(res, "order", orderNumber);
    req.on("close", unsubscribe);
  } catch (err) {
    next(err);
  }
}
