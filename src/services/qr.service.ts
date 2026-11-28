import fs from "fs";
import path from "path";
import QRCode from "qrcode";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { qrCodes, qrSessions, tables } from "../db/schema";
import { generateRawToken, hashToken } from "../utils/common";
import type { DemoQrRecord } from "../db/seed";
import { eventHub } from "./events.service";

const DEMO_FILE = path.join(process.cwd(), "data", "demo-qr-tokens.json");
const ROTATION_STATE_FILE = path.join(process.cwd(), "data", "qr-rotation-state.json");

interface QrRotationState {
  lastRotatedDate: string; // YYYY-MM-DD (local time)
  lastRotatedAt: string; // ISO timestamp
}

function getLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function readQrRotationState(): QrRotationState | null {
  if (!fs.existsSync(ROTATION_STATE_FILE)) return null;
  try {
    return JSON.parse(fs.readFileSync(ROTATION_STATE_FILE, "utf-8")) as QrRotationState;
  } catch {
    return null;
  }
}

function writeQrRotationState(state: QrRotationState): void {
  const dir = path.dirname(ROTATION_STATE_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(ROTATION_STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
}

export function getNextDailyRotationIso(rotationHour: number, now = new Date()): string {
  const next = new Date(now);
  next.setHours(rotationHour, 0, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  return next.toISOString();
}

function updateDemoTokenCache(record: DemoQrRecord) {
  const dir = path.dirname(DEMO_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  let list: DemoQrRecord[] = [];
  if (fs.existsSync(DEMO_FILE)) {
    try {
      list = JSON.parse(fs.readFileSync(DEMO_FILE, "utf-8"));
    } catch {
      list = [];
    }
  }
  list = list.filter((item) =>
    record.orderType === "DINE_IN"
      ? item.tableId !== record.tableId
      : item.orderType !== record.orderType
  );
  list.push(record);
  fs.writeFileSync(DEMO_FILE, JSON.stringify(list, null, 2), { mode: 0o600 });
}

export function readDemoTokenCache(): DemoQrRecord[] {
  if (!fs.existsSync(DEMO_FILE)) return [];
  try {
    return JSON.parse(fs.readFileSync(DEMO_FILE, "utf-8"));
  } catch {
    return [];
  }
}

const qrSvgCache = new Map<string, string>();
const MAX_QR_SVG_CACHE_SIZE = 500;

export async function generateQrSvg(url: string): Promise<string> {
  const cached = qrSvgCache.get(url);
  if (cached) return cached;

  const svg = await QRCode.toString(url, {
    type: "svg",
    margin: 2,
    width: 240,
    color: { dark: "#0f172a", light: "#ffffff" },
  });

  if (qrSvgCache.size >= MAX_QR_SVG_CACHE_SIZE) {
    const oldestKey = qrSvgCache.keys().next().value;
    if (oldestKey) qrSvgCache.delete(oldestKey);
  }
  qrSvgCache.set(url, svg);
  return svg;
}

export async function rotateTableQr(tableId: string, frontendOrigin: string) {
  const [table] = await db
    .select({ id: tables.id, tableNumber: tables.tableNumber })
    .from(tables)
    .where(eq(tables.id, tableId))
    .limit(1);

  if (!table) {
    throw new Error("Table not found");
  }

  const rawToken = generateRawToken();
  const tokenHash = hashToken(rawToken);
  const now = new Date();

  const [created] = await db.transaction(async (tx) => {
    await tx
      .update(qrCodes)
      .set({ isActive: false, revokedAt: now })
      .where(and(eq(qrCodes.tableId, tableId), eq(qrCodes.isActive, true)));

    return tx
      .insert(qrCodes)
      .values({
        tokenHash,
        rawToken,
        orderType: "DINE_IN",
        tableId,
        label: `Table ${table.tableNumber}`,
        isActive: true,
      })
      .returning();
  });

  updateDemoTokenCache({
    label: `Table ${table.tableNumber}`,
    orderType: "DINE_IN",
    tableId: table.id,
    tableNumber: table.tableNumber,
    rawToken,
  });

  const url = `${frontendOrigin}/q/${rawToken}`;
  const svg = await generateQrSvg(url);
  return { qrId: created.id, url, svg, rawToken, tableNumber: table.tableNumber };
}

export async function rotateChannelQr(
  orderType: "TAKEAWAY",
  frontendOrigin: string
) {
  const rawToken = generateRawToken();
  const tokenHash = hashToken(rawToken);
  const label = "Takeaway Counter";
  const now = new Date();

  const [created] = await db.transaction(async (tx) => {
    await tx
      .update(qrCodes)
      .set({ isActive: false, revokedAt: now })
      .where(and(eq(qrCodes.orderType, orderType), eq(qrCodes.isActive, true)));

    return tx
      .insert(qrCodes)
      .values({
        tokenHash,
        rawToken,
        orderType,
        tableId: null,
        label,
        isActive: true,
      })
      .returning();
  });

  updateDemoTokenCache({
    label,
    orderType,
    tableId: null,
    tableNumber: null,
    rawToken,
  });

  const url = `${frontendOrigin}/q/${rawToken}`;
  const svg = await generateQrSvg(url);
  return { qrId: created.id, url, svg, rawToken, orderType };
}

export async function rotateAllQrCodes(frontendOrigin: string): Promise<{
  rotatedTables: number;
  rotatedTakeaway: boolean;
  rotatedAt: string;
}> {
  const activeTables = await db
    .select({ id: tables.id })
    .from(tables)
    .where(eq(tables.isActive, true));

  for (const t of activeTables) {
    await rotateTableQr(t.id, frontendOrigin);
  }

  await rotateChannelQr("TAKEAWAY", frontendOrigin);

  // Close any lingering sessions tied to now-revoked QR codes
  const now = new Date();
  await db
    .update(qrSessions)
    .set({ closedAt: now })
    .where(isNull(qrSessions.closedAt));

  const state: QrRotationState = {
    lastRotatedDate: getLocalDateKey(now),
    lastRotatedAt: now.toISOString(),
  };
  writeQrRotationState(state);

  eventHub.broadcast("table.updated", {
    reason: "daily_qr_rotation",
    rotatedAt: state.lastRotatedAt,
  });

  console.log(
    `[qr-rotation] Rotated ${activeTables.length} dine-in table QRs + Take-Away QR at ${state.lastRotatedAt}`
  );

  return {
    rotatedTables: activeTables.length,
    rotatedTakeaway: true,
    rotatedAt: state.lastRotatedAt,
  };
}

export async function ensureActiveQrTokens(frontendOrigin: string): Promise<number> {
  const activeTables = await db
    .select({ id: tables.id })
    .from(tables)
    .where(eq(tables.isActive, true));

  const activeQrs = await db
    .select({
      orderType: qrCodes.orderType,
      tableId: qrCodes.tableId,
      rawToken: qrCodes.rawToken,
    })
    .from(qrCodes)
    .where(eq(qrCodes.isActive, true));

  const tableHasToken = new Set(
    activeQrs
      .filter((q) => q.orderType === "DINE_IN" && q.tableId && q.rawToken)
      .map((q) => q.tableId!)
  );
  const takeawayHasToken = activeQrs.some(
    (q) => q.orderType === "TAKEAWAY" && Boolean(q.rawToken)
  );

  let repaired = 0;
  for (const t of activeTables) {
    if (!tableHasToken.has(t.id)) {
      await rotateTableQr(t.id, frontendOrigin);
      repaired++;
    }
  }
  if (!takeawayHasToken) {
    await rotateChannelQr("TAKEAWAY", frontendOrigin);
    repaired++;
  }

  if (repaired > 0) {
    console.log(`[qr-rotation] Auto-initialized ${repaired} missing QR token(s) on startup.`);
  }
  return repaired;
}

async function checkAndRunDailyQrRotation(
  frontendOrigin: string,
  rotationHour: number
): Promise<void> {
  await ensureActiveQrTokens(frontendOrigin);

  const now = new Date();
  const todayKey = getLocalDateKey(now);

  let state = readQrRotationState();
  if (!state) {
    // Initialize state from the most recent active QR code so we don't immediately
    // wipe freshly seeded QRs mid-day on first boot.
    const [latest] = await db
      .select({ createdAt: qrCodes.createdAt })
      .from(qrCodes)
      .where(eq(qrCodes.isActive, true))
      .orderBy(desc(qrCodes.createdAt))
      .limit(1);

    if (latest) {
      state = {
        lastRotatedDate: getLocalDateKey(latest.createdAt),
        lastRotatedAt: latest.createdAt.toISOString(),
      };
      writeQrRotationState(state);
    }
  }

  if (state && state.lastRotatedDate >= todayKey) {
    return;
  }

  if (now.getHours() >= rotationHour) {
    await rotateAllQrCodes(frontendOrigin);
  }
}

export function startDailyQrRotationScheduler(
  frontendOrigin: string,
  rotationHour = 0
): void {
  const runCheck = () => {
    void checkAndRunDailyQrRotation(frontendOrigin, rotationHour).catch((err) =>
      console.error("[qr-rotation] Daily rotation check failed:", err)
    );
  };

  runCheck();
  // Check every 10 minutes so daily rotation fires reliably even after sleep/wake
  setInterval(runCheck, 10 * 60 * 1000);
}
