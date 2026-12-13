import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { programForBrand } from "../apps/api/src/loyalty-programs";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { DEFAULT_CONFIG } from "@crumb/loyalty";
import { schema, type Db } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { configFor, inTestGroup, reconcileMember, saveConfig } from "../apps/api/src/loyalty";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Loyalty experiments: a stable share of guests earns under test settings while one runs. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let db: Db;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let programId: string;
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);
const tenPct = { ...DEFAULT_CONFIG, rewardRateBp: 1_000 };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  db = dbHandle.db;
  const mailer = new MemoryMailer();
  const api = createApi({ db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  programId = (await programForBrand(db, seed.brandId))!;
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/loyalty`, { active: true });
});
afterAll(() => dbHandle.close());

let ref = 0;
const order = (phone: string, egp: number, at = new Date().toISOString(), over: Partial<OrderInput> = {}): OrderInput => ({
  source: "foodics",
  externalRef: `EX-${++ref}`,
  branchId: seed.branchA.id,
  channel: "pickup",
  state: "completed",
  placedAt: at,
  subtotal: egp * 100,
  discount: 0,
  deliveryFee: 0,
  total: egp * 100,
  paymentType: "card",
  customer: { name: "Guest", phone },
  items: [{ name: "Wrap", quantity: 1, unitPrice: egp * 100 }],
  ...over,
});
const ingest = (o: OrderInput) => ingestOrder(db, accounts.orgId, o, { kind: "integration", id: "foodics" });
type Exp = { id: string; status: string; configVersion: number | null; name: string; shareBp: number };
const make = (over: Record<string, unknown> = {}) => accounts.owner<Exp>("POST", "/loyalty/experiments", { name: "10% back", config: tenPct, shareBp: 5_000, ...over });

describe("test groups", () => {
  it("are stable and about the share asked for", () => {
    let n = 0;
    for (let i = 0; i < 10_000; i++) if (inTestGroup("lex_a", `cus_${i}`, 2_000)) n++;
    expect(n).toBeGreaterThan(1_800);
    expect(n).toBeLessThan(2_200);
    expect(inTestGroup("lex_a", "cus_7", 2_000)).toBe(inTestGroup("lex_a", "cus_7", 2_000));
  });
});

describe("experiments", () => {
  it("need the program on and only change earning settings", async () => {
    expect(await status(make())).toBe(409);
    await saveConfig(db, programId, { enabled: true, config: DEFAULT_CONFIG }, { kind: "user", id: "usr_owner" });
    expect(await status(make({ name: "" }))).toBe(400);
    expect(await status(make({ shareBp: 50 }))).toBe(400);
    expect(await status(make({ shareBp: 6_000 }))).toBe(400);
    expect(await status(make({ config: DEFAULT_CONFIG }))).toBe(400);
    expect(await status(make({ config: { ...tenPct, tokenValueMinor: 200 } }))).toBe(400);
    expect(await status(make({ config: { ...tenPct, rewardRateBp: -5 } }))).toBe(400);
  });

  it("run, earn the test group's settings, keep them on reversal, and end", async () => {
    const x = await make();
    expect(x.status).toBe("draft");
    const started = await accounts.owner<Exp>("POST", `/loyalty/experiments/${x.id}/start`);
    expect(started).toMatchObject({ status: "running" });
    expect(started.configVersion).toBe(2);

    // The live settings stay version 1, can't change while it runs, and only one runs at a time.
    const cfg = await accounts.owner<{ current: { version: number }; history: { version: number }[] }>("GET", "/loyalty/config");
    expect(cfg.current.version).toBe(1);
    expect(cfg.history.map((h) => h.version)).toEqual([1]);
    expect(await status(accounts.owner("PUT", "/loyalty/config", { enabled: true, config: DEFAULT_CONFIG }))).toBe(409);
    const other = await make({ name: "Faster streak", config: { ...DEFAULT_CONFIG, streak: { ...DEFAULT_CONFIG.streak, decayPct: 25 } } });
    expect(await status(accounts.owner("POST", `/loyalty/experiments/${other.id}/start`))).toBe(409);
    // A running one keeps its settings; only the name and note change.
    const renamed = await accounts.owner<Exp>("PUT", `/loyalty/experiments/${x.id}`, { name: "Ten percent", config: { ...DEFAULT_CONFIG, rewardRateBp: 2_000 }, shareBp: 100 });
    expect(renamed).toMatchObject({ name: "Ten percent", shareBp: 5_000 });

    // Forty guests, one EGP 200 order each: 20 tokens in the test group, 14 outside it.
    for (let i = 0; i < 40; i++) await ingest(order(`010055500${String(i).padStart(2, "0")}`, 200));
    const recs = await db.select().from(schema.loyaltyOrders).where(eq(schema.loyaltyOrders.programId, programId));
    const test = recs.filter((r) => inTestGroup(x.id, r.customerId, 5_000));
    expect(test.length).toBeGreaterThan(5);
    expect(test.length).toBeLessThan(35);
    for (const r of recs) expect([r.tokensIssued, r.configVersion]).toEqual(inTestGroup(x.id, r.customerId, 5_000) ? [20, 2] : [14, 1]);
    expect((await configFor(db, programId, test[0]!.customerId))!.config.rewardRateBp).toBe(1_000);

    type Group = { guests: number; orders: number; costBp: number; tokensIssued: number };
    const res = await accounts.owner<{ control: Group; test: Group }>("GET", `/loyalty/experiments/${x.id}/results`);
    expect(res.test).toMatchObject({ guests: test.length, costBp: 1_000, tokensIssued: test.length * 20 });
    expect(res.control).toMatchObject({ guests: 40 - test.length, costBp: 700 });

    // A test-group order cancelled after the end gives back what it earned under the test settings.
    const guest = test[0]!;
    const [core] = await db.select().from(schema.coreOrders).where(eq(schema.coreOrders.id, guest.orderId));
    const [cust] = await db.select().from(schema.coreCustomers).where(eq(schema.coreCustomers.id, guest.customerId));
    const ended = await accounts.owner<Exp>("POST", `/loyalty/experiments/${x.id}/end`);
    expect(ended.status).toBe("ended");
    expect(await status(accounts.owner("POST", `/loyalty/experiments/${x.id}/end`))).toBe(409);
    await ingest(order(cust!.phone!, 200, core!.placedAt.toISOString(), { externalRef: core!.externalRef, state: "cancelled" }));
    const [after] = await db.select().from(schema.loyaltyMembers).where(eq(schema.loyaltyMembers.customerId, guest.customerId));
    expect(after!.tokens).toBe(0);
    expect((await reconcileMember(db, programId, guest.customerId)).ok).toBe(true);
    // After the end, everyone earns the live settings again.
    expect((await configFor(db, programId, guest.customerId))!.version).toBe(1);
    // Live settings can change again.
    expect(await status(accounts.owner("PUT", "/loyalty/config", { enabled: true, config: DEFAULT_CONFIG }))).toBe(200);
  });
});
