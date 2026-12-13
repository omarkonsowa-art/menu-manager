import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import type { Actor } from "@crumb/core";
import { schema, type Db } from "@menu/db";
import { phoneKey } from "./orders";
import { manualAccept } from "./branch-prep";
import { assertTakingOrders } from "./branch-busy";
import { branchHasZones, quoteDelivery } from "./dispatch-zones";
import { priced, recordOrder, totalOf, type TakenOrder, type TakenResult } from "./order-entry";
import { checkoutReward, confirmRedemption } from "./loyalty-rewards";
import { programForBrand } from "./loyalty-programs";
import { issueTrackingLink } from "./dispatch-track";
import type { MenuStore } from "./store";

const { qrCodes, branches, brands, organizations, coreSettings, coreOrders, coreCustomers, dispatchDeliveryTasks } = schema;

/**
 * Online orders (source crumb_online): guests order from the branch menu, reached through the guest
 * menu worker. Priced from the branch's live menu exactly like staff-taken orders, numbered O-…,
 * cash on delivery, and sent to the Dispatch queue when Dispatch is on.
 */

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/* ---------------------------------------------------------------- delivery fee */

/** What delivering an order to a point costs (minor units). Mirrors quoteDelivery from delivery zones. */
export interface DeliveryQuote {
  deliverable: boolean;
  deliveryFee: number | null;
  /** The zone's minimum order, and how far under it the order is (0 when it's met). */
  minOrder: number | null;
  shortBy: number;
  freeOver: number | null;
  zone: { id: string; nameEn: string; nameAr: string } | null;
}

export interface DeliveryQuoter {
  quote(db: Db, organizationId: string, input: { branchIds: string[]; point: { lat: number; lng: number } | null; subtotal: number }): Promise<DeliveryQuote>;
}

/** No zones at all: every address is deliverable for free (staff call the guest if the fee differs). */
export const noZonesQuoter: DeliveryQuoter = {
  async quote() {
    return { deliverable: true, deliveryFee: 0, minOrder: null, shortBy: 0, freeOver: null, zone: null };
  },
};

/**
 * Delivery zones (Crumb Dispatch): the zone's fee, minimum and free-delivery amount for the guest's pin.
 * A branch with no active zone yet takes orders as before, free; once it has zones, the guest must pin
 * a point inside one.
 */
export const zonesQuoter: DeliveryQuoter = {
  async quote(db, organizationId, input) {
    const hasZones = (await Promise.all(input.branchIds.map((b) => branchHasZones(db, organizationId, b)))).some(Boolean);
    if (!hasZones) return noZonesQuoter.quote(db, organizationId, input);
    if (!input.point) return { deliverable: false, deliveryFee: null, minOrder: null, shortBy: 0, freeOver: null, zone: null };
    const q = await quoteDelivery(db, organizationId, { branchIds: input.branchIds, point: input.point, subtotal: input.subtotal });
    return { deliverable: q.deliverable, deliveryFee: q.deliveryFee, minOrder: q.minOrder, shortBy: q.shortBy, freeOver: q.freeOver, zone: q.zone };
  },
};

/* ---------------------------------------------------------------- the switch */

/** Core setting at branch level: guests may order online from this branch's menu. Off unless set. */
export const ONLINE_ORDERING_SETTING = "orders.online";
/** The guest worker reads this KV key ("1" while on) to show the checkout. Same as keys.ordering in @menu/core. */
export const orderingKey = (branchId: string) => `ordering:${branchId}`;

export async function onlineOrdering(db: Db, organizationId: string, branchId: string): Promise<boolean> {
  const [row] = await db
    .select({ value: coreSettings.value })
    .from(coreSettings)
    .where(and(eq(coreSettings.organizationId, organizationId), eq(coreSettings.key, ONLINE_ORDERING_SETTING), eq(coreSettings.level, "branch"), eq(coreSettings.scopeId, branchId)));
  return row?.value === true;
}

