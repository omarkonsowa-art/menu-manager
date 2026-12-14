import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { DEFAULT_TIMEZONE, keys, localParts, menuAt, priceAt, priceLine, type MenuSnapshot } from "@menu/core";
import type { Actor } from "@crumb/core";
import { schema, type Db } from "@menu/db";
import { ingestOrder, type IngestResult, type OrderInput } from "./orders";
import { quoteDelivery } from "./dispatch-zones";
import type { MenuStore } from "./store";

const { coreOrders, coreOrderItems, coreCustomers, coreAddresses, coreOrderCounters, branches, dispatchDeliveryTasks } = schema;

/** Sources staff take orders from in Crumb. Online orders (crumb_online) come from guests, through /public/orders. */
export const TAKEN_SOURCES = ["phone", "whatsapp"] as const;
export type TakenSource = (typeof TAKEN_SOURCES)[number];
/** Every source Crumb itself numbers and prices: staff-taken orders and guests' online orders. */
export const CRUMB_SOURCES = [...TAKEN_SOURCES, "crumb_online"] as const;
export type CrumbSource = (typeof CRUMB_SOURCES)[number];
const PREFIX: Record<CrumbSource, string> = { phone: "P", whatsapp: "W", crumb_online: "O" };

/** Most lines and units one order may carry: a typing slip, not a catering order, beyond that. */
const MAX_LINES = 50;
const MAX_QUANTITY = 99;

/** An order as staff enter it: Crumb items and options by id. Prices come from the branch's live menu, never from the caller. */
export interface TakenOrder {
  source: CrumbSource;
  branchId: string;
  channel: "delivery" | "pickup";
  customer: { name?: string | null; phone: string };
  /** Required for delivery. */
  address?: { text: string; area?: string | null; lat?: number | null; lng?: number | null; notes?: string | null } | null;
  items: { itemId: string; quantity: number; optionIds?: string[]; notes?: string | null }[];
  /**
   * Minor units, typed by staff. Ignored when the branch has delivery zones and the address has a pin:
   * the zone's fee applies then (dispatch-zones.ts), and an address outside the zones or an order under
   * the zone's minimum is refused.
   */
  deliveryFee?: number;
  /** online: paid before the order was recorded (guest orders only, payments.ts). */
  paymentType?: "cash" | "card" | "online";
  notes?: string | null;
  /** Leave out for as soon as possible. */
  scheduledFor?: string | null;
}

export interface TakenResult extends IngestResult {
  /** The number staff read out and type into the POS, e.g. P-261209-14 (one sequence per organization and day). */
  number: string;
  subtotal: number;
  /** Taken off the food (a loyalty reward the guest spent); 0 for most orders. */
  discount: number;
  deliveryFee: number;
  total: number;
}

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/** The branch's published menu, as guests see it. Orders are priced from it so staff and guests always agree. */
export async function liveMenu(store: MenuStore, branchId: string): Promise<MenuSnapshot> {
  const key = await store.kv.get(keys.live(branchId));
  const obj = key ? await store.r2.get(key) : null;
  if (!obj) throw fail(422, "This branch has no published menu yet. Publish it before taking orders.");
  return JSON.parse(await obj.text()) as MenuSnapshot;
}

