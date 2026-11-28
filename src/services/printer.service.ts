import net from "net";
import { eq } from "drizzle-orm";
import { db } from "../db";
import {
  orderItemModifiers,
  orderItems,
  orders,
  payments,
  printJobs,
  staffUsers,
  tables,
  waiterTips,
  type ReceiptPayload,
} from "../db/schema";
import { env } from "../config/env";
import { formatBpsPercent, formatMoney } from "../utils/common";
import { getCafeSettingsRow } from "./pricing.service";
import { generateQrSvg } from "./qr.service";
import { eventHub } from "./events.service";

// Standard ESC/POS control byte sequences
const ESC = 0x1b;
const GS = 0x1d;
const CMD_INIT = Buffer.from([ESC, 0x40]); // Initialize printer
const CMD_ALIGN_LEFT = Buffer.from([ESC, 0x61, 0x00]);
const CMD_ALIGN_CENTER = Buffer.from([ESC, 0x61, 0x01]);
const CMD_BOLD_ON = Buffer.from([ESC, 0x45, 0x01]);
const CMD_BOLD_OFF = Buffer.from([ESC, 0x45, 0x00]);
const CMD_DOUBLE_HEIGHT_ON = Buffer.from([ESC, 0x21, 0x10]);
const CMD_NORMAL_SIZE = Buffer.from([ESC, 0x21, 0x00]);
const CMD_FEED_AND_CUT = Buffer.from([ESC, 0x64, 0x04, GS, 0x56, 0x41, 0x03]); // Feed 4 lines + partial cut

function padTwoColumns(left: string, right: string, width: number): string {
  const maxLeft = Math.max(1, width - right.length - 1);
  const clippedLeft = left.length > maxLeft ? left.slice(0, maxLeft) : left;
  const spaces = Math.max(1, width - clippedLeft.length - right.length);
  return `${clippedLeft}${" ".repeat(spaces)}${right}`;
}

export function buildEscPosBuffer(payload: ReceiptPayload, paperWidth = env.PRINTER_PAPER_WIDTH): Buffer {
  const chunks: Buffer[] = [];
  const divider = "-".repeat(paperWidth);
  const line = (text: string) => chunks.push(Buffer.from(`${text}\n`, "utf8"));

  chunks.push(CMD_INIT);

  // Header
  chunks.push(CMD_ALIGN_CENTER, CMD_BOLD_ON, CMD_DOUBLE_HEIGHT_ON);
  line(payload.cafeName);
  chunks.push(CMD_NORMAL_SIZE, CMD_BOLD_OFF);
  if (payload.address) line(payload.address);
  if (payload.phone) line(payload.phone);
  line(divider);

  // Document title
  chunks.push(CMD_BOLD_ON);
  const titleMap: Record<ReceiptPayload["jobType"], string> = {
    CUSTOMER_BILL: "*** STRUK TAGIHAN / BILL ***",
    PAYMENT_RECEIPT: "*** STRUK PEMBAYARAN / PAID ***",
    KITCHEN_TICKET: "*** KITCHEN TICKET ***",
    BARISTA_TICKET: "*** BARISTA TICKET ***",
  };
  line(titleMap[payload.jobType]);
  chunks.push(CMD_BOLD_OFF, CMD_ALIGN_LEFT);

  // Order metadata
  line(padTwoColumns("Order:", payload.orderNumber, paperWidth));
  line(
    padTwoColumns(
      "Type:",
      payload.orderType === "DINE_IN" && payload.tableNumber
        ? `DINE-IN (${payload.tableNumber})`
        : "TAKE-AWAY",
      paperWidth
    )
  );
  if (payload.customerName) line(padTwoColumns("Guest:", payload.customerName, paperWidth));
  line(
    padTwoColumns(
      "Time:",
      new Date(payload.createdAt).toLocaleString("id-ID", {
        hour12: false,
        dateStyle: "short",
        timeStyle: "short",
      }),
      paperWidth
    )
  );
  line(divider);

  // Items
  const showPrices = payload.jobType === "CUSTOMER_BILL" || payload.jobType === "PAYMENT_RECEIPT";
  for (const item of payload.items) {
    const label = `${item.quantity}x ${item.name}`;
    if (showPrices) {
      line(padTwoColumns(label, formatMoney(item.lineTotal, payload.currencyCode), paperWidth));
    } else {
      chunks.push(CMD_BOLD_ON);
      line(label);
      chunks.push(CMD_BOLD_OFF);
    }

    for (const mod of item.modifiers) {
      const modText = `  + ${mod.optionName}`;
      if (showPrices && mod.priceDelta > 0) {
        line(
          padTwoColumns(
            modText,
            `+${formatMoney(mod.priceDelta * item.quantity, payload.currencyCode)}`,
            paperWidth
          )
        );
      } else {
        line(modText);
      }
    }

    if (item.specialInstructions) {
      line(`  Note: ${item.specialInstructions}`);
    }
  }

  if (showPrices) {
    line(divider);
    line(
      padTwoColumns("Subtotal", formatMoney(payload.subtotalAmount, payload.currencyCode), paperWidth)
    );
    if (payload.serviceChargeAmount > 0) {
      line(
        padTwoColumns(
          payload.serviceChargeLabel,
          formatMoney(payload.serviceChargeAmount, payload.currencyCode),
          paperWidth
        )
      );
    }
    if (payload.taxAmount > 0) {
      line(
        padTwoColumns(
          payload.taxLabel,
          formatMoney(payload.taxAmount, payload.currencyCode),
          paperWidth
        )
      );
    }
    if (payload.discountAmount > 0) {
      line(
        padTwoColumns(
          "Discount",
          `-${formatMoney(payload.discountAmount, payload.currencyCode)}`,
          paperWidth
        )
      );
    }
    if ((payload.tipAmount ?? 0) > 0) {
      const tipLabel = payload.tipWaiterName
        ? `Tip (${payload.tipWaiterName})`
        : "Waiter Tip";
      line(
        padTwoColumns(
          tipLabel,
          formatMoney(payload.tipAmount!, payload.currencyCode),
          paperWidth
        )
      );
    }
    line(divider);
    chunks.push(CMD_BOLD_ON, CMD_DOUBLE_HEIGHT_ON);
    line(
      padTwoColumns("TOTAL", formatMoney(payload.totalAmount, payload.currencyCode), paperWidth)
    );
    chunks.push(CMD_NORMAL_SIZE, CMD_BOLD_OFF);

    if (payload.payment) {
      line(divider);
      line(padTwoColumns("Receipt:", payload.payment.receiptNumber, paperWidth));
      line(padTwoColumns("Method:", payload.payment.method, paperWidth));
      line(
        padTwoColumns(
          "Paid:",
          formatMoney(payload.payment.amountTendered, payload.currencyCode),
          paperWidth
        )
      );
      if (payload.payment.changeAmount > 0) {
        line(
          padTwoColumns(
            "Change:",
            formatMoney(payload.payment.changeAmount, payload.currencyCode),
            paperWidth
          )
        );
      }
    }
  }

  // Footer
  line(divider);
  chunks.push(CMD_ALIGN_CENTER);
  if (payload.jobType === "CUSTOMER_BILL" && payload.footerText) {
    for (const footerLine of payload.footerText.split("\n")) {
      line(footerLine);
    }
  } else if (payload.jobType === "PAYMENT_RECEIPT") {
    line("LUNAS / PAID - TERIMA KASIH!");
  }
  chunks.push(CMD_ALIGN_LEFT, CMD_FEED_AND_CUT);

  return Buffer.concat(chunks);
}