/** Switches online ordering on or off for a branch: the setting first, then the key the guest page reads. */
export async function setOnlineOrdering(db: Db, store: MenuStore, organizationId: string, branchId: string, on: boolean, actorId: string): Promise<void> {
  await db
    .insert(coreSettings)
    .values({ organizationId, key: ONLINE_ORDERING_SETTING, level: "branch", scopeId: branchId, value: on, updatedBy: actorId })
    .onConflictDoUpdate({ target: [coreSettings.key, coreSettings.level, coreSettings.scopeId], set: { value: on, updatedBy: actorId, updatedAt: new Date() } });
  if (on) await store.kv.put(orderingKey(branchId), "1");
  else await store.kv.delete(orderingKey(branchId));
}

/* ---------------------------------------------------------------- guest orders */

/** What the guest page sends. Prices and fees are never taken from it. */
export interface GuestOrder {
  /** The menu's QR token (the guest worker adds it from the page address). */
  qr: string;
  /** The page's language, for messages. */
  lang?: "ar" | "en";
  channel: "delivery" | "pickup";
  customer?: { name?: string | null; phone?: string | null };
  address?: { text?: string | null; area?: string | null; lat?: number | null; lng?: number | null; notes?: string | null } | null;
  items: { itemId: string; quantity: number; optionIds?: string[]; notes?: string | null }[];
  notes?: string | null;
  /** A loyalty reward the signed-in guest reserved (POST /me/loyalty/rewards/:id/redeem), spent as a discount. */
  redemptionId?: string | null;
}

/** The app's signed-in guest (Authorization: Bearer), when there is one. Needed to spend a reward. */
export interface SignedInGuest {
  customerId: string;
  phone: string | null;
}
/** Finds the signed-in guest within the menu's organization (only asked when a reward is sent). */
export type GuestLookup = (organizationId: string) => Promise<SignedInGuest | null>;
const nobody: GuestLookup = async () => null;

export interface GuestQuote {
  subtotal: number;
  /** The reward taken off the food, when the guest sent one that can be used. */
  discount: number;
  deliveryFee: number;
  total: number;
  deliverable: boolean;
  /** Why the order can't go yet (outside the delivery area, under the minimum), for the guest. */
  message?: string;
  /** Why the reward sent can't be used on this order (it still can be placed without it). */
  rewardMessage?: string;
}

/** Orders one phone may place in RECENT_MINUTES before it has to wait (bots, double taps, pranks). */
const RECENT_LIMIT = 3;
const RECENT_MINUTES = 15;

const NOT_HERE = "Online ordering isn't available for this menu";
const SIGN_IN_FOR_REWARD = "Sign in to use a reward";

/** The branch behind a menu link, if guests may order online from it. Table codes are for dine-in, so never. */
async function orderingBranch(db: Db, qr: unknown) {
  if (typeof qr !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(qr)) throw fail(404, NOT_HERE);
  const [row] = await db
    .select({ branchId: branches.id, brandId: branches.brandId, organizationId: brands.organizationId, status: organizations.status })
    .from(qrCodes)
    .innerJoin(branches, eq(branches.id, qrCodes.branchId))
    .innerJoin(brands, eq(brands.id, branches.brandId))
    .innerJoin(organizations, eq(organizations.id, brands.organizationId))
    .where(and(eq(qrCodes.token, qr), eq(qrCodes.active, true), isNull(qrCodes.table)));
  if (!row || row.status !== "active" || !(await onlineOrdering(db, row.organizationId, row.branchId))) throw fail(404, NOT_HERE);
  await assertTakingOrders(db, row.organizationId, row.branchId);
  return row;
}

const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const coord = (v: unknown, lim: number) => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= lim ? v : null);

