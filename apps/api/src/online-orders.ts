import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import type { Actor } from "@crumb/core";
import { schema, type Db } from "@menu/db";
import { phoneKey } from "./orders";
import { manualAccept } from "./branch-prep";
import { assertTakingOrders } from "./branch-busy";
import { branchHasZones, quoteDelivery } from "./dispatch-zones";
import { priced, recordOrder, totalOf, type Priced, type TakenOrder, type TakenResult } from "./order-entry";
import { checkoutReward, confirmRedemption } from "./loyalty-rewards";
import { programForBrand } from "./loyalty-programs";
import { issueTrackingLink } from "./dispatch-track";
import { newId } from "./ids";
import { PAY_METHODS, type PayMethod, type PaymentProvider, type PaymentsConfig } from "./payments";
import { cardToken, cardUsed } from "./saved-cards";
import type { MenuStore } from "./store";

const { qrCodes, branches, brands, organizations, coreSettings, coreOrders, coreCustomers, corePayments, dispatchDeliveryTasks } = schema;

/**
 * Online orders (source crumb_online): guests order from the branch menu, reached through the guest
 * menu worker. Priced from the branch's live menu exactly like staff-taken orders, numbered O-…,
 * and sent to the Dispatch queue when Dispatch is on. Cash on delivery, or paid online first
 * (payments.ts): then the order is only recorded once the payment provider confirms the money.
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
  /** cash (on delivery or at pickup, the default) or online (card, wallet or Apple Pay before the order goes in). */
  payment?: "cash" | "online";
  /** How the guest pays online, from the quote's payMethods (card when left out). */
  method?: PayMethod;
  /** Card: one of the signed-in guest's saved cards (GET /me/cards), to pay with it without typing it. */
  cardId?: string | null;
  /** Where the guest comes back after paying online: the web menu (default) or the app (mabroom://payment). */
  returnTo?: "web" | "app";
}

/** The app's signed-in guest (Authorization: Bearer), when there is one. Needed to spend a reward or keep a card. */
export interface SignedInGuest {
  customerId: string;
  phone: string | null;
  email?: string | null;
}
/** Finds the signed-in guest within the menu's organization (asked for rewards and online payments). */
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
  /** true when the guest may pay online here (a payment provider is set up); left out when cash only. */
  payOnline?: boolean;
  /** The ways to pay online, in the order to list them (card, apple_pay, wallet). */
  payMethods?: PayMethod[];
}

/** Orders one phone may place in RECENT_MINUTES before it has to wait (bots, double taps, pranks). */
const RECENT_LIMIT = 3;
const RECENT_MINUTES = 15;
/** Online checkouts one phone may open in RECENT_MINUTES (a declined card is retried, so a few more than orders). */
const RECENT_CHECKOUTS = 6;
const TOO_MANY = "You've just placed several orders. Please wait a few minutes, or call the restaurant.";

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

/** Checks a guest's order and prices it, delivery fee included; refused if the address can't be served. */
async function prepareGuestOrder(db: Db, store: MenuStore, quoter: DeliveryQuoter, b: GuestOrder, now: Date, who: GuestLookup) {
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
  const key = phoneKey(taken.customer.phone) ?? taken.customer.phone;
  return { branch, taken, redemptionId, guest, programId, p, key };
}

const ONLINE_ACTOR: Actor = { kind: "integration", id: "crumb_online" };

