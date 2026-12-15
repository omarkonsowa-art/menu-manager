import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { keys, type MenuSnapshot } from "@menu/core";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { orderable, orderItems } from "../apps/guest/src/checkout";
import { startGuest } from "../scripts/local-env";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";

/**
 * Guest online ordering (Crumb Delivery, Milestone 2): a branch that takes online orders gets a
 * checkout on its menu, loaded only when tapped, and the guest worker hands orders to the API.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let guest: Awaited<ReturnType<typeof startGuest>>;
let plain: Awaited<ReturnType<typeof startGuest>>;
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
const seen: { url: string; body: Record<string, unknown>; ip: string | null }[] = [];
const paymentAsks: string[] = [];

const page = async (token: string, lang = "en") => (await guest.mf.dispatchFetch(`http://menu.local/m/${token}`, { headers: { "accept-language": lang } })).text();
const meta = (html: string) => JSON.parse(html.match(/<script type="application\/json" id="menu-meta">([^<]+)<\/script>/)![1]!) as { checkout?: [string, string, string] };
const send = (g: typeof guest, token: string, body: unknown, path = "order") =>
  g.mf.dispatchFetch(`http://menu.local/m/${token}/${path}`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify(body) });
const sample = { channel: "delivery", customer: { name: "Mona", phone: "01001234567" }, address: { text: "12 Tahrir St" }, items: [{ itemId: "p1", quantity: 2, optionIds: [] }], paymentType: "cash" };

beforeAll(async () => {
  guest = await startGuest({
    ordering: {
      limit: 3,
      api: async (req) => {
        const path = new URL(req.url).pathname;
        if (path.startsWith("/api/public/payments/")) {
          paymentAsks.push(req.url);
          return Response.json({ state: "paid", total: 1000, order: { number: "O-261214-7", total: 1000 } });
        }
        seen.push({ url: req.url, body: (await req.json()) as Record<string, unknown>, ip: req.headers.get("x-guest-ip") });
        return new URL(req.url).pathname.endsWith("/quote")
          ? Response.json({ subtotal: 1000, deliveryFee: 0, total: 1000, deliverable: true })
          : Response.json({ number: "O-261209-1", subtotal: 1000, deliveryFee: 0, total: 1000, placedAt: new Date().toISOString() }, { status: 201 });
      },
    },
  });
  plain = await startGuest({ vars: { APPLE_PAY_DOMAIN_ASSOCIATION: "7b2270737044223a2231\n" } });
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: guest.store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
}, 120_000);

afterAll(async () => {
  await guest?.mf.dispose();
  await plain?.mf.dispose();
  await dbHandle?.close().catch(() => {});
});

describe("guest checkout", () => {
  it("is absent until the branch takes online orders", async () => {
    const html = await page(seed.branchA.qrToken);
    expect(meta(html).checkout).toBeUndefined();
    const r = await send(guest, seed.branchA.qrToken, sample);
    expect(r.status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it("appears, within the page weight budget, once ordering is on", async () => {
    await guest.store.kv.put(keys.ordering(seed.branchA.id), "1");
    const html = await page(seed.branchA.qrToken, "ar");
    expect(meta(html).checkout).toEqual([expect.stringMatching(/^\/m\/checkout\.js\?v=[0-9a-f]{10}$/), "Order now", "اطلب الآن"]);
    expect(html).not.toContain("menuCheckout=");
    expect(gzipSync(html).length).toBeLessThan(46_000);
  });

  it("keeps a table code's Order a list for the waiter", async () => {
    const r = await seed.call<{ created: { token: string }[] }>("POST", `/branches/${seed.branchA.id}/qr`, { table: "4" });
    const token = r.created[0]!.token;
    expect(meta(await page(token)).checkout).toBeUndefined();
    expect((await send(guest, token, sample)).status).toBe(404);
  });

  it("serves the checkout script on its own, cached by version", async () => {
    const [src] = meta(await page(seed.branchA.qrToken)).checkout!;
    const r = await guest.mf.dispatchFetch(`http://menu.local${src}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("javascript");
    expect(r.headers.get("cache-control")).toContain("immutable");
    const js = await r.text();
    expect(js).toContain("menuCheckout");
    expect(js).toContain("Cash on delivery");
  });

  it("serves Apple's domain check file for Apple Pay only once it's set", async () => {
    const path = "/.well-known/apple-developer-merchantid-domain-association";
    const r = await plain.mf.dispatchFetch(`http://menu.local${path}`);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("7b2270737044223a2231");
    expect((await guest.mf.dispatchFetch(`http://menu.local${path}`)).status).toBe(404);
  });

  it("forwards orders and quotes to the API with the menu's token and the guest's IP", async () => {
    const q = await send(guest, seed.branchA.qrToken, { channel: "pickup", items: sample.items }, "order/quote");
    expect(q.status).toBe(200);
    expect(await q.json()).toMatchObject({ deliverable: true });
    const r = await send(guest, seed.branchA.qrToken, sample);
    expect(r.status).toBe(201);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toMatchObject({ number: "O-261209-1" });
    expect(seen.map((s) => new URL(s.url).pathname)).toEqual(["/api/public/orders/quote", "/api/public/orders"]);
    expect(seen[1]!.body).toEqual({ ...sample, qr: seed.branchA.qrToken });
    expect(seen[1]!.ip).toBe("203.0.113.9");
  });

  it("asks the API how an online payment went, by the payment's id only", async () => {
    const r = await guest.mf.dispatchFetch(`http://menu.local/m/${seed.branchA.qrToken}/payment/pay_abcdefgh2345?lang=en`);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toMatchObject({ state: "paid", order: { number: "O-261214-7" } });
    expect(paymentAsks).toEqual(["https://api/api/public/payments/pay_abcdefgh2345?lang=en"]);
    expect((await guest.mf.dispatchFetch(`http://menu.local/m/${seed.branchA.qrToken}/payment/..%2Forders`)).status).toBe(404);
    expect((await plain.mf.dispatchFetch("http://menu.local/m/tok-x/payment/pay_abcdefgh2345")).status).toBe(503);
  });

  it("lists the ways to pay, with card and Apple Pay in Paymob's embedded fields, in the checkout script", async () => {
    const [src] = meta(await page(seed.branchA.qrToken)).checkout!;
    const js = await (await guest.mf.dispatchFetch(`http://menu.local${src}`)).text();
    expect(js).toContain("Credit or debit card");
    expect(js).toContain("Vodafone Cash");
    expect(js).toContain("ادفع أونلاين");
    expect(js).toContain("paymob-pixel@1.2.10");
  });

  it("refuses a body that isn't a JSON object", async () => {
    const r = await guest.mf.dispatchFetch(`http://menu.local/m/${seed.branchA.qrToken}/order/quote`, { method: "POST", body: "nope" });
    expect(r.status).toBe(400);
  });

  it("limits orders per IP", async () => {
    // One order went through above; the limit is 3 a minute.
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await send(guest, seed.branchA.qrToken, sample)).status);
    expect(statuses).toContain(429);
  });

  it("answers 503 where the API isn't connected", async () => {
    await plain.store.kv.put(keys.qr("tok-x"), "branch-x");
    await plain.store.kv.put(keys.ordering("branch-x"), "1");
    const r = await send(plain, "tok-x", sample);
    expect(r.status).toBe(503);
    expect((await r.json()) as { error: string }).toHaveProperty("error");
  });

  it("sends dishes and options by id, leaving out what can't be ordered now", async () => {
    const snap = (await (await guest.mf.dispatchFetch(`http://menu.local/m/${seed.branchA.qrToken}/menu.json`)).json()) as MenuSnapshot;
    const dish = Object.values(snap.products).find((p) => p.availability === "available" && !p.optionGroups.some((g) => g.options.length))!;
    const sold = { ...dish, id: "sold", availability: "sold_out" as const };
    const data = { ...snap, products: { ...snap.products, sold } };
    const { ok, left } = orderable(data, [
      { pid: dish.id, qty: 2, sel: {} },
      { pid: "sold", qty: 1, sel: {} },
      { pid: "gone", qty: 1, sel: {} },
    ]);
    expect(left).toBe(2);
    expect(orderItems(ok)).toEqual([{ itemId: dish.id, quantity: 2, optionIds: [] }]);
  });
});
