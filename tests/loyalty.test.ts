import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { programForBrand } from "../apps/api/src/loyalty-programs";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { newId } from "@crumb/core";
import { DEFAULT_CONFIG, levelFor, wholeXp } from "@crumb/loyalty";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { activeConfig, processLoyaltyOrder, reconcileMember, saveConfig } from "../apps/api/src/loyalty";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Loyalty's ledgers: orders earn once when delivered or completed, history replays, ledgers reconcile. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let programId: string;
let driverId: string;
const pos = { kind: "integration" as const, id: "foodics" };
const owner = { kind: "user" as const, id: "usr_owner" };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  programId = (await programForBrand(dbHandle.db, seed.brandId))!;
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
  const staffId = newId("staff");
  await dbHandle.db.insert(schema.coreStaff).values({ id: staffId, organizationId: accounts.orgId, name: "Ahmed" });
  driverId = (await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", { staffId, homeBranchId: seed.branchA.id })).id;
  await accounts.owner("POST", `/dispatch/drivers/${driverId}/shifts`, { branchId: seed.branchA.id });
});
afterAll(() => dbHandle.close());

let ref = 0;
/** A completed pickup order of `egp` food on a December day at 8 PM Cairo, for one phone. */
const order = (phone: string, day: number, egp: number, over: Partial<OrderInput> = {}): OrderInput => ({
  source: "foodics",
  externalRef: `LOY-${++ref}`,
  branchId: seed.branchA.id,
  channel: "pickup",
  state: "completed",
  placedAt: `2026-12-${String(day).padStart(2, "0")}T18:00:00Z`,
  subtotal: egp * 100,
  discount: 0,
  deliveryFee: 0,
  total: egp * 100,
  paymentType: "card",
  customer: { name: "Guest", phone },
  items: [{ name: "Wrap", quantity: 1, unitPrice: egp * 100 }],
  ...over,
});

const ingest = (o: OrderInput) => ingestOrder(dbHandle.db, accounts.orgId, o, pos);
const customerOf = async (orderId: string) => (await dbHandle.db.select().from(schema.coreOrders).where(eq(schema.coreOrders.id, orderId)))[0]!.customerId!;
const member = async (customerId: string) => (await dbHandle.db.select().from(schema.loyaltyMembers).where(eq(schema.loyaltyMembers.customerId, customerId)))[0]!;
const recorded = async (orderId: string) => (await dbHandle.db.select().from(schema.loyaltyOrders).where(eq(schema.loyaltyOrders.orderId, orderId)))[0];

describe("config versions", () => {
  it("earns nothing before a program is saved and switched on", async () => {
    const { orderId } = await ingest(order("01000000001", 1, 500));
    expect(await recorded(orderId)).toBeUndefined();
    await saveConfig(dbHandle.db, programId, { enabled: false, config: DEFAULT_CONFIG }, owner);
    await ingest(order("01000000001", 2, 500));
    expect(await dbHandle.db.select().from(schema.loyaltyOrders)).toHaveLength(0);
  });

  it("numbers each saved configuration and refuses a broken one", async () => {
    const v = await saveConfig(dbHandle.db, programId, { enabled: true, config: DEFAULT_CONFIG, note: "Launch" }, owner);
    expect(v).toMatchObject({ version: 2, enabled: true });
    await expect(saveConfig(dbHandle.db, programId, { enabled: true, config: { ...DEFAULT_CONFIG, levelThresholds: [0, 10, 5] } }, owner)).rejects.toMatchObject({ status: 400 });
    expect((await activeConfig(dbHandle.db, programId))?.version).toBe(2);
  });
});

