import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { groupLimits, menuAt, priceAt, type SnapshotProduct } from "@menu/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import type { DeliveryQuoter } from "../apps/api/src/online-orders";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Milestone 2 of Mabroom delivery: guests order online from the branch menu (source crumb_online). */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let store: ReturnType<typeof memoryStore>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let guest: ApiCall;
let dishes: { product: SnapshotProduct; picks: string[]; unit: number }[];

type Placed = { number: string; subtotal: number; deliveryFee: number; total: number; placedAt: string; trackToken: string | null; trackUrl: string | null };
type Quote = { subtotal: number; discount: number; deliveryFee: number; total: number; deliverable: boolean; message?: string };

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);
const picksFor = (p: SnapshotProduct) =>
  p.optionGroups.flatMap((g) => g.options.filter((o) => o.availability !== "sold_out").slice(0, groupLimits(g).min).map((o) => o.id));

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", trackBaseUrl: "http://track.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  guest = client(api);
  const snap = store.liveSnapshot(seed.branchA.id)!;
  const now = new Date();
  const offered = new Set(menuAt(snap, now).categories.flatMap((c) => c.productIds));
  dishes = Object.values(snap.products)
    .filter((p) => offered.has(p.id) && p.availability === "available")
    .map((product) => {
      const picks = picksFor(product);
      const price = priceAt(product, now, snap.branch.timezone ?? "Africa/Cairo");
      const size = product.optionGroups.find((g) => g.kind === "size" && g.options.length);
      const sizePick = size?.options.find((o) => picks.includes(o.id));
      const extras = product.optionGroups.filter((g) => g !== size).flatMap((g) => g.options.filter((o) => picks.includes(o.id))).reduce((n, o) => n + (price.optionPrices[o.id] ?? o.price), 0);
      return { product, picks, unit: (sizePick ? (price.optionPrices[sizePick.id] ?? sizePick.price) : (price.base ?? 0)) + extras };
    })
    .filter((d) => d.unit > 0);
  expect(dishes.length).toBeGreaterThanOrEqual(2);
});
afterAll(() => dbHandle.close());

const order = (o: Record<string, unknown> = {}) => ({
  qr: seed.branchA.qrToken,
  lang: "en",
  channel: "delivery",
  customer: { name: "Salma", phone: "0122 333 4455" },
  address: { text: "5 Fouad St, Downtown", area: "Downtown", lat: 31.2, lng: 29.9 },
  items: [
    { itemId: dishes[0]!.product.id, quantity: 2, optionIds: dishes[0]!.picks, unitPrice: 1 },
    { itemId: dishes[1]!.product.id, quantity: 1, optionIds: dishes[1]!.picks, notes: "Extra sauce" },
  ],
  notes: "Ring twice",
  deliveryFee: 1,
  ...o,
});