export async function sendBufferToEscPosPrinter(buffer: Buffer): Promise<void> {
  if (!env.PRINTER_ENABLED) {
    // Dry-run mode for local dev without a physical thermal printer on LAN
    console.log(
      `[ESC/POS DRY-RUN] Would send ${buffer.length} bytes to tcp://${env.PRINTER_HOST}:${env.PRINTER_PORT}`
    );
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const socket = new net.Socket();
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };

    socket.setTimeout(env.PRINTER_TIMEOUT_MS);
    socket.once("timeout", () => finish(new Error("Thermal printer TCP connection timed out")));
    socket.once("error", (err) => finish(err));

    socket.connect(env.PRINTER_PORT, env.PRINTER_HOST, () => {
      socket.write(buffer, (writeErr) => {
        if (writeErr) {
          finish(writeErr);
        } else {
          socket.end(() => finish());
        }
      });
    });
  });
}

export async function buildReceiptPayloadForOrder(
  orderId: string,
  jobType: ReceiptPayload["jobType"]
): Promise<ReceiptPayload> {
  const settings = await getCafeSettingsRow();

  const [order] = await db
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      orderType: orders.orderType,
      tableNumber: tables.tableNumber,
      customerName: orders.customerName,
      subtotalAmount: orders.subtotalAmount,
      serviceChargeAmount: orders.serviceChargeAmount,
      taxAmount: orders.taxAmount,
      discountAmount: orders.discountAmount,
      totalAmount: orders.totalAmount,
      createdAt: orders.createdAt,
    })
    .from(orders)
    .leftJoin(tables, eq(tables.id, orders.tableId))
    .where(eq(orders.id, orderId))
    .limit(1);

  if (!order) {
    throw new Error(`Order ${orderId} not found for receipt generation`);
  }

  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  const allMods =
    items.length > 0
      ? await db
          .select()
          .from(orderItemModifiers)
      : [];

  const modsByItem = new Map<string, typeof allMods>();
  for (const mod of allMods) {
    const list = modsByItem.get(mod.orderItemId) ?? [];
    list.push(mod);
    modsByItem.set(mod.orderItemId, list);
  }

  const filteredItems = items.filter((it) => {
    if (jobType === "BARISTA_TICKET") return it.prepStation === "BARISTA";
    if (jobType === "KITCHEN_TICKET") return it.prepStation === "KITCHEN" || it.prepStation === "PASTRY";
    return true;
  });

  let paymentInfo: ReceiptPayload["payment"] | undefined;
  if (jobType === "PAYMENT_RECEIPT") {
    const [payment] = await db
      .select()
      .from(payments)
      .where(eq(payments.orderId, orderId))
      .limit(1);
    if (payment) {
      paymentInfo = {
        receiptNumber: payment.receiptNumber,
        method: payment.method,
        amountTendered: payment.amountTendered,
        changeAmount: payment.changeAmount,
        paidAt: payment.paidAt.toISOString(),
      };
    }
  }

  const [tipRow] = await db
    .select({
      amount: waiterTips.amount,
      waiterName: staffUsers.name,
    })
    .from(waiterTips)
    .leftJoin(staffUsers, eq(staffUsers.id, waiterTips.waiterStaffId))
    .where(eq(waiterTips.orderId, orderId))
    .limit(1);

  const tipAmount = tipRow?.amount ?? 0;
  const tipWaiterName = tipRow?.waiterName ?? null;
  const payQrUrl = null;
  const payQrSvg = null;

  return {
    cafeName: settings.cafeName,
    address: settings.address,
    phone: settings.phone,
    footerText: settings.receiptFooterText,
    currencyCode: settings.currencyCode.trim(),
    jobType,
    orderNumber: order.orderNumber,
    orderType: order.orderType,
    tableNumber: order.tableNumber ?? null,
    customerName: order.customerName ?? null,
    createdAt: order.createdAt.toISOString(),
    items: filteredItems.map((it) => ({
      name: it.itemNameSnapshot,
      quantity: it.quantity,
      unitBasePrice: it.unitBasePrice,
      modifiersTotal: it.modifiersTotal,
      lineTotal: it.lineTotal,
      specialInstructions: it.specialInstructions,
      modifiers: (modsByItem.get(it.id) ?? []).map((m) => ({
        groupName: m.groupNameSnapshot,
        optionName: m.optionNameSnapshot,
        priceDelta: m.priceDeltaSnapshot,
      })),
    })),
    subtotalAmount: order.subtotalAmount,
    serviceChargeAmount: order.serviceChargeAmount,
    serviceChargeLabel: `Service (${formatBpsPercent(settings.serviceChargeBps)})`,
    taxAmount: order.taxAmount,
    taxLabel: `Tax PB1 (${formatBpsPercent(settings.taxRateBps)})`,
    discountAmount: order.discountAmount,
    tipAmount,
    tipWaiterName,
    totalAmount: order.totalAmount + tipAmount,
    payQrUrl,
    payQrSvg,
    payment: paymentInfo,
  };
}