/** The guest's order as Core takes it: online, cash, as soon as possible. */
function toTaken(branchId: string, b: GuestOrder): TakenOrder {
  if (!b || typeof b !== "object") throw fail(400, "Send the order");
  if (b.channel !== "delivery" && b.channel !== "pickup") throw fail(400, "Choose delivery or pickup");
  const a = b.address;
  const lat = coord(a?.lat, 90);
  const lng = coord(a?.lng, 180);
  return {
    source: "crumb_online",
    branchId,
    channel: b.channel,
    customer: { name: str(b.customer?.name, 200), phone: str(b.customer?.phone, 40) ?? "" },
    address: b.channel === "delivery" && a ? { text: str(a.text, 500) ?? "", area: str(a.area, 200), lat: lat != null && lng != null ? lat : null, lng: lat != null && lng != null ? lng : null, notes: str(a.notes, 500) } : null,
    items: Array.isArray(b.items) ? b.items.map((i) => ({ itemId: String(i?.itemId ?? ""), quantity: i?.quantity, optionIds: Array.isArray(i?.optionIds) ? i.optionIds.filter((x): x is string => typeof x === "string") : [], notes: str(i?.notes, 300) })) : [],
    paymentType: "cash",
    notes: str(b.notes, 1000),
    scheduledFor: null,
  };
}

const money = (n: number) => (n / 100).toFixed(2).replace(/\.00$/, "");

/** Prices the order and settles the delivery fee for its address. */
async function quoted(db: Db, store: MenuStore, quoter: DeliveryQuoter, organizationId: string, taken: TakenOrder, now: Date) {
  const p = await priced(store, taken, now);
  if (taken.channel === "pickup") return { p, quote: { subtotal: p.subtotal, discount: 0, deliveryFee: 0, total: p.subtotal, deliverable: true } satisfies GuestQuote };
  const a = taken.address;
  const point = a?.lat != null && a?.lng != null ? { lat: a.lat, lng: a.lng } : null;
  const q = await quoter.quote(db, organizationId, { branchIds: [taken.branchId], point, subtotal: p.subtotal });
  const fee = q.deliverable ? (q.deliveryFee ?? 0) : 0;
  p.fee = fee;
  const message = !q.deliverable
    ? point
      ? "Sorry, we don't deliver to this location yet"
      : "Pin your location on the map so we can check we deliver there"
    : q.shortBy > 0
      ? `The minimum order for delivery here is ${money(q.minOrder ?? 0)}. Add ${money(q.shortBy)} more`
      : undefined;
  const quote: GuestQuote = { subtotal: p.subtotal, discount: 0, deliveryFee: fee, total: p.subtotal + fee, deliverable: q.deliverable && q.shortBy <= 0, ...(message ? { message } : {}) };
  return { p, quote };
}

/** What the order would cost, before the guest gives their details. */
export async function quoteGuestOrder(db: Db, store: MenuStore, quoter: DeliveryQuoter, b: GuestOrder, now = new Date(), who: GuestLookup = nobody): Promise<GuestQuote> {
  const branch = await orderingBranch(db, b?.qr);
  const taken = toTaken(branch.branchId, b);
  // Pricing wants a phone and an address, which the guest may not have typed yet.
  const draft: TakenOrder = { ...taken, customer: { ...taken.customer, phone: taken.customer.phone || "-" }, address: taken.channel === "delivery" ? { ...taken.address, text: taken.address?.text || "-" } : null };
  const { quote } = await quoted(db, store, quoter, branch.organizationId, draft, now);
  const ar = b.lang !== "en";
  if (quote.message && ar) quote.message = guestArabic(quote.message, 422);
  if (b.redemptionId) {
    // A reward that can't be used here is explained, not refused: the guest can fix the order or drop it.
    try {
      const guest = await who(branch.organizationId);
      if (!guest) throw fail(401, SIGN_IN_FOR_REWARD);
      const programId = await programForBrand(db, branch.brandId);
      if (!programId) throw fail(404, "Redemption not found");
      const { discount } = await checkoutReward(db, programId, guest.customerId, b.redemptionId, quote.subtotal, now);
      quote.discount = discount;
      quote.total = totalOf({ subtotal: quote.subtotal, discount, fee: quote.deliveryFee });
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (!status) throw e;
      quote.rewardMessage = ar ? guestArabic((e as Error).message, status) : (e as Error).message;
    }
  }
  return quote;
}