/** Places a guest's cash order. Same pricing as the quote; refused if the address can't be served. */
export async function placeGuestOrder(db: Db, store: MenuStore, quoter: DeliveryQuoter, b: GuestOrder, now = new Date(), who: GuestLookup = nobody): Promise<TakenResult & { placedAt: string; trackToken: string | null }> {
  const { branch, taken, redemptionId, guest, programId, p, key } = await prepareGuestOrder(db, store, quoter, b, now, who);
  const actor = ONLINE_ACTOR;
  // One phone's orders go one at a time (a lock held to the end of the transaction), so the count
  // below can't be read by two orders at once and let both through.
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`online:${branch.organizationId}:${key}`}))`);
    const [recent] = await tx
      .select({ n: count() })
      .from(coreOrders)
      .innerJoin(coreCustomers, eq(coreCustomers.id, coreOrders.customerId))
      .where(and(eq(coreOrders.organizationId, branch.organizationId), eq(coreOrders.source, "crumb_online"), eq(coreCustomers.phoneKey, key), gt(coreOrders.placedAt, new Date(now.getTime() - RECENT_MINUTES * 60_000))));
    if ((recent?.n ?? 0) >= RECENT_LIMIT) throw fail(429, TOO_MANY);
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

/* ---------------------------------------------------------------- paying online */

/** The priced order a payment waits with (core.payments.draft), recorded as it is once paid. */
export interface PaymentDraft {
  taken: TakenOrder;
  p: Priced;
  redemptionId: string | null;
  programId: string | null;
  customerId: string | null;
  /** The saved card the guest paid with, marked as last used once paid. */
  cardId?: string | null;
  /** Where the guest comes back to after the checkout. */
  returnUrl: string;
  /** Issued once the order is recorded, for the guest's live tracking (GET /public/payments/:id). */
  trackToken?: string | null;
}

export interface GuestCheckout {
  paymentId: string;
  /** The provider's hosted page the guest opens to pay. */
  checkoutUrl: string;
  /** To pay inside our own checkout (Paymob Pixel or native SDK) rather than on checkoutUrl. */
  embed?: { provider: string; publicKey: string; clientSecret: string };
  subtotal: number;
  discount: number;
  deliveryFee: number;
  total: number;
}

const NO_ONLINE = "Online payment isn't available here. Choose cash";
const NO_METHOD = "This way to pay isn't available here. Choose another";

/**
 * Starts paying online for a guest's order: prices it like placeGuestOrder, keeps it with the payment
 * and opens the provider's checkout. Nothing reaches the branch until settlePayment hears it was paid.
 */
export async function startGuestPayment(db: Db, store: MenuStore, quoter: DeliveryQuoter, payments: PaymentsConfig | undefined, guestBaseUrl: string, b: GuestOrder, now = new Date(), who: GuestLookup = nobody): Promise<GuestCheckout> {
  if (!payments) throw fail(400, NO_ONLINE);
  const method: PayMethod = b.method ?? "card";
  if (!PAY_METHODS.includes(method) || !payments.provider.methods.includes(method)) throw fail(400, NO_METHOD);
  const { branch, taken, redemptionId, guest: forReward, programId, p, key } = await prepareGuestOrder(db, store, quoter, b, now, who);
  taken.paymentType = "online";
  // Signed in: the payment is the account's, so a card saved in it is kept for them.
  const guest = forReward ?? (await who(branch.organizationId));
  const cardId = method === "card" && typeof b.cardId === "string" && b.cardId ? b.cardId : null;
  if (cardId && !guest) throw fail(401, "Sign in again");
  const tokens = cardId ? [await cardToken(db, guest!.customerId, payments.provider.name, cardId)] : [];
  // The reward is checked now and taken for good once paid (its hold is long enough for a checkout).
  if (redemptionId) p.discount = (await checkoutReward(db, programId!, guest!.customerId, redemptionId, p.subtotal, now)).discount;
  const total = totalOf(p);
  if (total <= 0) throw fail(400, "There's nothing to pay online for this order. Choose cash");
  const [recent] = await db
    .select({ n: count() })
    .from(corePayments)
    .where(and(eq(corePayments.organizationId, branch.organizationId), eq(corePayments.phoneKey, key), gt(corePayments.createdAt, new Date(now.getTime() - RECENT_MINUTES * 60_000))));
  if ((recent?.n ?? 0) >= RECENT_CHECKOUTS) throw fail(429, TOO_MANY);

  const id = newId("pay");
  const returnUrl = b.returnTo === "app" ? `mabroom://payment?id=${id}` : `${guestBaseUrl.replace(/\/$/, "")}/m/${encodeURIComponent(String(b.qr))}?payment=${id}`;
  const draft: PaymentDraft = { taken, p, redemptionId, programId, customerId: guest?.customerId ?? null, cardId, returnUrl };
  await db.insert(corePayments).values({ id, organizationId: branch.organizationId, branchId: branch.branchId, provider: payments.provider.name, amount: total, currency: "EGP", phoneKey: key, draft, createdAt: now, updatedAt: now });
  try {
    const checkout = await payments.provider.createCheckout({
      paymentId: id,
      method,
      amount: total,
      currency: "EGP",
      // The provider ties saved cards to the email: each account gets its own (theirs, else ours with
      // their id), so no guest is ever shown another's card. No account: no card is kept anyway.
      customer: { name: taken.customer.name ?? "Guest", phone: taken.customer.phone, email: guest ? guest.email || `no-reply+${guest.customerId}@crumblabs.app` : null },
      ...(tokens.length ? { cardTokens: tokens } : {}),
      // Lines as charged; the delivery fee and any reward are lines too, so they add up to the total.
      items: [
        ...p.items.map((l) => ({ name: l.name, amount: l.unitPrice, quantity: l.quantity })),
        ...(p.fee ? [{ name: "Delivery", amount: p.fee, quantity: 1 }] : []),
        ...(Math.min(p.discount, p.subtotal) ? [{ name: "Reward", amount: -Math.min(p.discount, p.subtotal), quantity: 1 }] : []),
      ],
      returnUrl,
      notifyUrl: `${payments.apiBaseUrl.replace(/\/$/, "")}/api/public/payments/${payments.provider.name}/callback`,
    });
    await db.update(corePayments).set({ providerRef: checkout.providerRef, updatedAt: new Date() }).where(eq(corePayments.id, id));
    return { paymentId: id, checkoutUrl: checkout.checkoutUrl, ...(checkout.embed ? { embed: checkout.embed } : {}), subtotal: p.subtotal, discount: Math.min(p.discount, p.subtotal), deliveryFee: p.fee, total };
  } catch (e) {
    await db.update(corePayments).set({ state: "failed", failureReason: "Checkout couldn't be opened", updatedAt: new Date() }).where(eq(corePayments.id, id));
    throw e;
  }
}

