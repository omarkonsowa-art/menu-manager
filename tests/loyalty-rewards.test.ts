import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { programForBrand } from "../apps/api/src/loyalty-programs";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { DEFAULT_CONFIG, wholeXp } from "@crumb/loyalty";
import { schema, type Db } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { reconcileMember, saveConfig } from "../apps/api/src/loyalty";
import { adjustMember, confirmRedemption, reserveReward, runLoyaltySweep, settleWallet } from "../apps/api/src/loyalty-rewards";
import { client, seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Loyalty's marketplace and wallet: rewards, reservations earliest-expiring first, expiry and adjustments. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let db: Db;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let programId: string;
const base = "/public/brands/seekh-mashwy";
const owner = { kind: "user" as const, id: "usr_owner" };
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);
const tx = <T>(fn: (t: Db) => Promise<T>) => db.transaction((t) => fn(t as unknown as Db));

beforeAll(async () => {
  dbHandle = await createLocalDb();
  db = dbHandle.db;
  const mailer = new MemoryMailer();
  api = createApi({ db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", signIn: { testMode: true } });
  accounts = await seedAccounts(api, db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  programId = (await programForBrand(db, seed.brandId))!;
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/loyalty`, { active: true });
  await saveConfig(db, programId, { enabled: true, config: DEFAULT_CONFIG }, owner);
});
afterAll(() => dbHandle.close());

let ref = 0;
const order = (phone: string, egp: number, at: string, over: Partial<OrderInput> = {}): OrderInput => ({
  source: "foodics",
  externalRef: `RW-${++ref}`,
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

const signIn = async (phone: string): Promise<{ me: ApiCall; customerId: string }> => {
  const guest = client(api);
  const start = await guest<{ testCode: string }>("POST", `${base}/sign-in`, { phone });
  const v = await guest<{ token: string; customer: { id: string } }>("POST", `${base}/sign-in/verify`, { phone, code: start.testCode });
  return { me: client(api, v.token), customerId: v.customer.id };
};
const member = async (customerId: string) => (await db.select().from(schema.loyaltyMembers).where(eq(schema.loyaltyMembers.customerId, customerId)))[0]!;

type Reward = { id: string; tokens: number; status: string };
const reward = (over: Record<string, unknown> = {}) =>
  accounts.owner<Reward>("POST", "/loyalty/rewards", { kind: "discount", name: { en: "EGP 100 off", ar: "خصم 100 ج.م" }, description: { en: "", ar: "" }, tokens: 100, valueMinor: 10_000, costMinor: 10_000, status: "published", ...over });

describe("marketplace", () => {
  it("lets owners make rewards and shows guests only the live ones", async () => {
    expect(await status(accounts.owner("POST", "/loyalty/rewards", { kind: "discount", name: { en: "x" }, tokens: 5, valueMinor: 100 }))).toBe(400);
    const draft = await reward({ name: { en: "Draft", ar: "مسودة" }, status: "draft" });
    expect(draft.status).toBe("draft");
    const { me } = await signIn("01005550001");
    const shown = await me<{ rewards: { id: string }[] }>("GET", `${base}/me/loyalty/rewards`);
    expect(shown.rewards.map((r) => r.id)).not.toContain(draft.id);
    const published = await accounts.owner<Reward>("PUT", `/loyalty/rewards/${draft.id}`, { kind: "discount", name: { en: "Now live", ar: "متاحة" }, description: { en: "", ar: "" }, tokens: 30, valueMinor: 3000, status: "published" });
    expect(published.status).toBe("published");
    expect((await me<{ rewards: { id: string; blocked: string | null }[] }>("GET", `${base}/me/loyalty/rewards`)).rewards).toContainEqual(expect.objectContaining({ id: draft.id, blocked: "tokens" }));
  });
});

describe("redeeming", () => {
  it("I: redeeming 100 tokens takes 100 off the wallet and leaves XP, level, rank and streak alone", async () => {
    const phone = "01005550002";
    const { me, customerId } = await signIn(phone);
    await ingest(order(`+2${phone}`, 1500, new Date().toISOString())); // 15 milestones: 105 tokens
    const before = await me<{ level: { xp: number; level: number }; rank: { key: string }; streak: unknown; tokens: { available: number } }>("GET", `${base}/me/loyalty`);
    expect(before.tokens.available).toBe(105);
    const r = await reward();

    const key = "test-i-key-0001";
    const held = await me<{ redemption: { id: string; state: string; code: string; tokens: number } }>("POST", `${base}/me/loyalty/redemptions`, { rewardId: r.id, idempotencyKey: key });
    expect(held.redemption).toMatchObject({ state: "reserved", tokens: 100 });
    // A retried request doesn't hold the tokens twice.
    const again = await me<{ redemption: { id: string } }>("POST", `${base}/me/loyalty/redemptions`, { rewardId: r.id, idempotencyKey: key });
    expect(again.redemption.id).toBe(held.redemption.id);

    const during = await me<typeof before & { tokens: { reserved: number } }>("GET", `${base}/me/loyalty`);
    expect(during.tokens).toMatchObject({ available: 5, reserved: 100 });

    // Staff find it by its code and confirm it at the till.
    const found = await accounts.owner<{ redemption: { id: string } }>("GET", `/loyalty/redemptions/by-code/${held.redemption.code.toLowerCase()}`);
    expect(found.redemption.id).toBe(held.redemption.id);
    await accounts.owner("POST", `/loyalty/redemptions/${held.redemption.id}/confirm`, {});
    await accounts.owner("POST", `/loyalty/redemptions/${held.redemption.id}/fulfill`, {});

    const after = await me<typeof during>("GET", `${base}/me/loyalty`);
    expect(after.tokens).toMatchObject({ available: 5, reserved: 0 });
    expect(after.level).toEqual(before.level);
    expect(after.rank.key).toBe(before.rank.key);
    expect(after.streak).toEqual(before.streak);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
    // A used reward can't be cancelled by the guest.
    expect(await status(me("POST", `${base}/me/loyalty/redemptions/${held.redemption.id}/cancel`))).toBe(409);
  });

  it("refuses a reward the guest can't afford, and lets only one of two racing reservations through", async () => {
    const phone = "01005550003";
    const { me, customerId } = await signIn(phone);
    await ingest(order(`+2${phone}`, 1500, new Date().toISOString()));
    const r = await reward({ tokens: 60, valueMinor: 6000 });
    expect(await status(me("POST", `${base}/me/loyalty/redemptions`, { rewardId: (await reward({ tokens: 500 })).id, idempotencyKey: "too-dear-0001" }))).toBe(409);
    const results = await Promise.all([1, 2].map((n) => status(me("POST", `${base}/me/loyalty/redemptions`, { rewardId: r.id, idempotencyKey: `race-key-000${n}` }))));
    expect(results.sort()).toEqual([200, 409]);
    expect((await member(customerId)).tokens).toBe(45);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
  });

  it("gives tokens back when the guest cancels or checkout runs out of time", async () => {
    const phone = "01005550004";
    const { me, customerId } = await signIn(phone);
    await ingest(order(`+2${phone}`, 1000, new Date().toISOString())); // 70 tokens
    const r = await reward({ tokens: 30, valueMinor: 3000 });
    const a = await me<{ redemption: { id: string } }>("POST", `${base}/me/loyalty/redemptions`, { rewardId: r.id, idempotencyKey: "cancel-key-001" });
    expect((await member(customerId)).tokens).toBe(40);
    const cancelled = await me<{ redemption: { state: string } }>("POST", `${base}/me/loyalty/redemptions/${a.redemption.id}/cancel`);
    expect(cancelled.redemption.state).toBe("cancelled");
    expect((await member(customerId)).tokens).toBe(70);

    const now = new Date();
    const b = await tx((t) => reserveReward(t, programId, customerId, r.id, "stale-key-0001", now));
    expect((await member(customerId)).tokens).toBe(40);
    const later = new Date(now.getTime() + 16 * 60_000);
    expect((await tx((t) => confirmRedemption(t, programId, b.id, {}, later))).state).toBe("expired");
    const [row] = await db.select().from(schema.loyaltyRedemptions).where(eq(schema.loyaltyRedemptions.id, b.id));
    expect(row!.state).toBe("expired");
    expect((await member(customerId)).tokens).toBe(70);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
  });

  it("spends the earliest-expiring tokens first, and gives back a reward spent on a cancelled order", async () => {
    const phone = "01005550005";
    const { customerId } = await signIn(phone);
    const t0 = new Date("2026-06-01T12:00:00Z");
    await ingest(order(`+2${phone}`, 1000, t0.toISOString())); // 70 tokens, lot issued "now" by the engine
    const [orderLot] = await db.select().from(schema.loyaltyTokenLots).where(eq(schema.loyaltyTokenLots.customerId, customerId));
    // A goodwill lot issued a year later expires later than the order's lot.
    await tx((t) => adjustMember(t, programId, customerId, { tokens: 20, xp: 0, reason: "goodwill", note: "Late order" }, owner, new Date(orderLot!.issuedAt.getTime() + 30 * 86_400_000)));
    const r = await reward({ tokens: 80, valueMinor: 8000 });
    const held = await tx((t) => reserveReward(t, programId, customerId, r.id, "fefo-key-0001"));
    expect(held.lots[0]).toEqual({ lotId: orderLot!.id, tokens: 70 });
    expect(held.lots[1]!.tokens).toBe(10);

    const { orderId } = await ingest(order(`+2${phone}`, 200, new Date().toISOString(), { externalRef: "RW-PAID-WITH-TOKENS" }));
    await tx((t) => confirmRedemption(t, programId, held.id, { orderId }));
    await ingest({ ...order(`+2${phone}`, 200, new Date().toISOString()), externalRef: "RW-PAID-WITH-TOKENS", state: "cancelled" });
    const [row] = await db.select().from(schema.loyaltyRedemptions).where(eq(schema.loyaltyRedemptions.id, held.id));
    expect(row!.state).toBe("reversed");
    expect((await member(customerId)).tokens).toBe(90);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
  });

  it("keeps per-guest limits, levels and stock", async () => {
    const phone = "01005550006";
    const { me, customerId } = await signIn(phone);
    await ingest(order(`+2${phone}`, 3000, new Date().toISOString())); // 210 tokens, 3,000 XP = level 4
    const once = await reward({ tokens: 10, valueMinor: 1000, perGuestLimit: 1 });
    await me("POST", `${base}/me/loyalty/redemptions`, { rewardId: once.id, idempotencyKey: "limit-key-001" });
    expect(await status(me("POST", `${base}/me/loyalty/redemptions`, { rewardId: once.id, idempotencyKey: "limit-key-002" }))).toBe(409);
    const vip = await reward({ tokens: 10, valueMinor: 1000, minLevel: 31 });
    expect(await status(me("POST", `${base}/me/loyalty/redemptions`, { rewardId: vip.id, idempotencyKey: "level-key-001" }))).toBe(403);
    const last = await reward({ tokens: 10, valueMinor: 1000, stock: 1 });
    await me("POST", `${base}/me/loyalty/redemptions`, { rewardId: last.id, idempotencyKey: "stock-key-001" });
    expect(await status(me("POST", `${base}/me/loyalty/redemptions`, { rewardId: last.id, idempotencyKey: "stock-key-002" }))).toBe(404);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
  });
});

describe("expiry and adjustments", () => {
  it("expires tokens after 12 months without touching XP", async () => {
    const phone = "01005550007";
    const { customerId } = await signIn(phone);
    await ingest(order(`+2${phone}`, 1000, new Date().toISOString()));
    const xp = (await member(customerId)).xpMilli;
    const inAYear = new Date(Date.now() + 366 * 86_400_000);
    expect((await runLoyaltySweep(db, inAYear)).wallets).toBeGreaterThan(0);
    const m = await member(customerId);
    expect(m.tokens).toBe(0);
    expect(m.xpMilli).toBe(xp);
    const rows = await db.select().from(schema.loyaltyTokenLedger).where(and(eq(schema.loyaltyTokenLedger.customerId, customerId), eq(schema.loyaltyTokenLedger.kind, "expire")));
    expect(rows.map((r) => r.tokens)).toEqual([-70]);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
  });

  it("corrects tokens and XP only with a reason, and keeps the correction through later replays", async () => {
    const phone = "01005550008";
    const { customerId } = await signIn(phone);
    await ingest(order(`+2${phone}`, 500, new Date(Date.now() - 86_400_000).toISOString()));
    const path = `/customers/${customerId}/loyalty/adjustments`;
    expect(await status(accounts.owner("POST", path, { tokens: 10, xp: 0, reason: "goodwill", note: "" }))).toBe(400);
    expect(await status(accounts.owner("POST", path, { tokens: 10, xp: 0, reason: "because", note: "x" }))).toBe(400);
    expect(await status(accounts.owner("POST", path, { tokens: -500, xp: 0, reason: "correction", note: "Too many" }))).toBe(409);
    const s = await accounts.owner<{ level: { xp: number }; tokens: { available: number } }>("POST", path, { tokens: 15, xp: 1000, reason: "complaint", note: "Cold food on order 12" });
    expect(s.tokens.available).toBe(35 + 15);
    expect(s.level.xp).toBe(500 + 1000);
    // A later order replays the guest's history; the correction stays.
    await ingest(order(`+2${phone}`, 200, new Date().toISOString()));
    expect(wholeXp((await member(customerId)).xpMilli)).toBe(1500 + 250);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
    await tx((t) => settleWallet(t, programId, customerId));
  });
});