const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** Checks the shape and prices every line from the live menu at the time the order is for. */
export async function priced(store: MenuStore, input: TakenOrder, now: Date) {
  if (!(CRUMB_SOURCES as readonly string[]).includes(input.source)) throw fail(400, `source must be one of ${TAKEN_SOURCES.join(", ")}`);
  if (input.channel !== "delivery" && input.channel !== "pickup") throw fail(400, "channel must be delivery or pickup");
  if (input.paymentType != null && input.paymentType !== "cash" && input.paymentType !== "card" && !(input.paymentType === "online" && input.source === "crumb_online")) throw fail(400, "paymentType must be cash or card");
  if (!text(input.customer?.phone, 40)) throw fail(400, "Add the customer's phone number");
  if (input.channel === "delivery" && !text(input.address?.text, 500)) throw fail(400, "Add the delivery address");
  const fee = input.channel === "delivery" ? (input.deliveryFee ?? 0) : 0;
  if (!Number.isInteger(fee) || fee < 0) throw fail(400, "The delivery fee must be whole minor units, 0 or more");
  if (!Array.isArray(input.items) || !input.items.length) throw fail(400, "Add at least one item");
  if (input.items.length > MAX_LINES) throw fail(400, `An order can have up to ${MAX_LINES} lines`);
  const at = input.scheduledFor ? new Date(input.scheduledFor) : now;
  if (Number.isNaN(at.getTime())) throw fail(400, "scheduledFor must be a date");
  if (input.scheduledFor && at.getTime() < now.getTime() - 5 * 60_000) throw fail(400, "The scheduled time has passed");

  const menu = await liveMenu(store, input.branchId);
  const tz = menu.branch.timezone ?? DEFAULT_TIMEZONE;
  const offered = new Set(menuAt(menu, at).categories.flatMap((c) => c.productIds));
  const problems: string[] = [];
  const items: OrderInput["items"] = [];
  for (const i of input.items) {
    const product = menu.products[i?.itemId];
    if (!product) {
      problems.push("One of the items isn't on this branch's menu");
      continue;
    }
    const name = product.name.en || product.name.ar;
    if (!Number.isInteger(i.quantity) || i.quantity < 1 || i.quantity > MAX_QUANTITY) {
      problems.push(`${name}: the quantity must be 1 to ${MAX_QUANTITY}`);
      continue;
    }
    if (!offered.has(product.id)) problems.push(`${name} isn't offered ${input.scheduledFor ? "at that time" : "right now"}`);
    const { line, problems: p } = priceLine(product, Array.isArray(i.optionIds) ? i.optionIds : [], priceAt(product, at, tz));
    problems.push(...p);
    if (!line) continue;
    items.push({
      itemId: product.id,
      name: product.name.en || product.name.ar,
      quantity: i.quantity,
      unitPrice: line.unitPrice,
      notes: text(i.notes, 300),
      options: line.options.map((o) => ({ optionId: o.id, name: o.name.en || o.name.ar, price: o.price })),
    });
  }
  if (problems.length) throw fail(422, [...new Set(problems)].join(". "));
  const subtotal = items.reduce((n, l) => n + l.unitPrice * l.quantity, 0);
  // A discount (a loyalty reward the guest spends) is set by the caller after pricing; never from the order body.
  return { items, subtotal, fee, tz, discount: 0 };
}

export type Priced = Awaited<ReturnType<typeof priced>>;

/** What the guest pays: food after its discount (never below 0), plus delivery. */
export const totalOf = (p: Pick<Priced, "subtotal" | "fee" | "discount">) => Math.max(0, p.subtotal - p.discount) + p.fee;

const money = (n: number) => (n / 100).toFixed(2);

/** The zone's fee for a pinned delivery address when the branch has zones; otherwise the typed fee stands. */
async function zoned(db: Db, organizationId: string, input: TakenOrder, p: Priced): Promise<Priced> {
  const pin = input.channel === "delivery" ? input.address : null;
  if (typeof pin?.lat !== "number" || typeof pin?.lng !== "number") return p;
  const q = await quoteDelivery(db, organizationId, { branchIds: [input.branchId], point: { lat: pin.lat, lng: pin.lng }, subtotal: p.subtotal });
  if (!q.hasZones) return p;
  if (!q.deliverable) throw fail(422, "This address is outside the branch's delivery zones");
  if (q.shortBy > 0) throw fail(422, `The minimum order in ${q.zone!.nameEn} is ${money(q.minOrder!)}. Add ${money(q.shortBy)} more`);
  return { ...p, fee: q.deliveryFee! };
}

function orderInput(input: TakenOrder, externalRef: string, p: Priced, placedAt: Date, state: OrderInput["state"] = "accepted"): OrderInput {
  const a = input.channel === "delivery" ? input.address! : null;
  const coord = (v: unknown, lim: number) => (typeof v === "number" && Math.abs(v) <= lim ? v : null);
  return {
    source: input.source,
    externalRef,
    branchId: input.branchId,
    channel: input.channel,
    state,
    placedAt: placedAt.toISOString(),
    scheduledFor: input.scheduledFor ? new Date(input.scheduledFor).toISOString() : null,
    subtotal: p.subtotal,
    discount: Math.min(p.discount, p.subtotal),
    deliveryFee: p.fee,
    total: totalOf(p),
    paymentType: input.paymentType ?? "cash",
    notes: text(input.notes, 1000),
    customer: { name: text(input.customer.name, 200), phone: text(input.customer.phone, 40) },
    address: a ? { text: text(a.text, 500)!, area: text(a.area, 200), lat: coord(a.lat, 90), lng: coord(a.lng, 180), notes: text(a.notes, 500) } : null,
    items: p.items,
  };
}

