import fs from "fs";
import path from "path";
import bcrypt from "bcryptjs";
import { count } from "drizzle-orm";
import { db, pool } from "./index";
import {
  cafeSettings,
  menuCategories,
  menuItemModifierGroups,
  menuItems,
  modifierGroups,
  modifierOptions,
  qrCodes,
  roles,
  staffUsers,
  tables,
  zones,
} from "./schema";
import { encryptSecret, generateRawToken, hashToken } from "../utils/common";
import { DEFAULT_ROLE_DEFINITIONS, type OrderType } from "../utils/constants";

export interface DemoQrRecord {
  label: string;
  orderType: OrderType;
  tableId: string | null;
  tableNumber: string | null;
  rawToken: string;
}

export async function seedDatabase(): Promise<DemoQrRecord[]> {
  const [{ value: existingZones }] = await db.select({ value: count() }).from(zones);
  const demoFile = path.join(process.cwd(), "data", "demo-qr-tokens.json");

  if (existingZones > 0) {
    console.log("Database already seeded. Skipping...");
    if (fs.existsSync(demoFile)) {
      return JSON.parse(fs.readFileSync(demoFile, "utf-8"));
    }
    return [];
  }

  const demoTokens: DemoQrRecord[] = [];

  await db.transaction(async (tx) => {
    // 1. Cafe Settings (IDR, 10% PB1 Tax, 5% Service Charge)
    await tx.insert(cafeSettings).values({
      id: 1,
      cafeName: "Qimatu Coffee & Eatery",
      address: "Jl. Kemang Raya No. 88, Jakarta Selatan",
      phone: "+62 21 555 0199",
      currencyCode: "IDR",
      taxRateBps: 1000, // 10%
      serviceChargeBps: 500, // 5%
      receiptFooterText: "Mohon bawa struk ini ke kasir untuk pembayaran.\nTerima kasih telah berkunjung!",
    });

    // 2. Roles table + Initial Admin Account (create personal staff accounts in /admin/staff)
    const insertedRoles = await tx
      .insert(roles)
      .values(
        DEFAULT_ROLE_DEFINITIONS.map((def) => ({
          code: def.code,
          name: def.name,
          description: def.description,
          permissions: def.permissions,
          isSystem: true,
        }))
      )
      .returning();

    const roleByCode = new Map(insertedRoles.map((r) => [r.code, r.id]));
    const adminPin = await bcrypt.hash("1234", 10);

    await tx.insert(staffUsers).values([
      {
        name: "Cafe Admin",
        username: "admin",
        pinHash: adminPin,
        passwordEnc: encryptSecret("1234"),
        role: "ADMIN",
        roleId: roleByCode.get("ADMIN") ?? null,
      },
    ]);

    // 3. Floor Zones
    const [indoor, patio, bar] = await tx
      .insert(zones)
      .values([
        { name: "Indoor AC", description: "Air-conditioned main seating area", sortOrder: 1 },
        { name: "Outdoor Patio", description: "Open-air smoking & garden area", sortOrder: 2 },
        { name: "Coffee Bar", description: "High-stool counter near espresso bar", sortOrder: 3 },
      ])
      .returning();

    // 4. Detailed Cafe Tables + Active QR Codes
    const tableDefs = [
      {
        zoneId: indoor.id,
        tableNumber: "T01",
        displayName: "Window Corner 1",
        capacity: 2,
        hasPowerOutlet: true,
        notes: "Popular WFC spot",
      },
      {
        zoneId: indoor.id,
        tableNumber: "T02",
        displayName: "Center Table 2",
        capacity: 4,
        hasPowerOutlet: true,
        notes: null,
      },
      {
        zoneId: indoor.id,
        tableNumber: "T03",
        displayName: "Sofa Booth 3",
        capacity: 6,
        hasPowerOutlet: true,
        notes: "Group seating",
      },
      {
        zoneId: patio.id,
        tableNumber: "P01",
        displayName: "Garden Patio 1",
        capacity: 4,
        hasPowerOutlet: false,
        notes: "Smoking allowed",
      },
      {
        zoneId: bar.id,
        tableNumber: "BAR-1",
        displayName: "Bar Stool 1",
        capacity: 2,
        hasPowerOutlet: true,
        notes: "Direct view of espresso bar",
      },
    ];

    const insertedTables = await tx.insert(tables).values(tableDefs).returning();

    for (const t of insertedTables) {
      const rawToken = generateRawToken();
      await tx.insert(qrCodes).values({
        tokenHash: hashToken(rawToken),
        orderType: "DINE_IN",
        tableId: t.id,
        label: `Table ${t.tableNumber}`,
      });
      demoTokens.push({
        label: `Table ${t.tableNumber}`,
        orderType: "DINE_IN",
        tableId: t.id,
        tableNumber: t.tableNumber,
        rawToken,
      });
    }

    // Take-Away QR
    const takeawayToken = generateRawToken();
    await tx.insert(qrCodes).values({
      tokenHash: hashToken(takeawayToken),
      orderType: "TAKEAWAY",
      tableId: null,
      label: "Takeaway Counter",
    });
    demoTokens.push({
      label: "Takeaway Counter",
      orderType: "TAKEAWAY",
      tableId: null,
      tableNumber: null,
      rawToken: takeawayToken,
    });

    // 5. Modifier Groups & Options
    const [tempGroup, sugarGroup, iceGroup, milkGroup, coffeeExtraGroup, spiceGroup] = await tx
      .insert(modifierGroups)
      .values([
        {
          name: "Temperature",
          selectionType: "SINGLE",
          isRequired: true,
          minSelections: 1,
          maxSelections: 1,
        },
        {
          name: "Sugar Level",
          selectionType: "SINGLE",
          isRequired: true,
          minSelections: 1,
          maxSelections: 1,
        },
        {
          name: "Ice Level",
          selectionType: "SINGLE",
          isRequired: false,
          minSelections: 0,
          maxSelections: 1,
        },
        {
          name: "Milk Choice",
          selectionType: "SINGLE",
          isRequired: true,
          minSelections: 1,
          maxSelections: 1,
        },
        {
          name: "Coffee Add-Ons",
          selectionType: "MULTIPLE",
          isRequired: false,
          minSelections: 0,
          maxSelections: 3,
        },
        {
          name: "Spice Level",
          selectionType: "SINGLE",
          isRequired: true,
          minSelections: 1,
          maxSelections: 1,
        },
      ])
      .returning();

    await tx.insert(modifierOptions).values([
      // Temperature
      { groupId: tempGroup.id, name: "Iced", priceDelta: 0, isDefault: true, sortOrder: 1 },
      { groupId: tempGroup.id, name: "Hot", priceDelta: 0, isDefault: false, sortOrder: 2 },
      // Sugar Level
      { groupId: sugarGroup.id, name: "Normal Sugar (100%)", priceDelta: 0, isDefault: true, sortOrder: 1 },
      { groupId: sugarGroup.id, name: "Less Sugar (50%)", priceDelta: 0, isDefault: false, sortOrder: 2 },
      { groupId: sugarGroup.id, name: "No Sugar (0%)", priceDelta: 0, isDefault: false, sortOrder: 3 },
      // Ice Level
      { groupId: iceGroup.id, name: "Normal Ice", priceDelta: 0, isDefault: true, sortOrder: 1 },
      { groupId: iceGroup.id, name: "Less Ice", priceDelta: 0, isDefault: false, sortOrder: 2 },
      { groupId: iceGroup.id, name: "No Ice", priceDelta: 0, isDefault: false, sortOrder: 3 },
      // Milk Choice
      { groupId: milkGroup.id, name: "Fresh Milk", priceDelta: 0, isDefault: true, sortOrder: 1 },
      { groupId: milkGroup.id, name: "Oat Milk", priceDelta: 10000, isDefault: false, sortOrder: 2 },
      { groupId: milkGroup.id, name: "Almond Milk", priceDelta: 10000, isDefault: false, sortOrder: 3 },
      { groupId: milkGroup.id, name: "Soy Milk", priceDelta: 8000, isDefault: false, sortOrder: 4 },
      // Coffee Add-Ons
      { groupId: coffeeExtraGroup.id, name: "Extra Espresso Shot", priceDelta: 8000, isDefault: false, sortOrder: 1 },
      { groupId: coffeeExtraGroup.id, name: "Vanilla Syrup", priceDelta: 6000, isDefault: false, sortOrder: 2 },
      { groupId: coffeeExtraGroup.id, name: "Caramel Drizzle", priceDelta: 6000, isDefault: false, sortOrder: 3 },
      { groupId: coffeeExtraGroup.id, name: "Whipped Cream", priceDelta: 7000, isDefault: false, sortOrder: 4 },
      // Spice Level
      { groupId: spiceGroup.id, name: "Not Spicy", priceDelta: 0, isDefault: true, sortOrder: 1 },
      { groupId: spiceGroup.id, name: "Medium Spicy", priceDelta: 0, isDefault: false, sortOrder: 2 },
      { groupId: spiceGroup.id, name: "Extra Spicy", priceDelta: 2000, isDefault: false, sortOrder: 3 },
    ]);

    // 6. Menu Categories
    const [catCoffee, catNonCoffee, catPastry, catMains] = await tx
      .insert(menuCategories)
      .values([
        { name: "Espresso Bar", slug: "espresso-bar", description: "House-roasted specialty coffee", sortOrder: 1 },
        { name: "Non-Coffee", slug: "non-coffee", description: "Artisan tea, matcha & refreshers", sortOrder: 2 },
        { name: "Bakery & Pastry", slug: "bakery-pastry", description: "Baked fresh every morning", sortOrder: 3 },
        { name: "All-Day Mains", slug: "all-day-mains", description: "Hearty cafe plates & comfort food", sortOrder: 4 },
      ])
      .returning();

    // 7. Menu Items (IDR prices)
    const [
      spanishLatte,
      arenLatte,
      americano,
      matchaLatte,
      lycheeTea,
      croissant,
      burntCheesecake,
      chickenKatsu,
      trufflePasta,
      skilletBreakfast,
    ] = await tx
      .insert(menuItems)
      .values([
        {
          categoryId: catCoffee.id,
          sku: "ESP-01",
          name: "Qimatu Spanish Latte",
          description: "Double ristretto with condensed milk and velvety steamed milk",
          basePrice: 38000,
          prepStation: "BARISTA",
          prepTimeMinutes: 5,
          availableForDineIn: true,
          availableForTakeaway: true,
          sortOrder: 1,
        },
        {
          categoryId: catCoffee.id,
          sku: "ESP-02",
          name: "Kopi Susu Gula Aren",
          description: "House espresso blend with organic palm sugar and creamy milk",
          basePrice: 32000,
          prepStation: "BARISTA",
          prepTimeMinutes: 4,
          availableForDineIn: true,
          availableForTakeaway: true,
          sortOrder: 2,
        },
        {
          categoryId: catCoffee.id,
          sku: "ESP-03",
          name: "Classic Americano",
          description: "Double-shot single-origin espresso over filtered water",
          basePrice: 28000,
          prepStation: "BARISTA",
          prepTimeMinutes: 3,
          availableForDineIn: true,
          availableForTakeaway: true,
          sortOrder: 3,
        },
        {
          categoryId: catNonCoffee.id,
          sku: "NCF-01",
          name: "Uji Matcha Latte",
          description: "Ceremonial-grade Uji matcha whisked with milk",
          basePrice: 40000,
          prepStation: "BARISTA",
          prepTimeMinutes: 5,
          availableForDineIn: true,
          availableForTakeaway: true,
          sortOrder: 1,
        },
        {
          categoryId: catNonCoffee.id,
          sku: "NCF-02",
          name: "Sparkling Lychee Tea",
          description: "Cold-brewed jasmine tea with whole lychees and mint",
          basePrice: 32000,
          prepStation: "BARISTA",
          prepTimeMinutes: 4,
          availableForDineIn: true,
          availableForTakeaway: true,
          sortOrder: 2,
        },
        {
          categoryId: catPastry.id,
          sku: "PST-01",
          name: "Almond Butter Croissant",
          description: "Flaky French butter croissant filled with toasted almond frangipane",
          basePrice: 35000,
          prepStation: "PASTRY",
          prepTimeMinutes: 4,
          availableForDineIn: true,
          availableForTakeaway: true,
          sortOrder: 1,
        },
        {
          categoryId: catPastry.id,
          sku: "PST-02",
          name: "Basque Burnt Cheesecake",
          description: "Caramelized crust with a creamy vanilla-bean center (Dine-in plating)",
          basePrice: 48000,
          prepStation: "PASTRY",
          prepTimeMinutes: 5,
          availableForDineIn: true,
          availableForTakeaway: false,
          sortOrder: 2,
        },
        {
          categoryId: catMains.id,
          sku: "MNS-01",
          name: "Chicken Katsu Don",
          description: "Crispy panko chicken over warm Japanese rice with house sambal matah or teriyaki",
          basePrice: 58000,
          prepStation: "KITCHEN",
          prepTimeMinutes: 12,
          availableForDineIn: true,
          availableForTakeaway: true,
          sortOrder: 1,
        },
        {
          categoryId: catMains.id,
          sku: "MNS-02",
          name: "Truffle Mushroom Aglio Olio",
          description: "Al dente spaghetti tossed with shiitake, garlic confit, parmesan, and truffle oil",
          basePrice: 65000,
          prepStation: "KITCHEN",
          prepTimeMinutes: 14,
          availableForDineIn: true,
          availableForTakeaway: true,
          sortOrder: 2,
        },
        {
          categoryId: catMains.id,
          sku: "MNS-03",
          name: "Sizzling Big Breakfast Skillet",
          description: "Cast-iron skillet with sourdough, poached eggs, beef sausage & roasted tomatoes (Dine-in only)",
          basePrice: 78000,
          prepStation: "KITCHEN",
          prepTimeMinutes: 15,
          availableForDineIn: true,
          availableForTakeaway: false,
          sortOrder: 3,
        },
      ])
      .returning();

    // 8. Attach Modifier Groups to Menu Items
    await tx.insert(menuItemModifierGroups).values([
      // Spanish Latte & Aren Latte: Temp, Sugar, Ice, Milk, Coffee Add-Ons
      { menuItemId: spanishLatte.id, modifierGroupId: tempGroup.id, sortOrder: 1 },
      { menuItemId: spanishLatte.id, modifierGroupId: sugarGroup.id, sortOrder: 2 },
      { menuItemId: spanishLatte.id, modifierGroupId: iceGroup.id, sortOrder: 3 },
      { menuItemId: spanishLatte.id, modifierGroupId: milkGroup.id, sortOrder: 4 },
      { menuItemId: spanishLatte.id, modifierGroupId: coffeeExtraGroup.id, sortOrder: 5 },

      { menuItemId: arenLatte.id, modifierGroupId: tempGroup.id, sortOrder: 1 },
      { menuItemId: arenLatte.id, modifierGroupId: sugarGroup.id, sortOrder: 2 },
      { menuItemId: arenLatte.id, modifierGroupId: iceGroup.id, sortOrder: 3 },
      { menuItemId: arenLatte.id, modifierGroupId: milkGroup.id, sortOrder: 4 },
      { menuItemId: arenLatte.id, modifierGroupId: coffeeExtraGroup.id, sortOrder: 5 },

      // Americano: Temp, Sugar, Ice, Coffee Add-Ons
      { menuItemId: americano.id, modifierGroupId: tempGroup.id, sortOrder: 1 },
      { menuItemId: americano.id, modifierGroupId: sugarGroup.id, sortOrder: 2 },
      { menuItemId: americano.id, modifierGroupId: iceGroup.id, sortOrder: 3 },
      { menuItemId: americano.id, modifierGroupId: coffeeExtraGroup.id, sortOrder: 4 },

      // Matcha Latte: Temp, Sugar, Ice, Milk
      { menuItemId: matchaLatte.id, modifierGroupId: tempGroup.id, sortOrder: 1 },
      { menuItemId: matchaLatte.id, modifierGroupId: sugarGroup.id, sortOrder: 2 },
      { menuItemId: matchaLatte.id, modifierGroupId: iceGroup.id, sortOrder: 3 },
      { menuItemId: matchaLatte.id, modifierGroupId: milkGroup.id, sortOrder: 4 },

      // Lychee Tea: Sugar, Ice
      { menuItemId: lycheeTea.id, modifierGroupId: sugarGroup.id, sortOrder: 1 },
      { menuItemId: lycheeTea.id, modifierGroupId: iceGroup.id, sortOrder: 2 },

      // Mains with spice level
      { menuItemId: chickenKatsu.id, modifierGroupId: spiceGroup.id, sortOrder: 1 },
      { menuItemId: trufflePasta.id, modifierGroupId: spiceGroup.id, sortOrder: 1 },
    ]);

    // Suppress unused variable warnings for pastry/skillet items
    void croissant;
    void burntCheesecake;
    void skilletBreakfast;
  });

  const dataDir = path.join(process.cwd(), "data");
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  fs.writeFileSync(demoFile, JSON.stringify(demoTokens, null, 2));

  return demoTokens;
}

if (require.main === module) {
  seedDatabase()
    .then((tokens) => {
      console.log("Qimatu Cafe database seeded successfully!");
      console.log("Demo QR entry URLs (via frontend or backend /api/qr/:token):");
      for (const t of tokens) {
        console.log(`  [${t.orderType}] ${t.label}: ${t.rawToken}`);
      }
      console.log("\nDefault Staff Accounts:");
      console.log("  admin   / PIN: 1234 (ADMIN)");
      console.log("  cashier / PIN: 2222 (CASHIER)");
      console.log("  barista / PIN: 3333 (BARISTA)");
      console.log("  kitchen / PIN: 4444 (KITCHEN)");
    })
    .catch((err) => {
      console.error("Failed to seed database:", err);
      process.exit(1);
    })
    .finally(async () => {
      await pool.end();
    });
}