describe("orders earning", () => {
  it("A: a completed EGP 500 order earns 500 XP and 35 tokens, in a lot that expires in 12 months", async () => {
    const { orderId } = await ingest(order("01000000002", 1, 500));
    const c = await customerOf(orderId);
    expect(await member(c)).toMatchObject({ xpMilli: 500_000, tokens: 35 });
    const [lot] = await dbHandle.db.select().from(schema.loyaltyTokenLots).where(eq(schema.loyaltyTokenLots.customerId, c));
    expect(lot).toMatchObject({ tokens: 35, remaining: 35 });
    expect(lot!.expiresAt!.getTime() - lot!.issuedAt.getTime()).toBeGreaterThan(364 * 86_400_000);
    expect((await reconcileMember(dbHandle.db, programId, c)).ok).toBe(true);
  });

  it("C: seven days of EGP 470 add up as the spec says, and reconcile", async () => {
    let c = "";
    for (const d of [1, 2, 3, 4, 5, 6, 7]) c = await customerOf((await ingest(order("01000000003", d, 470))).orderId);
    const m = await member(c);
    expect(wholeXp(m.xpMilli)).toBe(6_110);
    expect(levelFor(DEFAULT_CONFIG, wholeXp(m.xpMilli)).level).toBe(5);
    expect(m.tokens).toBe(224);
    expect(m.streak).toMatchObject({ days: 7, lastDayPct: 300 });
    const r = await reconcileMember(dbHandle.db, programId, c);
    expect(r).toMatchObject({ ok: true, ledgerPendingValue: 630 * 10_000, lotTokens: 224 });
  });

  it("H: the same completed order twice earns once", async () => {
    const input = order("01000000004", 1, 300);
    const { orderId } = await ingest(input);
    await ingest({ ...input, notes: "again" });
    expect(await processLoyaltyOrder(dbHandle.db, orderId)).toBe(false);
    const c = await customerOf(orderId);
    expect(await member(c)).toMatchObject({ xpMilli: 300_000, tokens: 21 });
    expect(await dbHandle.db.select().from(schema.loyaltyXpLedger).where(eq(schema.loyaltyXpLedger.customerId, c))).toHaveLength(1);
  });

  it("earns when a delivery is completed by the driver", async () => {
    const { orderId } = await ingest(order("01000000005", 9, 200, { channel: "delivery", state: "accepted", address: { text: "Roushdy" }, deliveryFee: 1500, total: 21500 }));
    expect(await recorded(orderId)).toBeUndefined();
    const task = (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!;
    const { id: runId } = await accounts.owner<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: [task.id] });
    await accounts.owner("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: 1 });
    const fresh = (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, task.id)))[0]!;
    const picked = await accounts.owner<{ version: number }>("POST", `/dispatch/tasks/${task.id}/actions`, { action: "PICK_UP", version: fresh.version });
    await accounts.owner("POST", `/dispatch/tasks/${task.id}/actions`, { action: "COMPLETE_DELIVERY", version: picked.version });
    // The delivery fee isn't eligible: EGP 200 of food.
    expect(await recorded(orderId)).toMatchObject({ eligibleMinor: 20_000, tokensIssued: 14 });
  });

  it("G: a new reward rate only applies to orders after it; earlier orders keep their version", async () => {
    const before = (await ingest(order("01000000006", 1, 100))).orderId;
    await saveConfig(dbHandle.db, programId, { enabled: true, config: { ...DEFAULT_CONFIG, rewardRateBp: 500 } }, owner);
    const after = (await ingest(order("01000000006", 3, 100))).orderId;
    expect(await recorded(before)).toMatchObject({ configVersion: 2, tokensIssued: 7 });
    expect(await recorded(after)).toMatchObject({ configVersion: 3, tokensIssued: 5 });
    await saveConfig(dbHandle.db, programId, { enabled: true, config: DEFAULT_CONFIG, note: "Back to 7%" }, owner);
  });
});

describe("history changes", () => {
  it("a cancelled order gives back its XP and tokens and the later days are replayed", async () => {
    const phone = "01000000007";
    const d1 = (await ingest(order(phone, 1, 200))).orderId;
    const input2 = order(phone, 2, 200);
    const d2 = (await ingest(input2)).orderId;
    const d3 = (await ingest(order(phone, 3, 200))).orderId;
    expect((await recorded(d3))!.multiplierPct).toBe(150);
    const c = await customerOf(d1);
    // Day 2 is cancelled: the free freeze now covers it, so day 3 drops to 1.25x.
    await ingest({ ...input2, state: "cancelled" });
    expect((await recorded(d2))!.reversedAt).not.toBeNull();
    expect((await recorded(d3))!.multiplierPct).toBe(125);
    const m = await member(c);
    expect(wholeXp(m.xpMilli)).toBe(200 + 250);
    expect(m.tokens).toBe(28);
    const xpRows = await dbHandle.db.select().from(schema.loyaltyXpLedger).where(eq(schema.loyaltyXpLedger.customerId, c));
    expect(xpRows.map((r) => r.kind).sort()).toEqual(["order", "order", "order", "recalc", "reverse"]);
    expect((await reconcileMember(dbHandle.db, programId, c)).ok).toBe(true);
  });

  it("a late order from an earlier day replays the streak in time order", async () => {
    const phone = "01000000008";
    const d1 = (await ingest(order(phone, 1, 200))).orderId;
    const d3 = (await ingest(order(phone, 3, 200))).orderId; // day 2 frozen: 1.25x
    expect((await recorded(d3))!.multiplierPct).toBe(125);
    await ingest(order(phone, 2, 200)); // arrives late
    expect((await recorded(d3))!.multiplierPct).toBe(150);
    const c = await customerOf(d1);
    expect((await member(c)).streak).toMatchObject({ days: 3, freezesUsed: 0 });
    expect((await reconcileMember(dbHandle.db, programId, c)).ok).toBe(true);
  });
});
