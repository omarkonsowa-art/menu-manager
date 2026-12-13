import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { programForBrand } from "../apps/api/src/loyalty-programs";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { DEFAULT_CONFIG } from "@crumb/loyalty";
import { groupLimits, menuAt, priceAt, type SnapshotProduct } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder } from "../apps/api/src/orders";
import { reconcileMember, saveConfig } from "../apps/api/src/loyalty";
import { client, seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Loyalty phase 3b: a guest spends a reserved discount reward on an online order. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let db: Db;
let api: ReturnType<typeof createApi>;
let store: ReturnType<typeof memoryStore>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let programId: string;
let dish: { product: SnapshotProduct; picks: string[]; unit: number };
const base = "/public/brands/seekh-mashwy";
const owner = { kind: "user" as const, id: "usr_owner" };

type Quote = { subtotal: number; discount: number; deliveryFee: number; total: number; deliverable: boolean; rewardMessage?: string };
type Placed = { number: string; subtotal: number; discount: number; deliveryFee: number; total: number };
type Held = { redemption: { id: string; state: string } };

const failure = (p: Promise<unknown>) => p.then(() => ({ status: 200, message: "" }), (e: { status: number; message: string }) => ({ status: e.status, message: e.message }));

beforeAll(async () => {
  dbHandle = await createLocalDb();
  db = dbHandle.db;
  const mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", signIn: { testMode: true } });
  accounts = await seedAccounts(api, db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  programId = (await programForBrand(db, seed.brandId))!;
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/loyalty`, { active: true });
  await saveConfig(db, programId, { enabled: true, config: DEFAULT_CONFIG }, owner);
  await accounts.owner("PUT", `/orders/online/${seed.branchA.id}`, { on: true });

  const snap = store.liveSnapshot(seed.branchA.id)!;
  const now = new Date();
  const offered = new Set(menuAt(snap, now).categories.flatMap((c) => c.productIds));
  const simple = Object.values(snap.products).find((p) => offered.has(p.id) && p.availability === "available" && p.optionGroups.every((g) => groupLimits(g).min === 0) && (priceAt(p, now, snap.branch.timezone ?? "Africa/Cairo").base ?? 0) > 0)!;
  expect(simple).toBeTruthy();
  dish = { product: simple, picks: [], unit: priceAt(simple, now, snap.branch.timezone ?? "Africa/Cairo").base! };
});
afterAll(() => dbHandle.close());

/** Enough of the dish for a subtotal of at least `egp`. */
const order = (egp: number, o: Record<string, unknown> = {}) => ({
  qr: seed.branchA.qrToken,
  lang: "en",
  channel: "pickup",
  customer: { name: "Salma", phone: "0122 999 0000" },
  items: [{ itemId: dish.product.id, quantity: Math.min(50, Math.ceil((egp * 100) / dish.unit)), optionIds: dish.picks }],
  ...o,
});

let ref = 0;
/** A signed-in guest with `tokens` tokens (from completed in-store orders: 7 per EGP 100). */
const guestWith = async (phone: string, egpSpent: number): Promise<{ me: ApiCall; customerId: string; token: string }> => {
  const anon = client(api);
  const start = await anon<{ testCode: string }>("POST", `${base}/sign-in`, { phone });
  const v = await anon<{ token: string; customer: { id: string } }>("POST", `${base}/sign-in/verify`, { phone, code: start.testCode });
  await ingestOrder(db, accounts.orgId, {
    source: "foodics",
    externalRef: `CK-${++ref}`,
    branchId: seed.branchA.id,
    channel: "pickup",
    state: "completed",
    placedAt: new Date().toISOString(),
    subtotal: egpSpent * 100,
    discount: 0,
    deliveryFee: 0,
    total: egpSpent * 100,
    paymentType: "card",
    customer: { name: "Guest", phone: `+2${phone}` },
    items: [{ name: "Wrap", quantity: 1, unitPrice: egpSpent * 100 }],
  }, { kind: "integration", id: "foodics" });
  return { me: client(api, v.token), customerId: v.customer.id, token: v.token };
};

const reward = (over: Record<string, unknown> = {}) =>
  accounts.owner<{ id: string }>("POST", "/loyalty/rewards", { kind: "discount", name: { en: "EGP 50 off", ar: "خصم 50 ج.م" }, description: { en: "", ar: "" }, tokens: 50, valueMinor: 5_000, costMinor: 5_000, status: "published", ...over });
let keyN = 0;
const hold = (me: ApiCall, rewardId: string) => me<Held>("POST", `${base}/me/loyalty/redemptions`, { rewardId, idempotencyKey: `checkout-key-${++keyN}` });
const redemption = async (id: string) => (await db.select().from(schema.loyaltyRedemptions).where(eq(schema.loyaltyRedemptions.id, id)))[0]!;
const tokensOf = async (customerId: string) => (await db.select().from(schema.loyaltyMembers).where(eq(schema.loyaltyMembers.customerId, customerId)))[0]!.tokens;

describe("spending a reward at checkout", () => {
  it("quotes and places an online order with the reward taken off, and spends it once", async () => {
    const { me, customerId } = await guestWith("01007770001", 1000); // 70 tokens
    const r = await reward();
    const held = await hold(me, r.id);
    expect(await tokensOf(customerId)).toBe(20);

    // Signed out, the quote explains and charges full price; the order is refused.
    const anon = client(api);
    const plain = await anon<Quote>("POST", "/public/orders/quote", order(200, { redemptionId: held.redemption.id }));
    expect(plain).toMatchObject({ discount: 0, total: plain.subtotal, rewardMessage: "Sign in to use a reward" });
    expect((await failure(anon("POST", "/public/orders", order(200, { redemptionId: held.redemption.id })))).status).toBe(401);

    const quote = await me<Quote>("POST", "/public/orders/quote", order(200, { redemptionId: held.redemption.id }));
    expect(quote.rewardMessage).toBeUndefined();
    expect(quote.discount).toBe(5_000);
    expect(quote.total).toBe(quote.subtotal - 5_000);

    const placed = await me<Placed>("POST", "/public/orders", order(200, { redemptionId: held.redemption.id }));
    expect(placed).toMatchObject({ subtotal: quote.subtotal, discount: 5_000, total: quote.subtotal - 5_000 });

    const [row] = await db.select().from(schema.coreOrders).where(eq(schema.coreOrders.externalRef, placed.number));
    expect(row).toMatchObject({ discount: 5_000, total: quote.subtotal - 5_000, customerId });
    expect(await redemption(held.redemption.id)).toMatchObject({ state: "confirmed", orderId: row!.id });
    expect(await tokensOf(customerId)).toBe(20);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);

    // The same hold can't pay for a second order.
    const again = await failure(me("POST", "/public/orders", order(200, { redemptionId: held.redemption.id })));
    expect(again).toMatchObject({ status: 409 });
    expect(again.message).toContain("This reward was already used");
  });

  it("gives the tokens back when staff cancel the order", async () => {
    const { me, customerId } = await guestWith("01007770002", 1000);
    const held = await hold(me, (await reward()).id);
    const placed = await me<Placed>("POST", "/public/orders", order(200, { redemptionId: held.redemption.id }));
    const [row] = await db.select().from(schema.coreOrders).where(eq(schema.coreOrders.externalRef, placed.number));
    await accounts.owner("POST", `/orders/${row!.id}/cancel`, {});
    expect((await redemption(held.redemption.id)).state).toBe("reversed");
    expect(await tokensOf(customerId)).toBe(70);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
  });

  it("keeps the discount when staff change the order", async () => {
    const { me } = await guestWith("01007770003", 1000);
    const held = await hold(me, (await reward()).id);
    const body = order(200, { redemptionId: held.redemption.id });
    const placed = await me<Placed>("POST", "/public/orders", body);
    const [row] = await db.select().from(schema.coreOrders).where(eq(schema.coreOrders.externalRef, placed.number));
    const changed = await accounts.owner<Placed>("PUT", `/orders/${row!.id}`, { channel: "pickup", customer: { name: "Salma", phone: "+201007770003" }, items: body.items, paymentType: "cash" });
    expect(changed.discount).toBe(5_000);
    expect(changed.total).toBe(changed.subtotal - 5_000);
  });

  it("refuses a reward the order can't use, in the guest's language", async () => {
    const { me, customerId } = await guestWith("01007770004", 2000); // 140 tokens
    const big = await hold(me, (await reward({ minOrderMinor: 1_000_000 })).id);
    const quote = await me<Quote>("POST", "/public/orders/quote", order(100, { redemptionId: big.redemption.id }));
    expect(quote.discount).toBe(0);
    expect(quote.rewardMessage).toMatch(/^Add [\d.]+ more to use this reward$/);
    const ar = await failure(me("POST", "/public/orders", order(100, { lang: "ar", redemptionId: big.redemption.id })));
    expect(ar.status).toBe(422);
    expect(ar.message).toContain("لاستخدام هذه المكافأة");

    const dessert = await hold(me, (await reward({ kind: "product", name: { en: "Free kunafa", ar: "كنافة مجانًا" } })).id);
    expect((await me<Quote>("POST", "/public/orders/quote", order(100, { redemptionId: dessert.redemption.id }))).rewardMessage).toBe("This reward is used at the restaurant, not online");

    // Someone else's hold is not found; nothing was spent by any of this.
    const other = await guestWith("01007770005", 1000);
    expect((await failure(other.me("POST", "/public/orders", order(200, { redemptionId: big.redemption.id })))).status).toBe(404);
    expect((await redemption(big.redemption.id)).state).toBe("reserved");
    expect(await tokensOf(customerId)).toBe(40);
  });

  it("refuses a hold that ran out", async () => {
    const { me } = await guestWith("01007770006", 1000);
    const held = await hold(me, (await reward()).id);
    await db.update(schema.loyaltyRedemptions).set({ reservedUntil: new Date(Date.now() - 1000) }).where(eq(schema.loyaltyRedemptions.id, held.redemption.id));
    const late = await failure(me("POST", "/public/orders", order(200, { redemptionId: held.redemption.id })));
    expect(late.status).toBe(409);
    expect(late.message).toContain("Your reward hold ran out");
    expect(await db.select().from(schema.coreOrders).where(eq(schema.coreOrders.customerId, (await redemption(held.redemption.id)).customerId))).toHaveLength(1);
  });
});