/**
 * The next order number for the day, taken atomically so two staff never share one. One sequence for
 * the whole organization: the number is the order's reference, unique per organization and source.
 */
async function nextNumber(db: Db, organizationId: string, day: string): Promise<number> {
  const [row] = await db
    .insert(coreOrderCounters)
    .values({ organizationId, day, last: 1 })
    .onConflictDoUpdate({ target: [coreOrderCounters.organizationId, coreOrderCounters.day], set: { last: sql`${coreOrderCounters.last} + 1` } })
    .returning({ last: coreOrderCounters.last });
  return row!.last;
}

/** Records a phone or WhatsApp order staff took. A delivery order lands in the Dispatch queue when Dispatch is on. */
export async function takeOrder(db: Db, store: MenuStore, organizationId: string, input: TakenOrder, actor: Actor, now = new Date()): Promise<TakenResult> {
  if (!(TAKEN_SOURCES as readonly string[]).includes(input.source)) throw fail(400, `source must be one of ${TAKEN_SOURCES.join(", ")}`);
  return recordOrder(db, organizationId, input, await zoned(db, organizationId, input, await priced(store, input, now)), actor, now);
}

/** Numbers and records an order already priced (by priced(), with its delivery fee settled). */
export async function recordOrder(db: Db, organizationId: string, input: TakenOrder, p: Priced, actor: Actor, now = new Date(), state: OrderInput["state"] = "accepted"): Promise<TakenResult> {
  const day = localParts(now, p.tz).date;
  const n = await nextNumber(db, organizationId, day);
  const number = `${PREFIX[input.source]}-${day.slice(2).replaceAll("-", "")}-${n}`;
  const result = await ingestOrder(db, organizationId, orderInput(input, number, p, now, state), actor);
  return { ...result, number, subtotal: p.subtotal, discount: Math.min(p.discount, p.subtotal), deliveryFee: p.fee, total: totalOf(p) };
}

async function takenOrder(db: Db, organizationId: string, orderId: string) {
  const [o] = await db.select().from(coreOrders).where(and(eq(coreOrders.id, orderId), eq(coreOrders.organizationId, organizationId)));
  // Staff may change or cancel online orders too (the guest called, the kitchen ran out).
  if (!o || !(CRUMB_SOURCES as readonly string[]).includes(o.source)) throw fail(404, "Order not found");
  return o;
}

/** Changes are refused once a driver has the food: the driver settles it at the door from then on. */
async function assertChangeable(db: Db, orderId: string, what: string) {
  const [task] = await db.select({ deliveryState: dispatchDeliveryTasks.deliveryState }).from(dispatchDeliveryTasks).where(eq(dispatchDeliveryTasks.orderId, orderId));
  if (task && !["planning", "assigned", "at_pickup"].includes(task.deliveryState)) throw fail(409, `The driver already has this order, so it can't be ${what} here`);
}

/**
 * Replaces a taken order's lines, customer, address and timing, re-priced from the live menu. Keeps
 * its number, source, branch and channel: delivery to pickup (or back) is a new order, since the
 * Dispatch task follows the channel it was made for.
 */