export async function queueAndDispatchPrintJob(
  orderId: string,
  jobType: ReceiptPayload["jobType"]
) {
  const payload = await buildReceiptPayloadForOrder(orderId, jobType);

  const [job] = await db
    .insert(printJobs)
    .values({
      orderId,
      jobType,
      status: "QUEUED",
      payloadJson: payload,
      attempts: 0,
    })
    .returning();

  return dispatchPrintJobById(job.id);
}

export async function dispatchPrintJobById(printJobId: string) {
  const [job] = await db
    .select()
    .from(printJobs)
    .where(eq(printJobs.id, printJobId))
    .limit(1);

  if (!job) throw new Error(`Print job ${printJobId} not found`);

  await db
    .update(printJobs)
    .set({ status: "PRINTING", attempts: job.attempts + 1, errorMessage: null })
    .where(eq(printJobs.id, job.id));

  try {
    const buffer = buildEscPosBuffer(job.payloadJson);
    await sendBufferToEscPosPrinter(buffer);

    const printedAt = new Date();
    const [updated] = await db
      .update(printJobs)
      .set({ status: "PRINTED", printedAt, errorMessage: null })
      .where(eq(printJobs.id, job.id))
      .returning();

    if (job.jobType === "CUSTOMER_BILL") {
      await db
        .update(orders)
        .set({ billPrintedAt: printedAt, updatedAt: printedAt })
        .where(eq(orders.id, job.orderId));
    }

    eventHub.broadcast("print_job.updated", { printJob: updated });
    return updated;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown printer error";
    const [failed] = await db
      .update(printJobs)
      .set({ status: "FAILED", errorMessage: message })
      .where(eq(printJobs.id, job.id))
      .returning();

    eventHub.broadcast("print_job.updated", { printJob: failed });
    return failed;
  }
}
