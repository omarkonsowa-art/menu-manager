import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { groupLimits, menuAt, priceAt, type SnapshotProduct } from "@menu/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder } from "../apps/api/src/orders";
import { createZone } from "../apps/api/src/dispatch-zones";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Milestone 1 of Mabroom delivery: staff take phone and WhatsApp orders, priced from the branch's live menu. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let store: ReturnType<typeof memoryStore>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dishes: { product: SnapshotProduct; picks: string[]; unit: number }[];

type Order = {
  id: string;
  number: string;
  source: string;
  commercialState: string;
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentType: string;
  customer: { name: string | null; phone: string | null } | null;
  address: { text: string } | null;
  items: { itemId: string | null; quantity: number; unitPrice: number; options: { optionId: string | null; price: number }[] }[];
  delivery: { deliveryState: string } | null;
};

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

/** The cheapest valid pick: the first open option of every group that needs one. */
const picksFor = (p: SnapshotProduct) =>
  p.optionGroups.flatMap((g) => g.options.filter((o) => o.availability !== "sold_out").slice(0, groupLimits(g).min).map((o) => o.id));

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  dishes = dishesAt(seed.branchA.id);
  expect(dishes.length).toBeGreaterThanOrEqual(2);
});
afterAll(() => dbHandle.close());

/** Dishes a branch sells right now, with a valid pick and the price staff should be charged. */
function dishesAt(branchId: string) {
  const snap = store.liveSnapshot(branchId)!;
  const now = new Date();
  const offered = new Set(menuAt(snap, now).categories.flatMap((c) => c.productIds));
  return Object.values(snap.products)
    .filter((p) => offered.has(p.id) && p.availability === "available")
    .map((product) => {
      const picks = picksFor(product);
      const price = priceAt(product, now, snap.branch.timezone ?? "Africa/Cairo");
      const size = product.optionGroups.find((g) => g.kind === "size" && g.options.length);
      const sizePick = size?.options.find((o) => picks.includes(o.id));
      const extras = product.optionGroups.filter((g) => g !== size).flatMap((g) => g.options.filter((o) => picks.includes(o.id))).reduce((n, o) => n + (price.optionPrices[o.id] ?? o.price), 0);
      const unit = (sizePick ? (price.optionPrices[sizePick.id] ?? sizePick.price) : (price.base ?? 0)) + extras;
      return { product, picks, unit };
    })
    .filter((d) => d.unit > 0);
}

const invite = async (email: string, roleKey: string) => {
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roles.find((r) => r.starterKey === roleKey)!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
  return client(api, await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD));
};

const phoneOrder = (o: Record<string, unknown> = {}) => ({
  source: "phone",
  branchId: seed.branchA.id,
  channel: "delivery",
  customer: { name: "Mona", phone: "0100 555 1234" },
  address: { text: "12 Syria St, Roushdy", area: "Roushdy" },
  items: [
    { itemId: dishes[0]!.product.id, quantity: 2, optionIds: dishes[0]!.picks, unitPrice: 1 },
    { itemId: dishes[1]!.product.id, quantity: 1, optionIds: dishes[1]!.picks, notes: "No onions" },
  ],
  deliveryFee: 1500,
  ...o,
});