export async function changeOrder(db: Db, store: MenuStore, organizationId: string, orderId: string, input: Omit<TakenOrder, "source" | "branchId">, actor: Actor, now = new Date()): Promise<TakenResult> {
  const o = await takenOrder(db, organizationId, orderId);
  if (o.commercialState !== "accepted") throw fail(409, `The order is ${o.commercialState}`);
  if (input.channel !== o.channel) throw fail(409, `This is a ${o.channel} order. To change it to ${input.channel === "pickup" ? "pickup" : "delivery"}, cancel it and take a new order.`);
  await assertChangeable(db, orderId, "changed");
  const full: TakenOrder = { ...input, source: o.source as CrumbSource, branchId: o.branchId };
  const p = await zoned(db, organizationId, full, await priced(store, full, now));
  // A reward the guest already spent on this order stays applied (capped at the new food total).
  p.discount = Math.min(o.discount, p.subtotal);
  // Paid online: it stays paid, and the guest was charged this total, so it can't change here.
  if (o.paymentType === "online") {
    full.paymentType = "online";
    if (totalOf(p) !== o.total) throw fail(409, "This order was paid online, so its total can't change. Take a new order for anything extra");
  }
  const result = await ingestOrder(db, organizationId, orderInput(full, o.externalRef, p, o.placedAt), actor);
  return { ...result, number: o.externalRef, subtotal: p.subtotal, discount: p.discount, deliveryFee: p.fee, total: totalOf(p) };
}

/** Cancels a taken order; its Dispatch task is cancelled with it (syncDeliveryTask). */
export async function cancelOrder(db: Db, organizationId: string, orderId: string, actor: Actor): Promise<void> {
  const o = await takenOrder(db, organizationId, orderId);
  if (o.commercialState === "cancelled") return;
  if (o.commercialState !== "accepted" && o.commercialState !== "pending") throw fail(409, `The order is ${o.commercialState}`);
  await assertChangeable(db, orderId, "cancelled");
  await restate(db, organizationId, o, "cancelled", actor);
}

/** Accepts an online order that waits for the branch (manual accept); its Dispatch task joins the queue. */
export async function acceptOrder(db: Db, organizationId: string, orderId: string, actor: Actor): Promise<void> {
  const o = await takenOrder(db, organizationId, orderId);
  if (o.commercialState === "accepted") return;
  if (o.commercialState !== "pending") throw fail(409, `The order is ${o.commercialState}`);
  await restate(db, organizationId, o, "accepted", actor);
}

/** Re-records an order as it is with a new commercial state, so events and the Dispatch task follow. */
async function restate(db: Db, organizationId: string, o: typeof coreOrders.$inferSelect, state: OrderInput["state"], actor: Actor): Promise<void> {
  const orderId = o.id;
  const view = await getOrder(db, organizationId, orderId);
  await ingestOrder(db, organizationId, {
    source: o.source as CrumbSource,
    externalRef: o.externalRef,
    branchId: o.branchId,
    channel: o.channel,
    state,
    placedAt: o.placedAt.toISOString(),
    scheduledFor: o.scheduledFor?.toISOString() ?? null,
    subtotal: o.subtotal,
    discount: o.discount,
    deliveryFee: o.deliveryFee,
    total: o.total,
    paymentType: o.paymentType,
    notes: o.notes,
    customer: view.customer ? { name: view.customer.name, phone: view.customer.phone } : null,
    address: view.address ? { text: view.address.text, area: view.address.area, lat: view.address.lat, lng: view.address.lng, notes: view.address.notes } : null,
    items: view.items.map((i) => ({ itemId: i.itemId, externalRef: i.externalItemRef, name: i.name, quantity: i.quantity, unitPrice: i.unitPrice, notes: i.notes, options: i.options.map((x) => ({ optionId: x.optionId, externalRef: x.externalRef, name: x.name, price: x.price })) })),
  }, actor);
}

/** One order with its customer, address and lines (any source), for staff screens. */
export async function getOrder(db: Db, organizationId: string, orderId: string) {
  const [row] = await db
    .select({ order: coreOrders, customer: coreCustomers, address: coreAddresses, branchName: branches.nameEn })
    .from(coreOrders)
    .innerJoin(branches, eq(branches.id, coreOrders.branchId))
    .leftJoin(coreCustomers, eq(coreCustomers.id, coreOrders.customerId))
    .leftJoin(coreAddresses, eq(coreAddresses.id, coreOrders.addressId))
    .where(and(eq(coreOrders.id, orderId), eq(coreOrders.organizationId, organizationId)));
  if (!row) throw fail(404, "Order not found");
  const items = await db.select().from(coreOrderItems).where(eq(coreOrderItems.orderId, orderId)).orderBy(coreOrderItems.sort);
  const [task] = await db.select({ id: dispatchDeliveryTasks.id, deliveryState: dispatchDeliveryTasks.deliveryState, kitchenState: dispatchDeliveryTasks.kitchenState }).from(dispatchDeliveryTasks).where(eq(dispatchDeliveryTasks.orderId, orderId));
  const { order } = row;
  return {
    ...order,
    number: order.externalRef,
    branchName: row.branchName,
    customer: row.customer ? { id: row.customer.id, name: row.customer.name, phone: row.customer.phone } : null,
    address: row.address ? { id: row.address.id, text: row.address.text, area: row.address.area, lat: row.address.lat, lng: row.address.lng, notes: row.address.notes } : null,
    items: items.map(({ id, itemId, externalItemRef, name, quantity, unitPrice, options, notes }) => ({ id, itemId, externalItemRef, name, quantity, unitPrice, options, notes })),
    delivery: task ?? null,
  };
}