/** Places a guest's online order. Same pricing as the quote; refused if the address can't be served. */
export async function placeGuestOrder(db: Db, store: MenuStore, quoter: DeliveryQuoter, b: GuestOrder, now = new Date(), who: GuestLookup = nobody): Promise<TakenResult & { placedAt: string; trackToken: string | null }> {
  const branch = await orderingBranch(db, b?.qr);
  const taken = toTaken(branch.branchId, b);
  const redemptionId = b.redemptionId || null;
  const guest = redemptionId ? await who(branch.organizationId) : null;
  if (redemptionId && !guest) throw fail(401, SIGN_IN_FOR_REWARD);
  // A reward belongs to the brand's loyalty program, so another brand's reward can't pay here.
  const programId = redemptionId ? await programForBrand(db, branch.brandId) : null;
  if (redemptionId && !programId) throw fail(404, "Redemption not found");
  // A reward is the account's, so the order goes on the account's phone (and earns there too).
  if (redemptionId && guest?.phone) taken.customer.phone = guest.phone;
  const digits = (taken.customer.phone.match(/\d/g) ?? []).length;
  if (digits < 8 || digits > 15 || !/^[\d\s()+-]+$/.test(taken.customer.phone)) throw fail(400, "Enter a phone number we can call");
  if (!taken.customer.name) throw fail(400, "Enter your name");
  if (taken.channel === "delivery" && !taken.address?.text) throw fail(400, "Enter your delivery address");

  const { p, quote } = await quoted(db, store, quoter, branch.organizationId, taken, now);
  if (!quote.deliverable) throw fail(422, quote.message ?? "Sorry, we can't deliver this order");
  const actor: Actor = { kind: "integration", id: "crumb_online" };
  const key = phoneKey(taken.customer.phone) ?? taken.customer.phone;
  // One phone's orders go one at a time (a lock held to the end of the transaction), so the count
  // below can't be read by two orders at once and let both through.
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`online:${branch.organizationId}:${key}`}))`);
    const [recent] = await tx
      .select({ n: count() })
      .from(coreOrders)
      .innerJoin(coreCustomers, eq(coreCustomers.id, coreOrders.customerId))
      .where(and(eq(coreOrders.organizationId, branch.organizationId), eq(coreOrders.source, "crumb_online"), eq(coreCustomers.phoneKey, key), gt(coreOrders.placedAt, new Date(now.getTime() - RECENT_MINUTES * 60_000))));
    if ((recent?.n ?? 0) >= RECENT_LIMIT) throw fail(429, "You've just placed several orders. Please wait a few minutes, or call the restaurant.");
    const t = tx as unknown as Db;
    // A branch that accepts online orders by hand gets them waiting (pending) until someone does.
    const state = (await manualAccept(t, branch.organizationId, branch.branchId)) ? "pending" : "accepted";
    if (!redemptionId) return recordOrder(t, branch.organizationId, taken, p, actor, now, state);
    // Checked under the guest's loyalty lock, so the same reward can't pay for two orders.
    const { discount } = await checkoutReward(t, programId!, guest!.customerId, redemptionId, p.subtotal, now, { lock: true });
    p.discount = discount;
    const placed = await recordOrder(t, branch.organizationId, taken, p, actor, now, state);
    await confirmRedemption(t, programId!, redemptionId, { orderId: placed.orderId, customerId: guest!.customerId }, now, actor);
    return placed;
  });
  return { ...result, placedAt: now.toISOString(), trackToken: await guestTrackToken(db, branch.organizationId, result.orderId) };
}

/**
 * A tracking link for the guest's own delivery order, so the app can follow it live (GET /track/:token).
 * Only when Dispatch made a delivery task for it. The order is already placed, so a failure here
 * only costs the guest live tracking: it is logged, never thrown.
 */
async function guestTrackToken(db: Db, organizationId: string, orderId: string): Promise<string | null> {
  try {
    const [task] = await db.select({ id: dispatchDeliveryTasks.id }).from(dispatchDeliveryTasks).where(and(eq(dispatchDeliveryTasks.orderId, orderId), eq(dispatchDeliveryTasks.organizationId, organizationId)));
    return task ? (await issueTrackingLink(db, organizationId, task.id, "crumb_online")).token : null;
  } catch (e) {
    console.error(`Issuing a guest tracking link failed: ${(e as Error).message}`);
    return null;
  }
}

/** Arabic for what a guest can be told. Pricing problems name dishes in English, so they get one plain line. */
const AR: Record<string, string> = {
  [NOT_HERE]: "الطلب أونلاين غير متاح لهذا المنيو",
  "Send the order": "تعذّر قراءة الطلب",
  "Send a JSON body": "تعذّر قراءة الطلب",
  "Choose delivery or pickup": "اختر توصيل أو استلام",
  "Enter a phone number we can call": "اكتب رقم موبايل نقدر نتصل بيه",
  "Enter your name": "اكتب اسمك",
  "Enter your delivery address": "اكتب عنوان التوصيل",
  "Add at least one item": "أضف صنفًا واحدًا على الأقل",
  "Add the delivery address": "اكتب عنوان التوصيل",
  "Add the customer's phone number": "اكتب رقم الموبايل",
  "This branch has no published menu yet. Publish it before taking orders.": "الطلب أونلاين غير متاح لهذا المنيو الآن",
  "Sorry, we don't deliver to this location yet": "عذرًا، لا نوصّل إلى هذا المكان حاليًا",
  "Pin your location on the map so we can check we deliver there": "حدّد موقعك على الخريطة لنتأكد أننا نوصّل إليه",
  "Sorry, we can't deliver this order": "عذرًا، لا يمكننا توصيل هذا الطلب",
  "You've just placed several orders. Please wait a few minutes, or call the restaurant.": "لقد أرسلت عدة طلبات للتو. انتظر بضع دقائق أو اتصل بالمطعم.",
  [SIGN_IN_FOR_REWARD]: "سجّل الدخول لاستخدام المكافأة",
  "Redemption not found": "لم نجد هذه المكافأة",
  "Rewards aren't available here yet": "المكافآت غير متاحة هنا بعد",
  "Your reward hold ran out. Choose the reward again": "انتهت مدة حجز المكافأة. اخترها مرة أخرى",
  "This reward is used at the restaurant, not online": "هذه المكافأة تُستخدم في المطعم وليس أونلاين",
  "This reward was cancelled": "تم إلغاء هذه المكافأة",
  "This reward was expired": "انتهت صلاحية هذه المكافأة",
  "This reward was reversed": "تم استرجاع هذه المكافأة",
  "This reward was already used": "تم استخدام هذه المكافأة بالفعل",
};

export function guestArabic(message: string, status: number): string {
  if (AR[message]) return AR[message];
  const min = message.match(/^The minimum order for delivery here is ([\d.]+)\. Add ([\d.]+) more$/);
  if (min) return `الحد الأدنى لطلب التوصيل هنا ${min[1]}. أضف ${min[2]} أخرى`;
  const busy = message.match(/^The kitchen is busy right now\. Try again in (\d+) min$/);
  if (busy) return `المطبخ مشغول الآن. حاول مرة أخرى بعد ${busy[1]} دقيقة`;
  const more = message.match(/^Add ([\d.]+) more to use this reward$/);
  if (more) return `أضف ${more[1]} أخرى لاستخدام هذه المكافأة`;
  if (status === 422) return "بعض الأصناف أو الاختيارات لم تعد متاحة. راجع طلبك وحاول مرة أخرى.";
  return "تعذّر إرسال الطلب. راجع البيانات وحاول مرة أخرى.";
}
