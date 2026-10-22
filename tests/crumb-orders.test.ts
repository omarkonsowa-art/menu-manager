import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, phoneKey, type OrderInput } from "../apps/api/src/orders";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Core step 5a: provider-neutral orders and customers (Foodics and Deyafa adapters plug in later). */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let orgId: string;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dish: { id: string; name: string };
const actor = { kind: "integration" as const, id: "foodics" };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  orgId = accounts.orgId;
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  const [p] = await dbHandle.db.select().from(schema.products).where(eq(schema.products.brandId, seed.brandId)).limit(1);
  await dbHandle.db.update(schema.products).set({ posRef: "FD-148" }).where(eq(schema.products.id, p!.id));
  dish = { id: p!.id, name: p!.nameEn };
});
afterAll(() => dbHandle.close());

const order = (o: Partial<OrderInput> = {}): OrderInput => ({
  source: "foodics",
  externalRef: "F-5412",
  branchId: seed.branchA.id,
  channel: "delivery",
  state: "accepted",
  placedAt: "2026-10-22T19:00:00Z",
  subtotal: 37000,
  deliveryFee: 1500,
  total: 38500,
  paymentType: "cash",
  customer: { name: "Mona", phone: "0100 123 4567" },
  address: { text: "12 Syria St, Roushdy", area: "Roushdy" },
  items: [
    { externalRef: "FD-148", name: "Filetto", quantity: 2, unitPrice: 18500, options: [{ name: "Extra sauce", price: 0 }] },
    { externalRef: "FD-999", name: "Mystery dish", quantity: 1, unitPrice: 0 },
  ],
  ...o,
});

describe("Crumb orders", () => {
  it("normalises phones so one person matches across sources", () => {
    expect(phoneKey("0100 123 4567")).toBe("201001234567");
    expect(phoneKey("+20 100 123 4567")).toBe("201001234567");
    expect(phoneKey("00201001234567")).toBe("201001234567");
    expect(phoneKey("123")).toBeNull();
  });

  it("records an order with its customer, address and matched items, and an ORDER_CREATED event", async () => {
    const r = await ingestOrder(dbHandle.db, orgId, order(), actor);
    expect(r).toMatchObject({ created: true, unmatched: ["Mystery dish"] });
    const items = await dbHandle.db.select().from(schema.coreOrderItems).where(eq(schema.coreOrderItems.orderId, r.orderId));
    expect(items.map((i) => i.itemId)).toEqual([dish.id, null]);
    const [cust] = await dbHandle.db.select().from(schema.coreCustomers);
    expect(cust).toMatchObject({ name: "Mona", phoneKey: "201001234567" });
    const events = await dbHandle.db.select().from(schema.coreEvents).where(eq(schema.coreEvents.entityId, r.orderId));
    expect(events.map((e) => e.type)).toEqual(["ORDER_CREATED"]);
  });

  it("updates the same order on re-import, and the same customer from another source", async () => {
    const again = await ingestOrder(dbHandle.db, orgId, order(), actor);
    expect(again.created).toBe(false);
    expect(await dbHandle.db.select().from(schema.coreOrders)).toHaveLength(1);
    expect((await dbHandle.db.select().from(schema.coreEvents).where(eq(schema.coreEvents.entityId, again.orderId))).length).toBe(1);

    const cancelled = await ingestOrder(dbHandle.db, orgId, order({ state: "cancelled" }), actor);
    const types = (await dbHandle.db.select().from(schema.coreEvents).where(eq(schema.coreEvents.entityId, cancelled.orderId))).map((e) => e.type);
    expect(types.sort()).toEqual(["ORDER_CANCELLED", "ORDER_CREATED"]);

    const deyafa = await ingestOrder(dbHandle.db, orgId, order({ source: "deyafa", externalRef: "D-77", customer: { phone: "+201001234567", email: "mona@example.com" } }), { kind: "integration", id: "deyafa" });
    expect(deyafa.created).toBe(true);
    const customers = await dbHandle.db.select().from(schema.coreCustomers);
    expect(customers).toHaveLength(1);
    expect(customers[0]).toMatchObject({ name: "Mona", email: "mona@example.com" });
    expect(await dbHandle.db.select().from(schema.coreAddresses)).toHaveLength(1);
  });

  it("refuses branches of other organizations and bad amounts", async () => {
    await expect(ingestOrder(dbHandle.db, "org_someoneelse", order({ externalRef: "X1" }), actor)).rejects.toThrow("Branch not found");
    await expect(ingestOrder(dbHandle.db, orgId, order({ externalRef: "X2", total: 12.5 }), actor)).rejects.toThrow("minor units");
  });
});