describe("Online ordering", () => {
  it("is off until a manager switches it on for the branch", async () => {
    expect(await status(guest("POST", "/public/orders", order()))).toBe(404);
    expect(await status(guest("POST", "/public/orders/quote", order()))).toBe(404);
    expect(await accounts.owner("GET", `/orders/online/${seed.branchA.id}`)).toEqual({ on: false });
    expect(store.kvKeys()).not.toContain(`ordering:${seed.branchA.id}`);

    const branchMgr = await client(api, await acceptInvite(api, await (async () => {
      const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
      await accounts.owner("POST", "/team/members", { email: "bm@local.test", name: "bm", grants: [{ roleId: roles.find((r) => r.starterKey === "branch_manager")!.id, scopeType: "branch", scopeId: seed.branchB.id }] });
      return tokenFromEmail(mailer, "bm@local.test", "invite");
    })(), LOCAL_PASSWORD));
    expect(await status(branchMgr("PUT", `/orders/online/${seed.branchA.id}`, { on: true }))).toBe(403);
    expect(await status(accounts.owner("PUT", `/orders/online/${seed.branchA.id}`, { on: "yes" }))).toBe(400);

    expect(await accounts.owner("PUT", `/orders/online/${seed.branchA.id}`, { on: true })).toEqual({ on: true });
    expect(store.kvKeys()).toContain(`ordering:${seed.branchA.id}`);
    const [entry] = await dbHandle.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "orders.online.set"));
    expect(entry).toBeDefined();
  });

  it("quotes from the live menu, ignoring prices the page sends", async () => {
    const subtotal = dishes[0]!.unit * 2 + dishes[1]!.unit;
    expect(await guest<Quote>("POST", "/public/orders/quote", order({ customer: undefined, address: undefined }))).toEqual({ subtotal, discount: 0, deliveryFee: 0, total: subtotal, deliverable: true });
  });

  it("places a cash order numbered O-, priced by Crumb, and queues it for Dispatch", async () => {
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
    const placed = await guest<Placed>("POST", "/public/orders", order());
    const subtotal = dishes[0]!.unit * 2 + dishes[1]!.unit;
    expect(placed).toMatchObject({ subtotal, deliveryFee: 0, total: subtotal });
    expect(placed.number).toMatch(/^O-\d{6}-\d+$/);

    const [row] = await dbHandle.db.select().from(schema.coreOrders).where(and(eq(schema.coreOrders.source, "crumb_online"), eq(schema.coreOrders.externalRef, placed.number)));
    expect(row).toMatchObject({ channel: "delivery", paymentType: "cash", commercialState: "accepted", total: subtotal, notes: "Ring twice" });
    const staffView = await accounts.owner<{ customer: { phone: string }; address: { text: string; lat: number }; delivery: { deliveryState: string } | null }>("GET", `/orders/${row!.id}`);
    expect(staffView.customer.phone).toBe("0122 333 4455");
    expect(staffView.address).toMatchObject({ text: "5 Fouad St, Downtown", lat: 31.2 });
    expect(staffView.delivery?.deliveryState).toBe("planning");

    // The guest gets their own tracking link, so the app can follow the order live.
    expect(placed.trackToken).toMatch(/^[A-Za-z0-9_-]{20,100}$/);
    expect(placed.trackUrl).toBe(`http://track.local/t/${placed.trackToken}`);
    const tracked = await guest<{ status: string; order: { number: string } }>("GET", `/track/${placed.trackToken}`);
    expect(tracked).toMatchObject({ status: "confirmed", order: { number: placed.number } });

    // Staff can still cancel it when the guest calls.
    expect((await accounts.owner<{ commercialState: string }>("POST", `/orders/${row!.id}/cancel`, {})).commercialState).toBe("cancelled");
  });

  it("takes pickup orders without an address", async () => {
    const placed = await guest<Placed>("POST", "/public/orders", order({ channel: "pickup", address: null, customer: { name: "Karim", phone: "+20 100 777 8899" } }));
    expect(placed.deliveryFee).toBe(0);
    expect(placed).toMatchObject({ trackToken: null, trackUrl: null });
  });

  it("refuses orders it can't take", async () => {
    expect(await status(guest("POST", "/public/orders", order({ customer: { name: "No phone" } })))).toBe(400);
    expect(await status(guest("POST", "/public/orders", order({ customer: { name: "x", phone: "12" } })))).toBe(400);
    expect(await status(guest("POST", "/public/orders", order({ customer: { phone: "01001112222" } })))).toBe(400);
    expect(await status(guest("POST", "/public/orders", order({ address: null })))).toBe(400);
    expect(await status(guest("POST", "/public/orders", order({ channel: "dine_in" })))).toBe(400);
    expect(await status(guest("POST", "/public/orders", order({ items: [] })))).toBe(400);
    expect(await status(guest("POST", "/public/orders", order({ items: [{ itemId: "prd_nothere", quantity: 1 }] })))).toBe(422);
    expect(await status(guest("POST", "/public/orders", order({ qr: "nothere" })))).toBe(404);
    expect(await status(guest("POST", "/public/orders", order({ qr: seed.branchB.qrToken })))).toBe(404);
    // Arabic pages get Arabic answers.
    await expect(guest("POST", "/public/orders", order({ lang: "ar", customer: { name: "x", phone: "12" } }))).rejects.toThrow(/اكتب رقم موبايل/);
    await expect(guest("POST", "/public/orders", order({ lang: undefined, items: [{ itemId: "prd_nothere", quantity: 1 }] }))).rejects.toThrow(/لم تعد متاحة/);
  });

  it("slows down one phone placing order after order", async () => {
    const spam = order({ customer: { name: "Bot", phone: "0111 000 0001" } });
    for (let i = 0; i < 3; i++) await guest("POST", "/public/orders", spam);
    expect(await status(guest("POST", "/public/orders", spam))).toBe(429);
    // Sent at the same moment, still only three get through.
    const burst = order({ customer: { name: "Burst", phone: "0111 000 0002" } });
    const results = await Promise.all(Array.from({ length: 5 }, () => status(guest("POST", "/public/orders", burst))));
    expect(results.filter((s) => s === 200)).toHaveLength(3);
    expect(results.filter((s) => s === 429)).toHaveLength(2);
  });

  it("charges the zone's fee and refuses addresses outside the delivery area", async () => {
    const quoter: DeliveryQuoter = {
      async quote(_db, _org, { point, subtotal }) {
        if (!point || point.lat > 31.5) return { deliverable: false, deliveryFee: null, minOrder: null, shortBy: 0, freeOver: null, zone: null };
        return { deliverable: true, deliveryFee: 2500, minOrder: 10_000_000, shortBy: point.lat < 30 ? 10_000_000 - subtotal : 0, freeOver: null, zone: { id: "z1", nameEn: "Downtown", nameAr: "وسط البلد" } };
      },
    };
    const zoned = client(createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", deliveryQuoter: quoter }));
    const subtotal = dishes[0]!.unit * 2 + dishes[1]!.unit;
    expect(await zoned<Quote>("POST", "/public/orders/quote", order())).toEqual({ subtotal, discount: 0, deliveryFee: 2500, total: subtotal + 2500, deliverable: true });
    const far = await zoned<Quote>("POST", "/public/orders/quote", order({ address: { text: "Far", lat: 32, lng: 29 } }));
    expect(far.deliverable).toBe(false);
    expect(far.message).toMatch(/don't deliver/);
    expect((await zoned<Quote>("POST", "/public/orders/quote", order({ address: { text: "No pin" } }))).message).toMatch(/Pin your location/);
    expect((await zoned<Quote>("POST", "/public/orders/quote", order({ address: { text: "Small", lat: 29, lng: 29 } }))).message).toMatch(/minimum order/);
    expect((await zoned<Quote>("POST", "/public/orders/quote", order({ lang: "ar", address: { text: "Small", lat: 29, lng: 29 } }))).message).toMatch(/^الحد الأدنى لطلب التوصيل هنا [\d.]+\. أضف [\d.]+ أخرى$/);
    expect(await status(zoned("POST", "/public/orders", order({ customer: { name: "Far", phone: "0100 999 0000" }, address: { text: "Far", lat: 32, lng: 29 } })))).toBe(422);
    const placed = await zoned<Placed>("POST", "/public/orders", order({ customer: { name: "Near", phone: "0100 999 0001" } }));
    expect(placed).toMatchObject({ deliveryFee: 2500, total: subtotal + 2500 });
    // Pickup never pays for delivery.
    expect((await zoned<Quote>("POST", "/public/orders/quote", order({ channel: "pickup", address: null }))).deliveryFee).toBe(0);
  });

  it("charges the branch's real delivery zones once it has them", async () => {
    const roushdy = { lat: 31.2265, lng: 29.9497 };
    await accounts.owner("PUT", `/branches/${seed.branchA.id}/location`, { address: null, ...roushdy });
    await accounts.owner("POST", `/dispatch/branches/${seed.branchA.id}/zones`, { nameEn: "Roushdy 3 km", nameAr: "رشدي ٣ كم", kind: "radius", radiusM: 3000, deliveryFee: 1500, minOrder: 0, freeOver: null });
    const subtotal = dishes[0]!.unit * 2 + dishes[1]!.unit;
    const near = { text: "Near", lat: 31.2196, lng: 29.9425 };
    expect(await guest<Quote>("POST", "/public/orders/quote", order({ address: near }))).toEqual({ subtotal, discount: 0, deliveryFee: 1500, total: subtotal + 1500, deliverable: true });
    // With zones set up, a pin is needed, and it has to be inside one.
    expect((await guest<Quote>("POST", "/public/orders/quote", order({ address: { text: "No pin" } }))).deliverable).toBe(false);
    expect((await guest<Quote>("POST", "/public/orders/quote", order({ address: { text: "Cairo", lat: 30.04, lng: 31.24 } }))).message).toMatch(/don't deliver/);
    const placed = await guest<Placed>("POST", "/public/orders", order({ customer: { name: "Zoned", phone: "0100 999 0003" }, address: near }));
    expect(placed).toMatchObject({ deliveryFee: 1500, total: subtotal + 1500 });
    // Pickup never pays for delivery.
    expect((await guest<Quote>("POST", "/public/orders/quote", order({ channel: "pickup", address: null }))).deliveryFee).toBe(0);
  });

  it("stops taking orders once switched off", async () => {
    await accounts.owner("PUT", `/orders/online/${seed.branchA.id}`, { on: false });
    expect(store.kvKeys()).not.toContain(`ordering:${seed.branchA.id}`);
    expect(await status(guest("POST", "/public/orders", order({ customer: { name: "Late", phone: "0100 999 0002" } })))).toBe(404);
  });
});