export interface PaymentResult {
  outcome: "paid" | "failed" | "pending" | "refunded";
  amount: number;
  currency: string;
  transactionRef?: string | null;
  method?: string | null;
  reason?: string | null;
}

type PaymentRow = typeof corePayments.$inferSelect;

/**
 * Records what the provider said about a payment. Paid: the order is recorded (once, however often the
 * provider repeats itself), with payment type online, so Dispatch has nothing to collect. Failed: the
 * guest can try again from the menu; nothing reached the branch. A paid amount that differs from the
 * order's is never accepted: it is kept as failed with the reason, for staff to refund.
 */
export async function settlePayment(db: Db, find: { id?: string | null; provider: string; providerRef?: string | null }, r: PaymentResult, now = new Date()): Promise<PaymentRow | null> {
  const where = find.id ? and(eq(corePayments.id, find.id), eq(corePayments.provider, find.provider)) : find.providerRef ? and(eq(corePayments.provider, find.provider), eq(corePayments.providerRef, find.providerRef)) : null;
  if (!where) return null;
  const settled = await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    const [pay] = await t.select().from(corePayments).where(where).for("update");
    if (pay && r.outcome === "refunded") return recordRefund(t, pay, { ref: r.transactionRef ?? `${pay.id}_${now.getTime()}`, amount: r.amount, by: null, reason: null }, now);
    if (!pay || pay.state === "paid" || pay.state === "refunded" || r.outcome === "pending") return pay ?? null;
    const extra = { transactionRef: r.transactionRef ?? pay.transactionRef, method: r.method ?? pay.method, updatedAt: now };
    if (r.outcome === "failed") {
      const [row] = await t.update(corePayments).set({ ...extra, state: "failed", failureReason: r.reason?.slice(0, 300) || "Declined" }).where(eq(corePayments.id, pay.id)).returning();
      return row!;
    }
    if (r.amount !== pay.amount || r.currency.toUpperCase() !== pay.currency) {
      console.error(`Payment ${pay.id}: paid ${r.amount} ${r.currency}, expected ${pay.amount} ${pay.currency}`);
      const [row] = await t.update(corePayments).set({ ...extra, state: "failed", failureReason: `Paid ${r.amount} ${r.currency}, expected ${pay.amount} ${pay.currency}: refund it` }).where(eq(corePayments.id, pay.id)).returning();
      return row!;
    }
    const draft = pay.draft as PaymentDraft;
    const state = (await manualAccept(t, pay.organizationId, pay.branchId)) ? "pending" : "accepted";
    const placed = await recordOrder(t, pay.organizationId, draft.taken, draft.p, ONLINE_ACTOR, now, state);
    if (draft.redemptionId && draft.programId && draft.customerId) {
      // Timed as when the guest started paying, so a slow checkout doesn't lose the reward they paid with.
      try {
        await confirmRedemption(t, draft.programId, draft.redemptionId, { orderId: placed.orderId, customerId: draft.customerId }, pay.createdAt, ONLINE_ACTOR);
      } catch (e) {
        console.error(`Payment ${pay.id}: reward ${draft.redemptionId} not confirmed: ${(e as Error).message}`);
      }
    }
    const [row] = await t.update(corePayments).set({ ...extra, state: "paid", paidAt: now, orderId: placed.orderId }).where(eq(corePayments.id, pay.id)).returning();
    return row!;
  });
  if (settled?.state === "paid" && settled.orderId && (settled.draft as PaymentDraft).trackToken === undefined) {
    const cardId = (settled.draft as PaymentDraft).cardId;
    if (cardId) await cardUsed(db, cardId, now).catch((e) => console.error(`Card ${cardId}: last use not kept: ${(e as Error).message}`));
    const trackToken = await guestTrackToken(db, settled.organizationId, settled.orderId);
    const draft = { ...(settled.draft as PaymentDraft), trackToken };
    await db.update(corePayments).set({ draft }).where(eq(corePayments.id, settled.id));
    return { ...settled, draft };
  }
  return settled;
}