describe("Order entry", () => {
  let first: Order;

  it("prices from the live menu, never from the caller, and numbers orders per branch and day", async () => {
    first = await accounts.owner<Order>("POST", "/orders", phoneOrder());
    const subtotal = dishes[0]!.unit * 2 + dishes[1]!.unit;
    expect(first).toMatchObject({ source: "phone", commercialState: "accepted", subtotal, deliveryFee: 1500, total: subtotal + 1500, paymentType: "cash" });
    expect(first.number).toMatch(/^P-\d{6}-1$/);
    expect(first.items.map((i) => [i.itemId, i.quantity, i.unitPrice])).toEqual([[dishes[0]!.product.id, 2, dishes[0]!.unit], [dishes[1]!.product.id, 1, dishes[1]!.unit]]);
    expect(first.items[0]!.options.map((o) => o.optionId)).toEqual(dishes[0]!.picks);
    expect(first.customer).toMatchObject({ name: "Mona", phone: "0100 555 1234" });
    expect(first.address?.text).toBe("12 Syria St, Roushdy");

    const second = await accounts.owner<Order>("POST", "/orders", phoneOrder({ source: "whatsapp", channel: "pickup", address: null, deliveryFee: 900 }));
    expect(second.number).toBe(first.number.replace(/^P-/, "W-").replace(/-1$/, "-2"));
    expect(second.deliveryFee).toBe(0);
    // Same phone, same customer.
    const customers = await dbHandle.db.select().from(schema.coreCustomers).where(eq(schema.coreCustomers.organizationId, accounts.orgId));
    expect(customers.filter((c) => c.phoneKey === "201005551234")).toHaveLength(1);
    const [entry] = await dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "order.take"), eq(schema.auditLog.entityId, first.id)));
    expect(entry).toBeDefined();
  });

  it("serves the live menu the screen prices from, to people who take orders there", async () => {
    const menu = await accounts.owner<{ products: Record<string, unknown>; branch: { id: string } }>("GET", `/orders/menu/${seed.branchA.id}`);
    expect(menu.branch.id).toBe(seed.branchA.id);
    expect(Object.keys(menu.products)).toEqual(expect.arrayContaining(dishes.map((d) => d.product.id)));
  });

  it("refuses orders it can't price or deliver", async () => {
    expect(await status(accounts.owner("POST", "/orders", phoneOrder({ address: null })))).toBe(400);
    expect(await status(accounts.owner("POST", "/orders", phoneOrder({ customer: { name: "No phone" } })))).toBe(400);
    expect(await status(accounts.owner("POST", "/orders", phoneOrder({ source: "foodics" })))).toBe(400);
    expect(await status(accounts.owner("POST", "/orders", phoneOrder({ items: [] })))).toBe(400);
    expect(await status(accounts.owner("POST", "/orders", phoneOrder({ items: [{ itemId: "prd_nothere", quantity: 1 }] })))).toBe(422);
    expect(await status(accounts.owner("POST", "/orders", phoneOrder({ items: [{ itemId: dishes[0]!.product.id, quantity: 0 }] })))).toBe(422);
    expect(await status(accounts.owner("POST", "/orders", phoneOrder({ items: [{ itemId: dishes[0]!.product.id, quantity: 1, optionIds: ["opt_nothere"] }] })))).toBe(422);
    expect(await status(accounts.owner("POST", "/orders", phoneOrder({ deliveryFee: -5 })))).toBe(400);
  });

  it("needs orders.take on the order's branch", async () => {
    const branchMgr = await invite("branch-manager@local.test", "branch_manager");
    expect(await status(branchMgr("POST", "/orders", phoneOrder()))).toBe(403);
    expect(await status(branchMgr("GET", `/orders/${first.id}`))).toBe(403);
    expect(await status(branchMgr("GET", `/orders/menu/${seed.branchA.id}`))).toBe(403);
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
    const dispatcher: ApiCall = await invite("dispatcher@local.test", "dispatcher");
    expect(await status(dispatcher("POST", "/orders", phoneOrder({ branchId: seed.branchB.id })))).toBe(403);
    const taken = await dispatcher<Order>("POST", "/orders", phoneOrder());
    expect(taken.number).toMatch(/-3$/);
  });

  it("never gives two branches the same number, so their orders stay apart", async () => {
    const before = await accounts.owner<Order>("GET", `/orders/${first.id}`);
    const b = dishesAt(seed.branchB.id)[0]!;
    const elsewhere = await accounts.owner<Order>("POST", "/orders", phoneOrder({ branchId: seed.branchB.id, items: [{ itemId: b.product.id, quantity: 1, optionIds: b.picks }] }));
    expect(elsewhere.number).not.toBe(first.number);
    expect(elsewhere.number).toMatch(/-4$/);
    expect(await accounts.owner<Order>("GET", `/orders/${first.id}`)).toEqual(before);
  });

  it("puts delivery orders in the Dispatch queue and keeps the cash amount in step until pickup", async () => {
    const order = await accounts.owner<Order>("POST", "/orders", phoneOrder({ items: [{ itemId: dishes[0]!.product.id, quantity: 1, optionIds: dishes[0]!.picks }] }));
    expect(order.delivery?.deliveryState).toBe("planning");
    // The Dispatcher Console names where the order came from in its new-order alert.
    const queue = await accounts.owner<{ order: { id: string; source: string; externalRef: string } }[]>("GET", `/dispatch/branches/${seed.branchA.id}/tasks`);
    expect(queue.find((x) => x.order.id === order.id)?.order).toMatchObject({ source: "phone", externalRef: order.number });
    const task = async () => (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, order.id)))[0]!;
    expect((await task()).codAmount).toBe(order.total);

    const { source: _s, branchId: _b, ...rest } = phoneOrder({ items: [{ itemId: dishes[0]!.product.id, quantity: 3, optionIds: dishes[0]!.picks }], notes: "Ring twice" });
    const changed = await accounts.owner<Order>("PUT", `/orders/${order.id}`, rest);
    expect(changed.number).toBe(order.number);
    expect(changed.total).toBe(dishes[0]!.unit * 3 + 1500);
    expect((await task()).codAmount).toBe(changed.total);
    expect(await status(accounts.owner("PUT", `/orders/${order.id}`, { ...rest, channel: "pickup" }))).toBe(409);

    const cancelled = await accounts.owner<Order>("POST", `/orders/${order.id}/cancel`, { reason: "Customer called back" });
    expect(cancelled.commercialState).toBe("cancelled");
    expect(cancelled.delivery?.deliveryState).toBe("cancelled");
    expect((await accounts.owner<Order>("POST", `/orders/${order.id}/cancel`, {})).commercialState).toBe("cancelled");
    expect(await status(accounts.owner("PUT", `/orders/${order.id}`, rest))).toBe(409);
  });

  it("refuses changes once the driver has the food", async () => {
    const order = await accounts.owner<Order>("POST", "/orders", phoneOrder());
    await dbHandle.db.update(schema.dispatchDeliveryTasks).set({ deliveryState: "picked_up" }).where(eq(schema.dispatchDeliveryTasks.orderId, order.id));
    expect(await status(accounts.owner("POST", `/orders/${order.id}/cancel`, {}))).toBe(409);
  });

  it("lists a branch's orders in a window, any source, with delivery state and whether staff can still change them", async () => {
    const since = new Date(Date.now() - 86_400_000).toISOString();
    const until = new Date(Date.now() + 60_000).toISOString();
    type Listed = { orders: { id: string; number: string; source: string; state: string; units: number; editable: boolean; delivery: { deliveryState: string } | null; customer: { name: string | null } | null }[]; truncated: boolean };
    const list = await accounts.owner<Listed>("GET", `/orders?branchId=${seed.branchA.id}&since=${since}&until=${until}`);
    expect(list.truncated).toBe(false);
    const mine = list.orders.find((o) => o.id === first.id)!;
    expect(mine).toMatchObject({ number: first.number, source: "phone", state: "accepted", units: 3, editable: true, customer: { name: "Mona" } });
    expect(list.orders.some((o) => o.state === "cancelled" && !o.editable)).toBe(true);
    expect(list.orders.some((o) => o.delivery?.deliveryState === "picked_up" && !o.editable)).toBe(true);
    // Newest first.
    expect(list.orders[0]!.number).not.toBe(first.number);
    expect(await status(accounts.owner("GET", `/orders?branchId=${seed.branchA.id}&since=${until}&until=${since}`))).toBe(400);
    expect(await status(accounts.owner("GET", `/orders?since=${since}&until=${until}`))).toBe(400);
    const other = await invite("branch-manager-2@local.test", "branch_manager");
    expect(await status(other("GET", `/orders?branchId=${seed.branchA.id}&since=${since}&until=${until}`))).toBe(403);
  });

  it("moves a saved address's pin when staff pin it again, and keeps it when an order has none", async () => {
    const customer = { name: "Hoda", phone: "0100 555 9876" };
    const address = { text: "3 Fouad St", area: "Raml" };
    const pinOf = async (id: string) => {
      const [o] = await dbHandle.db.select({ lat: schema.coreAddresses.lat, lng: schema.coreAddresses.lng }).from(schema.coreOrders).innerJoin(schema.coreAddresses, eq(schema.coreAddresses.id, schema.coreOrders.addressId)).where(eq(schema.coreOrders.id, id));
      return o;
    };
    const unpinned = await accounts.owner<Order>("POST", "/orders", phoneOrder({ customer, address }));
    expect(await pinOf(unpinned.id)).toEqual({ lat: null, lng: null });
    const pinned = await accounts.owner<Order>("POST", "/orders", phoneOrder({ customer, address: { ...address, lat: 31.2001, lng: 29.9002 } }));
    expect(await pinOf(pinned.id)).toEqual({ lat: 31.2001, lng: 29.9002 });
    const moved = await accounts.owner<Order>("POST", "/orders", phoneOrder({ customer, address: { ...address, lat: 31.2005, lng: 29.9007 } }));
    expect(await pinOf(moved.id)).toEqual({ lat: 31.2005, lng: 29.9007 });
    const without = await accounts.owner<Order>("POST", "/orders", phoneOrder({ customer, address }));
    expect(await pinOf(without.id)).toEqual({ lat: 31.2005, lng: 29.9007 });
  });

  it("doesn't touch orders from other sources", async () => {
    const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, { source: "foodics", externalRef: "F-1", branchId: seed.branchA.id, channel: "pickup", state: "accepted", placedAt: new Date().toISOString(), subtotal: 100, total: 100, items: [] }, { kind: "integration", id: "foodics" });
    expect(await status(accounts.owner("POST", `/orders/${orderId}/cancel`, {}))).toBe(404);
    expect(await status(accounts.owner("GET", "/orders/ord_nothere"))).toBe(404);
  });
  it("charges the delivery zone's fee for a pinned address and refuses one outside the zones or under the minimum", async () => {
    const roushdy = { lat: 31.2265, lng: 29.9497 };
    const pinned = (o: Record<string, unknown> = {}) => phoneOrder({ address: { text: "12 Syria St", ...roushdy }, deliveryFee: 5, ...o });
    // No zones yet: the typed fee stands.
    expect((await accounts.owner<Order>("POST", "/orders", pinned())).deliveryFee).toBe(5);

    const subtotal = dishes[0]!.unit * 2 + dishes[1]!.unit;
    const square = [{ lat: 31.2, lng: 29.9 }, { lat: 31.2, lng: 30.0 }, { lat: 31.25, lng: 30.0 }, { lat: 31.25, lng: 29.9 }];
    await createZone(dbHandle.db, accounts.orgId, seed.branchA.id, { nameEn: "Central", nameAr: "وسط", kind: "polygon", radiusM: null, polygon: square, deliveryFee: 2000, minOrder: subtotal, freeOver: null });
    const zoned = await accounts.owner<Order>("POST", "/orders", pinned());
    expect(zoned).toMatchObject({ deliveryFee: 2000, total: subtotal + 2000 });
    // Without a pin staff still type the fee.
    expect((await accounts.owner<Order>("POST", "/orders", phoneOrder({ deliveryFee: 700 }))).deliveryFee).toBe(700);
    // Outside every zone, or under the minimum: refused with a reason staff can read out.
    const far = await accounts.owner("POST", "/orders", pinned({ address: { text: "Montaza", lat: 31.2885, lng: 30.0156 } })).catch((e: Error & { status: number }) => e);
    expect((far as { status: number }).status).toBe(422);
    expect((far as Error).message).toMatch(/outside the branch's delivery zones/);
    const small = await accounts.owner("POST", "/orders", pinned({ items: [{ itemId: dishes[1]!.product.id, quantity: 1, optionIds: dishes[1]!.picks }] })).catch((e: Error & { status: number }) => e);
    expect((small as Error).message).toMatch(/minimum order in Central/);
    // Pickup never pays delivery.
    expect((await accounts.owner<Order>("POST", "/orders", pinned({ channel: "pickup", address: null }))).deliveryFee).toBe(0);
  });
});
