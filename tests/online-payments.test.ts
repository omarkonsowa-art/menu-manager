import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { groupLimits, menuAt, type SnapshotProduct } from "@menu/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { hmacSha512Hex, parseIntegrations, paymobItems, paymobPhone, paymobProvider, paymobSignedString, paymobTokenSignedString, paymentsFromEnv, testProvider } from "../apps/api/src/payments";
import { client, seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Guests paying online: the order only reaches the branch once the provider confirms the money. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
const HMAC = "hmac-secret-for-tests";
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let store: ReturnType<typeof memoryStore>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let testApi: ReturnType<typeof createApi>;
let paymobApi: ReturnType<typeof createApi>;
let cashApi: ReturnType<typeof createApi>;
let dish: { product: SnapshotProduct; picks: string[] };
let ownerToken: string;
const refunds: { body: Record<string, unknown>; auth: string | null }[] = [];
const intentions: { url: string; body: Record<string, unknown>; auth: string | null }[] = [];

type Checkout = { paymentId: string; checkoutUrl: string; embed?: { provider: string; publicKey: string; clientSecret: string }; subtotal: number; deliveryFee: number; total: number };
type Status = { state: string; total: number; order: { number: string; total: number; trackToken: string | null } | null };

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  store = memoryStore();
  const base = { db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", trackBaseUrl: "http://track.local" };
  cashApi = createApi(base);
  testApi = createApi({ ...base, payments: { apiBaseUrl: "http://app.local", provider: testProvider("http://app.local") } });
  const fakeFetch = (async (url: string, init: RequestInit) => {
    if (url.endsWith("/api/acceptance/void_refund/refund")) {
      const body = JSON.parse(String(init.body)) as { amount_cents: number };
      refunds.push({ body, auth: new Headers(init.headers).get("authorization") });
      if (body.amount_cents === 1) return Response.json({ message: "Refund isn't allowed for this transaction" }, { status: 400 });
      return Response.json({ id: 880000 + refunds.length, pending: false, success: true, amount_cents: body.amount_cents });
    }
    intentions.push({ url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get("authorization") });
    return Response.json({ id: "pi_test_1", client_secret: `egy_csk_test_${intentions.length}`, intention_order_id: 900000 + intentions.length }, { status: 201 });
  }) as unknown as typeof fetch;
  paymobApi = createApi({ ...base, signIn: { testMode: true }, payments: { apiBaseUrl: "http://app.local", provider: paymobProvider({ secretKey: "sk_test", publicKey: "egy_pk_test", hmacSecret: HMAC, integrations: { card: [111], apple_pay: [222], wallet: [333] }, fetch: fakeFetch }) } });
  const accounts = await seedAccounts(cashApi, dbHandle.db, mailer);
  ownerToken = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  await accounts.owner("PUT", `/orders/online/${seed.branchA.id}`, { on: true });
  const snap = store.liveSnapshot(seed.branchA.id)!;
  const offered = new Set(menuAt(snap, new Date()).categories.flatMap((c) => c.productIds));
  const product = Object.values(snap.products).find((p) => offered.has(p.id) && p.availability === "available")!;
  dish = { product, picks: product.optionGroups.flatMap((g) => g.options.filter((o) => o.availability !== "sold_out").slice(0, groupLimits(g).min).map((o) => o.id)) };
});
afterAll(() => dbHandle.close());

let phone = 100;
const order = (o: Record<string, unknown> = {}) => ({
  qr: seed.branchA.qrToken,
  lang: "en",
  channel: "pickup",
  customer: { name: "Salma Adel", phone: `0122 333 ${4000 + phone++}` },
  items: [{ itemId: dish.product.id, quantity: 2, optionIds: dish.picks }],
  payment: "online",
  ...o,
});

const onlineOrders = async () => (await dbHandle.db.select().from(schema.coreOrders).where(eq(schema.coreOrders.source, "crumb_online"))).length;