/** Most orders one list answers: a busy branch's day, with room to spare. */
const LIST_LIMIT = 300;

/**
 * A branch's orders placed in a time window (any source), newest first, for the staff orders list:
 * who, what, how much, and where the delivery is. `since` and `until` are instants (the screen sends
 * the branch's local day).
 */
export async function listOrders(db: Db, organizationId: string, branchId: string, since: Date, until: Date) {
  if (Number.isNaN(since.getTime()) || Number.isNaN(until.getTime()) || until <= since) throw fail(400, "Send since and until as dates, until after since");
  if (until.getTime() - since.getTime() > 8 * 86_400_000) throw fail(400, "List at most a week of orders at a time");
  const rows = await db
    .select({ order: coreOrders, customer: { name: coreCustomers.name, phone: coreCustomers.phone }, address: { text: coreAddresses.text, area: coreAddresses.area } })
    .from(coreOrders)
    .leftJoin(coreCustomers, eq(coreCustomers.id, coreOrders.customerId))
    .leftJoin(coreAddresses, eq(coreAddresses.id, coreOrders.addressId))
    .where(and(eq(coreOrders.organizationId, organizationId), eq(coreOrders.branchId, branchId), gte(coreOrders.placedAt, since), lt(coreOrders.placedAt, until)))
    .orderBy(desc(coreOrders.placedAt))
    .limit(LIST_LIMIT + 1);
  const ids = rows.slice(0, LIST_LIMIT).map((r) => r.order.id);
  const [tasks, counts] = ids.length
    ? await Promise.all([
        db.select({ orderId: dispatchDeliveryTasks.orderId, deliveryState: dispatchDeliveryTasks.deliveryState, kitchenState: dispatchDeliveryTasks.kitchenState }).from(dispatchDeliveryTasks).where(inArray(dispatchDeliveryTasks.orderId, ids)),
        db.select({ orderId: coreOrderItems.orderId, units: sql<number>`sum(${coreOrderItems.quantity})::int` }).from(coreOrderItems).where(inArray(coreOrderItems.orderId, ids)).groupBy(coreOrderItems.orderId),
      ])
    : [[], []];
  const taskOf = new Map(tasks.map((t) => [t.orderId, t]));
  const unitsOf = new Map(counts.map((c) => [c.orderId, c.units]));
  return {
    orders: rows.slice(0, LIST_LIMIT).map(({ order: o, customer, address }) => ({
      id: o.id,
      number: o.externalRef,
      source: o.source,
      channel: o.channel,
      state: o.commercialState,
      total: o.total,
      paymentType: o.paymentType,
      placedAt: o.placedAt,
      scheduledFor: o.scheduledFor,
      customer: customer?.name || customer?.phone ? customer : null,
      address: address?.text ? address : null,
      units: unitsOf.get(o.id) ?? 0,
      delivery: taskOf.get(o.id) ? { deliveryState: taskOf.get(o.id)!.deliveryState, kitchenState: taskOf.get(o.id)!.kitchenState } : null,
      /** Staff can change or cancel it here: taken in Crumb, still accepted, and the driver doesn't have it yet. */
      editable: (TAKEN_SOURCES as readonly string[]).includes(o.source) && o.commercialState === "accepted" && (!taskOf.get(o.id) || ["planning", "assigned", "at_pickup"].includes(taskOf.get(o.id)!.deliveryState)),
    })),
    truncated: rows.length > LIST_LIMIT,
  };
}