/**
 * Adds a refund to a paid payment, once per provider refund (callbacks repeat). Refunded in full: the
 * payment's state turns refunded. The order itself stays as it is: cancelling it is a separate step.
 */
async function recordRefund(t: Db, pay: PaymentRow, f: { ref: string; amount: number; by: string | null; reason: string | null }, now: Date): Promise<PaymentRow> {
  if (pay.state !== "paid" && pay.state !== "refunded") return pay;
  if (pay.refunds.some((x) => x.ref === f.ref)) return pay;
  const refunded = Math.min(pay.amount, pay.refunded + Math.max(0, f.amount));
  const refunds = [...pay.refunds, { ref: f.ref, amount: f.amount, at: now.toISOString(), by: f.by, reason: f.reason }];
  const [row] = await t
    .update(corePayments)
    .set({ refunded, refunds, state: refunded >= pay.amount ? "refunded" : pay.state, updatedAt: now })
    .where(eq(corePayments.id, pay.id))
    .returning();
  return row!;
}

/** An order's online payment, for staff (the order screen and the branch board). */
export interface OrderPayment {
  id: string;
  provider: string;
  method: string | null;
  state: "pending" | "paid" | "failed" | "refunded";
  amount: number;
  refunded: number;
  currency: string;
  paidAt: string | null;
  refunds: { amount: number; at: string; reason: string | null }[];
}

const asOrderPayment = (p: PaymentRow): OrderPayment => ({
  id: p.id,
  provider: p.provider,
  method: p.method,
  state: p.state,
  amount: p.amount,
  refunded: p.refunded,
  currency: p.currency,
  paidAt: p.paidAt?.toISOString() ?? null,
  refunds: p.refunds.map((x) => ({ amount: x.amount, at: x.at, reason: x.reason })),
});

/** The online payment behind an order, or null when it was paid otherwise (cash, POS). */
export async function orderPayment(db: Db, organizationId: string, orderId: string): Promise<OrderPayment | null> {
  const [pay] = await db.select().from(corePayments).where(and(eq(corePayments.organizationId, organizationId), eq(corePayments.orderId, orderId)));
  return pay ? asOrderPayment(pay) : null;
}

/**
 * Staff give money back for an order paid online (orders.refund): all of what's left by default, or
 * part of it. The provider refunds first; only then is it written down, so a refund that failed at
 * the provider is never shown as given back.
 */