describe("Paying online with the test checkout", () => {
  let guest: ApiCall;
  beforeAll(() => {
    guest = client(testApi);
  });

  it("is offered only when a provider is set up", async () => {
    expect(await guest<{ payOnline: boolean; payMethods: string[] }>("POST", "/public/orders/quote", order())).toMatchObject({ payOnline: true, payMethods: ["card", "apple_pay", "wallet"] });
    expect((await client(paymobApi)<{ payMethods: string[] }>("POST", "/public/orders/quote", order())).payMethods).toEqual(["card", "apple_pay", "wallet"]);
    expect((await client(cashApi)<{ payOnline?: boolean }>("POST", "/public/orders/quote", order())).payOnline).toBeUndefined();
    expect(await status(client(cashApi)("POST", "/public/orders", order()))).toBe(400);
  });

  it("opens a checkout without ordering anything yet", async () => {
    const before = await onlineOrders();
    const res = await testApi.request("/api/public/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(order()) });
    expect(res.status).toBe(202);
    const c = (await res.json()) as Checkout;
    expect(c.checkoutUrl).toBe(`http://app.local/api/public/payments/test/${c.paymentId}`);
    expect(c.embed).toBeUndefined();
    expect(c.total).toBeGreaterThan(0);
    expect(await onlineOrders()).toBe(before);
    expect(await guest<Status>("GET", `/public/payments/${c.paymentId}`)).toMatchObject({ state: "pending", total: c.total, order: null });

    const page = await testApi.request(`/api/public/payments/test/${c.paymentId}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("No money is taken");
  });

  it("records the order once paid, once, as paid online", async () => {
    const c = await guest<Checkout>("POST", "/public/orders", order());
    const before = await onlineOrders();
    const pay = () => testApi.request(`/api/public/payments/test/${c.paymentId}`, { method: "POST", body: new URLSearchParams({ result: "paid" }) });
    const res = await pay();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`http://menu.local/m/${seed.branchA.qrToken}?payment=${c.paymentId}`);
    await pay();
    expect(await onlineOrders()).toBe(before + 1);

    const s = await guest<Status>("GET", `/public/payments/${c.paymentId}`);
    expect(s.state).toBe("paid");
    expect(s.order!.number).toMatch(/^O-\d{6}-\d+$/);
    expect(s.order!.total).toBe(c.total);
    const [o] = await dbHandle.db.select().from(schema.coreOrders).where(and(eq(schema.coreOrders.source, "crumb_online"), eq(schema.coreOrders.externalRef, s.order!.number)));
    expect(o!.paymentType).toBe("online");
    const [p] = await dbHandle.db.select().from(schema.corePayments).where(eq(schema.corePayments.id, c.paymentId));
    expect(p).toMatchObject({ state: "paid", orderId: o!.id, method: "test" });
  });

  it("orders nothing when the payment is declined, and lets the guest pay again", async () => {
    const c = await guest<Checkout>("POST", "/public/orders", order());
    const before = await onlineOrders();
    await testApi.request(`/api/public/payments/test/${c.paymentId}`, { method: "POST", body: new URLSearchParams({ result: "failed" }) });
    expect((await guest<Status>("GET", `/public/payments/${c.paymentId}`)).state).toBe("failed");
    expect(await onlineOrders()).toBe(before);
    await testApi.request(`/api/public/payments/test/${c.paymentId}`, { method: "POST", body: new URLSearchParams({ result: "paid" }) });
    expect((await guest<Status>("GET", `/public/payments/${c.paymentId}`)).state).toBe("paid");
    expect(await onlineOrders()).toBe(before + 1);
  });

  it("sends the app back to the app", async () => {
    const c = await guest<Checkout>("POST", "/public/orders", order({ returnTo: "app" }));
    const res = await testApi.request(`/api/public/payments/test/${c.paymentId}`, { method: "POST", body: new URLSearchParams({ result: "paid" }) });
    expect(res.headers.get("location")).toBe(`mabroom://payment?id=${c.paymentId}`);
  });

  it("limits how many checkouts one phone opens", async () => {
    const same = order({ customer: { name: "Busy", phone: "0100 777 8888" } });
    const results: number[] = [];
    for (let i = 0; i < 7; i++) results.push(await status(guest("POST", "/public/orders", same)));
    expect(results.slice(0, 6).every((s) => s === 200)).toBe(true);
    expect(results[6]).toBe(429);
  });

  it("refuses unknown payments and keeps the test page off other providers", async () => {
    expect(await status(guest("GET", "/public/payments/pay_nothere12345678"))).toBe(404);
    expect((await paymobApi.request("/api/public/payments/test/pay_x")).status).toBe(404);
    expect((await testApi.request("/api/public/payments/test/callback", { method: "POST" })).status).toBe(404);
  });
});

describe("Paying online with Paymob", () => {
  let guest: ApiCall;
  beforeAll(() => {
    guest = client(paymobApi);
  });

  /** A transaction callback as Paymob sends it, signed with our HMAC secret unless told otherwise. */
  const callback = async (o: { orderId: number; merchantRef?: string; amount: number; success: boolean; secret?: string; type?: string }) => {
    const obj = {
      id: 5550000 + o.orderId,
      pending: false,
      amount_cents: o.amount,
      success: o.success,
      is_auth: false,
      is_capture: false,
      is_standalone_payment: true,
      is_voided: false,
      is_refunded: false,
      is_3d_secure: true,
      integration_id: 111,
      has_parent_transaction: false,
      order: { id: o.orderId, merchant_order_id: o.merchantRef ?? null },
      created_at: "2026-12-14T13:00:00.000000",
      currency: "EGP",
      source_data: { pan: "2346", type: o.type ?? "card", sub_type: "MasterCard" },
      error_occured: false,
      owner: 4242,
      data: { message: o.success ? "Approved" : "Do not honour" },
    };
    const hmac = await hmacSha512Hex(o.secret ?? HMAC, paymobSignedString(obj));
    return paymobApi.request(`/api/public/payments/paymob/callback?hmac=${hmac}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "TRANSACTION", obj }) });
  };

  it("opens Paymob's unified checkout for the order's total", async () => {
    const c = await guest<Checkout>("POST", "/public/orders", order());
    const sent = intentions.at(-1)!;
    expect(sent.url).toBe("https://accept.paymob.com/v1/intention/");
    expect(sent.auth).toBe("Token sk_test");
    expect(sent.body).toMatchObject({ amount: c.total, currency: "EGP", payment_methods: [111], special_reference: c.paymentId, notification_url: "http://app.local/api/public/payments/paymob/callback" });
    // Line totals that add up to the amount however Paymob counts quantity.
    const items = sent.body.items as { amount: number; quantity: number }[];
    expect(items.every((i) => i.quantity === 1)).toBe(true);
    expect(items.reduce((n, i) => n + i.amount, 0)).toBe(c.total);
    // Billing data in the shape Paymob checks: international phone, a real email, 3-letter country.
    expect(sent.body.billing_data).toMatchObject({ phone_number: expect.stringMatching(/^\+20\d+$/), email: "no-reply@crumblabs.app", country: "EGY" });
    expect(c.checkoutUrl).toBe(`https://eg.checkout.paymob.com/?publicKey=egy_pk_test&clientSecret=egy_csk_test_${intentions.length}`);
    // Our own checkout embeds Paymob's fields with these instead of sending the guest away.
    expect(c.embed).toEqual({ provider: "paymob", publicKey: "egy_pk_test", clientSecret: `egy_csk_test_${intentions.length}` });
  });

  it("offers only the way the guest picked, embedded for card and Apple Pay, on Paymob's page for wallets", async () => {
    await guest<Checkout>("POST", "/public/orders", order({ method: "apple_pay" }));
    expect(intentions.at(-1)!.body.payment_methods).toEqual([222]);
    const wallet = await guest<Checkout>("POST", "/public/orders", order({ method: "wallet" }));
    expect(intentions.at(-1)!.body.payment_methods).toEqual([333]);
    expect(wallet.embed).toBeUndefined();
    expect(wallet.checkoutUrl).toContain("https://eg.checkout.paymob.com/");
    expect(await status(guest("POST", "/public/orders", order({ method: "valu" })))).toBe(400);
    expect(await status(guest("POST", "/public/orders", order({ method: "bitcoin" })))).toBe(400);
  });

  it("records the order when Paymob's signed callback says paid, and ignores forged ones", async () => {
    const c = await guest<Checkout>("POST", "/public/orders", order());
    const ref = 900000 + intentions.length;
    const before = await onlineOrders();
    expect((await callback({ orderId: ref, amount: c.total, success: true, secret: "wrong" })).status).toBe(401);
    expect((await paymobApi.request(`/api/public/payments/paymob/callback`, { method: "POST", body: "{}" })).status).toBe(401);
    expect(await onlineOrders()).toBe(before);

    expect((await callback({ orderId: ref, amount: c.total, success: true, type: "apple_pay" })).status).toBe(200);
    expect((await callback({ orderId: ref, amount: c.total, success: true })).status).toBe(200);
    expect(await onlineOrders()).toBe(before + 1);
    const [p] = await dbHandle.db.select().from(schema.corePayments).where(eq(schema.corePayments.id, c.paymentId));
    expect(p).toMatchObject({ state: "paid", method: "apple_pay", transactionRef: String(5550000 + ref), providerRef: String(ref) });
  });

  it("acknowledges a genuine saved-card token callback and refuses a forged one", async () => {
    const obj = { id: 15978654, token: "3f22ce8a", masked_pan: "xxxx-xxxx-xxxx-2346", merchant_id: 1053928, card_subtype: "MasterCard", created_at: "2026-08-24T13:28:31.015314", email: "no-reply@crumblabs.app", order_id: "593881581" };
    const send = async (secret: string) =>
      paymobApi.request(`/api/public/payments/paymob/callback?hmac=${await hmacSha512Hex(secret, paymobTokenSignedString(obj))}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "TOKEN", obj }) });
    expect(paymobTokenSignedString(obj)).toBe("MasterCard2026-08-24T13:28:31.015314no-reply@crumblabs.app15978654xxxx-xxxx-xxxx-234610539285938815813f22ce8a");
    expect((await send(HMAC)).status).toBe(200);
    expect((await send("wrong")).status).toBe(401);
  });

  it("sends Paymob lines that add up, a phone it reads, and one line when a reward is off", () => {
    expect(paymobItems([{ name: "Brisket", amount: 500, quantity: 2 }, { name: "Delivery", amount: 300, quantity: 1 }], 1300)).toEqual([
      { name: "2× Brisket", amount: 1000, quantity: 1 },
      { name: "Delivery", amount: 300, quantity: 1 },
    ]);
    expect(paymobItems([{ name: "Brisket", amount: 1000, quantity: 1 }, { name: "Reward", amount: -200, quantity: 1 }], 800)).toEqual([{ name: "Order", amount: 800, quantity: 1 }]);
    expect(paymobPhone("010 1234 5678")).toBe("+201012345678");
    expect(paymobPhone("+20 101 234 5678")).toBe("+201012345678");
  });

  it("finds the payment by our own reference too, and marks declines failed", async () => {
    const c = await guest<Checkout>("POST", "/public/orders", order());
    await callback({ orderId: 1, merchantRef: c.paymentId, amount: c.total, success: false });
    const [p] = await dbHandle.db.select().from(schema.corePayments).where(eq(schema.corePayments.id, c.paymentId));
    expect(p).toMatchObject({ state: "failed", failureReason: "Do not honour" });
  });

  it("never accepts a payment for a different amount", async () => {
    const c = await guest<Checkout>("POST", "/public/orders", order());
    const before = await onlineOrders();
    await callback({ orderId: 900000 + intentions.length, amount: c.total - 100, success: true });
    expect(await onlineOrders()).toBe(before);
    const [p] = await dbHandle.db.select().from(schema.corePayments).where(eq(schema.corePayments.id, c.paymentId));
    expect(p!.state).toBe("failed");
    expect(p!.failureReason).toContain("refund");
  });

  it("is on only once every Paymob secret is set, and the test page only on staging", () => {
    const full = { PAYMOB_SECRET_KEY: "s", PAYMOB_PUBLIC_KEY: "p", PAYMOB_HMAC_SECRET: "h", PAYMOB_INTEGRATION_IDS: "card:1, apple_pay:2,wallet:3, 4, valu:9" };
    expect(paymentsFromEnv(full, "https://admin.x", false)?.provider.name).toBe("paymob");
    expect(paymentsFromEnv(full, "https://admin.x", false)?.provider.methods).toEqual(["card", "apple_pay", "wallet"]);
    expect(parseIntegrations(full.PAYMOB_INTEGRATION_IDS)).toEqual({ card: [1, 4], apple_pay: [2], wallet: [3] });
    expect(paymentsFromEnv({ ...full, PAYMOB_INTEGRATION_IDS: "" }, "https://admin.x", false)).toBeUndefined();
    expect(paymentsFromEnv({}, "https://admin.x", true)?.provider.name).toBe("test");
  });
});

describe("Saved cards and refunds (Paymob)", () => {
  const slug = "seekh-mashwy";
  let guest: ApiCall;
  let app: ApiCall;
  let owner: ApiCall;
  beforeAll(async () => {
    guest = client(paymobApi);
    const phone = "01001112233";
    const start = await guest<{ testCode: string }>("POST", `/public/brands/${slug}/sign-in`, { phone });
    const v = await guest<{ token: string }>("POST", `/public/brands/${slug}/sign-in/verify`, { phone, code: start.testCode });
    app = client(paymobApi, v.token);
    owner = client(paymobApi, ownerToken);
  });

  const signedCallback = async (type: "TOKEN" | "TRANSACTION", obj: Record<string, unknown>) => {
    const hmac = await hmacSha512Hex(HMAC, type === "TOKEN" ? paymobTokenSignedString(obj) : paymobSignedString(obj));
    return paymobApi.request(`/api/public/payments/paymob/callback?hmac=${hmac}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type, obj }) });
  };
  const txn = (o: { id: number; orderId: number; amount: number; refund?: boolean; refunded?: boolean }) => ({
    id: o.id,
    pending: false,
    amount_cents: o.amount,
    success: true,
    is_auth: false,
    is_capture: false,
    is_standalone_payment: !o.refund,
    is_voided: false,
    is_refunded: o.refunded ?? false,
    is_refund: o.refund ?? false,
    is_3d_secure: true,
    integration_id: 111,
    has_parent_transaction: o.refund ?? false,
    order: { id: o.orderId, merchant_order_id: null },
    created_at: "2026-12-16T10:00:00.000000",
    currency: "EGP",
    source_data: { pan: "2346", type: "card", sub_type: "MasterCard" },
    error_occured: false,
    owner: 4242,
    data: { message: "Approved" },
  });
  const tokenObj = (orderId: number, token: string) => ({ id: 15978654, token, masked_pan: "xxxx-xxxx-xxxx-2346", merchant_id: 1053928, card_subtype: "MasterCard", created_at: "2026-12-16T10:00:00.000000", email: "x@y.z", order_id: String(orderId), expiry_month: "01", expiry_year: "39" });

  /** Pays an order as the signed-in guest; returns the payment and Paymob's order id. */
  const paid = async (o: Record<string, unknown> = {}) => {
    const c = await app<Checkout>("POST", "/public/orders", order(o));
    const ref = 900000 + intentions.length;
    await signedCallback("TRANSACTION", txn({ id: 7770000 + ref, orderId: ref, amount: c.total }));
    return { c, ref };
  };

  it("keeps a card saved by a signed-in guest, gives each account its own email, and pays with it next time", async () => {
    const { ref } = await paid();
    const billing = intentions.at(-1)!.body.billing_data as { email: string };
    expect(billing.email).toMatch(/^no-reply\+[a-z]+_[a-z0-9]+@crumblabs\.app$/);
    expect((await signedCallback("TOKEN", tokenObj(ref, "tok_abc"))).status).toBe(200);
    // Sent twice: still one card.
    await signedCallback("TOKEN", tokenObj(ref, "tok_abc"));
    const { cards } = await app<{ cards: { id: string; brand: string; last4: string; expMonth: number; expYear: number; lastUsedAt: string | null }[] }>("GET", `/public/brands/${slug}/me/cards`);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ brand: "MasterCard", last4: "2346", expMonth: 1, expYear: 2039, lastUsedAt: null });
    expect(JSON.stringify(cards)).not.toContain("tok_abc");

    await paid({ cardId: cards[0]!.id });
    expect(intentions.at(-1)!.body.card_tokens).toEqual(["tok_abc"]);
    const after = await app<{ cards: { lastUsedAt: string | null }[] }>("GET", `/public/brands/${slug}/me/cards`);
    expect(after.cards[0]!.lastUsedAt).not.toBeNull();
  });

  it("keeps no card for a guest who wasn't signed in, and lets no one pay with another's card", async () => {
    const c = await guest<Checkout>("POST", "/public/orders", order());
    const ref = 900000 + intentions.length;
    expect(intentions.at(-1)!.body.billing_data).toMatchObject({ email: "no-reply@crumblabs.app" });
    expect(await (await signedCallback("TOKEN", tokenObj(ref, "tok_anon"))).json()).toMatchObject({ saved: false });
    expect(c.total).toBeGreaterThan(0);
    const { cards } = await app<{ cards: { id: string }[] }>("GET", `/public/brands/${slug}/me/cards`);
    expect(await status(guest("POST", "/public/orders", order({ cardId: cards[0]!.id })))).toBe(401);
    expect(await status(app("POST", "/public/orders", order({ cardId: "card_nothere" })))).toBe(404);
    expect(await status(guest("GET", `/public/brands/${slug}/me/cards`))).toBe(401);
  });

  it("takes a card off the account", async () => {
    const { cards } = await app<{ cards: { id: string }[] }>("GET", `/public/brands/${slug}/me/cards`);
    await app("DELETE", `/public/brands/${slug}/me/cards/${cards[0]!.id}`);
    expect((await app<{ cards: unknown[] }>("GET", `/public/brands/${slug}/me/cards`)).cards).toEqual([]);
    expect(await status(app("DELETE", `/public/brands/${slug}/me/cards/${cards[0]!.id}`))).toBe(404);
    expect(await status(app("POST", "/public/orders", order({ cardId: cards[0]!.id })))).toBe(404);
  });

  it("lets staff with orders.refund give money back, in part and then the rest, through Paymob", async () => {
    const { c } = await paid();
    const [pay] = await dbHandle.db.select().from(schema.corePayments).where(eq(schema.corePayments.id, c.paymentId));
    const orderId = pay!.orderId!;
    expect(await owner<{ payment: { state: string; amount: number; refunded: number }; refundable: number }>("GET", `/orders/${orderId}/payment`)).toMatchObject({ payment: { state: "paid", amount: c.total, refunded: 0 }, refundable: c.total });

    const part = await owner<{ payment: { state: string; refunded: number; refunds: { amount: number; reason: string }[] }; refundable: number }>("POST", `/orders/${orderId}/refund`, { amount: 100, reason: "Missing drink" });
    expect(refunds.at(-1)).toMatchObject({ auth: "Token sk_test", body: { transaction_id: pay!.transactionRef, amount_cents: 100 } });
    expect(part).toMatchObject({ payment: { state: "paid", refunded: 100, refunds: [{ amount: 100, reason: "Missing drink" }] }, refundable: c.total - 100 });

    // Paymob then calls back for the refund we made: not counted twice.
    await signedCallback("TRANSACTION", txn({ id: 880000 + refunds.length, orderId: Number(pay!.providerRef), amount: 100, refund: true }));
    // ...and sends the original again, marked refunded: it never pays anything twice.
    await signedCallback("TRANSACTION", txn({ id: Number(pay!.transactionRef), orderId: Number(pay!.providerRef), amount: c.total, refunded: true }));
    expect((await owner<{ payment: { refunded: number } }>("GET", `/orders/${orderId}/payment`)).payment.refunded).toBe(100);

    expect(await status(owner("POST", `/orders/${orderId}/refund`, { amount: c.total }))).toBe(400);
    const rest = await owner<{ payment: { state: string; refunded: number }; refundable: number }>("POST", `/orders/${orderId}/refund`, {});
    expect(rest).toMatchObject({ payment: { state: "refunded", refunded: c.total }, refundable: 0 });
    expect(await status(owner("POST", `/orders/${orderId}/refund`, {}))).toBe(409);
  });

  it("records refunds made in Paymob's dashboard, and says why Paymob refused one", async () => {
    const { c, ref } = await paid();
    const [pay] = await dbHandle.db.select().from(schema.corePayments).where(eq(schema.corePayments.id, c.paymentId));
    await signedCallback("TRANSACTION", txn({ id: 6660001, orderId: ref, amount: c.total, refund: true }));
    const [after] = await dbHandle.db.select().from(schema.corePayments).where(eq(schema.corePayments.id, c.paymentId));
    expect(after).toMatchObject({ state: "refunded", refunded: c.total });
    expect(after!.refunds[0]).toMatchObject({ ref: "6660001", by: null });

    const other = await paid();
    const [p2] = await dbHandle.db.select().from(schema.corePayments).where(eq(schema.corePayments.id, other.c.paymentId));
    const res = await paymobApi.request(`/api/orders/${p2!.orderId}/refund`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ amount: 1 }) });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain("Refund isn't allowed");
    expect((await owner<{ payment: { refunded: number } }>("GET", `/orders/${p2!.orderId}/payment`)).payment.refunded).toBe(0);
    expect(pay!.state).toBe("paid");
  });

  it("is an Owner's right to start with, not other starter roles'", async () => {
    const { STARTER_ROLES } = await import("../apps/api/src/auth/capabilities");
    expect(STARTER_ROLES.find((r) => r.key === "owner")!.capabilities).toContain("orders.refund");
    expect(STARTER_ROLES.filter((r) => r.key !== "owner" && r.capabilities.includes("orders.refund" as never))).toEqual([]);
    expect(await status(client(paymobApi)("POST", "/orders/ord_x/refund", {}))).toBe(401);
  });
});