export async function refundOrder(db: Db, provider: PaymentProvider | undefined, organizationId: string, orderId: string, b: { amount?: unknown; reason?: unknown }, userId: string, now = new Date()): Promise<OrderPayment> {
  const [pay] = await db.select().from(corePayments).where(and(eq(corePayments.organizationId, organizationId), eq(corePayments.orderId, orderId)));
  if (!pay) throw fail(404, "This order wasn't paid online");
  if (pay.state !== "paid") throw fail(409, pay.state === "refunded" ? "This order was already refunded in full" : "This payment can't be refunded");
  if (!provider || provider.name !== pay.provider) throw fail(409, "Online payments aren't set up here, so it can't be refunded from Crumb");
  if (!pay.transactionRef) throw fail(409, "The payment has no transaction to refund. Refund it in the provider's dashboard");
  const left = pay.amount - pay.refunded;
  const amount = b.amount == null ? left : Number(b.amount);
  if (!Number.isInteger(amount) || amount <= 0) throw fail(400, "Enter the amount to refund");
  if (amount > left) throw fail(400, "That's more than is left to refund");
  const reason = typeof b.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 300) : null;
  const done = await provider.refund(pay.transactionRef, amount);
  const row = await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    const [fresh] = await t.select().from(corePayments).where(eq(corePayments.id, pay.id)).for("update");
    return recordRefund(t, fresh!, { ref: done.ref, amount: done.amount, by: userId, reason }, now);
  });
  return asOrderPayment(row);
}

export interface GuestPaymentStatus {
  state: "pending" | "paid" | "failed" | "refunded";
  total: number;
  /** Once paid: the order, as POST /public/orders answers for a cash order. */
  order: { number: string; subtotal: number; discount: number; deliveryFee: number; total: number; placedAt: string; trackToken: string | null } | null;
}

/** What the guest sees on coming back from the checkout. The payment id is the key (random, from POST /public/payments). */
export async function guestPaymentStatus(db: Db, id: string): Promise<GuestPaymentStatus> {
  if (!/^pay_[a-z0-9]{8,32}$/.test(id)) throw fail(404, "Payment not found");
  const [pay] = await db.select().from(corePayments).where(eq(corePayments.id, id));
  if (!pay) throw fail(404, "Payment not found");
  const [o] = pay.orderId ? await db.select().from(coreOrders).where(eq(coreOrders.id, pay.orderId)) : [];
  return {
    state: pay.state,
    total: pay.amount,
    order: o ? { number: o.externalRef, subtotal: o.subtotal, discount: o.discount, deliveryFee: o.deliveryFee, total: o.total, placedAt: o.placedAt.toISOString(), trackToken: (pay.draft as PaymentDraft).trackToken ?? null } : null,
  };
}

/** The test provider's page: settles a test payment as paid or declined, as the guest picks. */
export async function settleTestPayment(db: Db, id: string, paid: boolean, now = new Date()): Promise<{ row: PaymentRow; returnUrl: string } | null> {
  const [pay] = await db.select().from(corePayments).where(and(eq(corePayments.id, id), eq(corePayments.provider, "test")));
  if (!pay) return null;
  const row = await settlePayment(db, { id, provider: "test" }, paid ? { outcome: "paid", amount: pay.amount, currency: pay.currency, method: "test", transactionRef: `test_${id}` } : { outcome: "failed", amount: 0, currency: pay.currency, reason: "Declined on the test page" }, now);
  return row ? { row, returnUrl: (pay.draft as PaymentDraft).returnUrl } : null;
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
  "Sign in again": "سجّل دخول تاني",
  "Card not found": "الكارت ده مش محفوظ. اختار كارت تاني أو ادفع بكارت جديد",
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
  [NO_ONLINE]: "الدفع أونلاين غير متاح هنا. اختر الدفع كاش",
  [NO_METHOD]: "طريقة الدفع هذه غير متاحة هنا. اختر طريقة أخرى",
  "There's nothing to pay online for this order. Choose cash": "لا يوجد مبلغ للدفع أونلاين لهذا الطلب. اختر الدفع كاش",
  "Online payment isn't available right now. Choose cash or try again": "الدفع أونلاين غير متاح الآن. اختر الدفع كاش أو حاول مرة أخرى",
  "Payment not found": "لم نجد هذا الدفع",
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
