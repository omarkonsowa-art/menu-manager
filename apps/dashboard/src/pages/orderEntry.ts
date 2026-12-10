import { DEFAULT_TIMEZONE, groupLimits, menuAt, priceAt, priceLine, type Localized, type MenuSnapshot, type SnapshotProduct } from "@menu/core";

/**
 * The order entry screen's model (Mabroom delivery, Milestone 1): a cart of Crumb dishes with their
 * picks, priced the same way the server prices the order (priceLine on the live menu), so the total
 * staff read out is the total the order gets.
 */

export interface CartLine {
  /** Stable key: the dish and its picks, so the same dish with the same picks adds to one line. */
  key: string;
  itemId: string;
  optionIds: string[];
  quantity: number;
  notes: string;
}

export interface PricedCartLine extends CartLine {
  name: Localized;
  optionNames: Localized[];
  unitPrice: number | null;
  lineTotal: number;
  problems: string[];
}

export const lineKey = (itemId: string, optionIds: readonly string[]) => [itemId, ...[...optionIds].sort()].join("|");

/** Adds one dish with its picks: a matching line (same dish, same picks, no notes) just counts up. */
export function addLine(cart: CartLine[], itemId: string, optionIds: string[], quantity = 1): CartLine[] {
  const key = lineKey(itemId, optionIds);
  const same = cart.find((l) => lineKey(l.itemId, l.optionIds) === key && !l.notes);
  if (same) return cart.map((l) => (l === same ? { ...l, quantity: Math.min(99, l.quantity + quantity) } : l));
  return [...cart, { key: `${key}#${cart.length}-${Date.now().toString(36)}`, itemId, optionIds, quantity, notes: "" }];
}

export const setQuantity = (cart: CartLine[], key: string, quantity: number) =>
  quantity < 1 ? cart.filter((l) => l.key !== key) : cart.map((l) => (l.key === key ? { ...l, quantity: Math.min(99, Math.floor(quantity)) } : l));

export const setNotes = (cart: CartLine[], key: string, notes: string) => cart.map((l) => (l.key === key ? { ...l, notes } : l));

const tzOf = (menu: MenuSnapshot) => menu.branch.timezone ?? DEFAULT_TIMEZONE;

/** Each line priced from the live menu at the order's time; lines the menu can't sell carry their problems. */
export function priceCart(menu: MenuSnapshot, cart: CartLine[], at: Date): { lines: PricedCartLine[]; subtotal: number; problems: string[] } {
  const offered = new Set(menuAt(menu, at).categories.flatMap((c) => c.productIds));
  const lines = cart.map((l): PricedCartLine => {
    const p = menu.products[l.itemId];
    if (!p) return { ...l, name: { en: "Removed dish", ar: "صنف محذوف" }, optionNames: [], unitPrice: null, lineTotal: 0, problems: ["This dish is no longer on the menu"] };
    const { line, problems } = priceLine(p, l.optionIds, priceAt(p, at, tzOf(menu)));
    const notNow = offered.has(p.id) ? [] : [`${p.name.en || p.name.ar} isn't offered at that time`];
    const optionNames = p.optionGroups.flatMap((g) => g.options.filter((o) => l.optionIds.includes(o.id)).map((o) => o.name));
    return { ...l, name: p.name, optionNames, unitPrice: line?.unitPrice ?? null, lineTotal: (line?.unitPrice ?? 0) * l.quantity, problems: [...notNow, ...problems] };
  });
  return { lines, subtotal: lines.reduce((n, l) => n + l.lineTotal, 0), problems: lines.flatMap((l) => l.problems) };
}

/** Dishes to pick from now: the sections on at that time, filtered by a search in either language. */
export function menuSections(menu: MenuSnapshot, at: Date, search: string): { id: string; name: Localized; products: SnapshotProduct[] }[] {
  const q = search.trim().toLowerCase();
  const hit = (p: SnapshotProduct) => !q || p.name.en.toLowerCase().includes(q) || p.name.ar.includes(q);
  return menuAt(menu, at)
    .categories.map((c) => ({ id: c.id, name: c.name, products: c.productIds.map((id) => menu.products[id]!).filter((p) => p && hit(p)) }))
    .filter((c) => c.products.length);
}

/** A dish's card price now (the cheapest full pick), for the menu list. */
export const cardPrice = (menu: MenuSnapshot, p: SnapshotProduct, at: Date) => priceAt(p, at, tzOf(menu)).displayPrice;

/** Whether a dish goes straight on the order with one tap: nothing to choose. */
export const needsPicks = (p: SnapshotProduct) => p.optionGroups.some((g) => g.options.length > 0);

/** Toggles one option inside its group, keeping to the group's limits (a single-choice group swaps). */
export function togglePick(p: SnapshotProduct, picks: string[], optionId: string): string[] {
  const g = p.optionGroups.find((x) => x.options.some((o) => o.id === optionId));
  if (!g) return picks;
  const inGroup = picks.filter((id) => g.options.some((o) => o.id === id));
  if (picks.includes(optionId)) return picks.filter((id) => id !== optionId);
  const { max } = groupLimits(g);
  if (max === 1) return [...picks.filter((id) => !inGroup.includes(id)), optionId];
  if (max !== null && inGroup.length >= max) return picks;
  return [...picks, optionId];
}

/** The order as the API takes it. */
export interface OrderDraft {
  source: "phone" | "whatsapp";
  channel: "delivery" | "pickup";
  phone: string;
  name: string;
  address: string;
  area: string;
  addressNotes: string;
  /** The address's pin, when staff found it on the map or pasted a location; null otherwise. */
  pin: { lat: number; lng: number } | null;
  deliveryFee: number;
  paymentType: "cash" | "card";
  notes: string;
  /** "" for as soon as possible, else a local datetime-local value (YYYY-MM-DDTHH:mm). */
  scheduledFor: string;
}

export const emptyDraft = (): OrderDraft => ({ source: "phone", channel: "delivery", phone: "", name: "", address: "", area: "", addressNotes: "", pin: null, deliveryFee: 0, paymentType: "cash", notes: "", scheduledFor: "" });

/** What's missing before the order can be sent, in the order staff fill the screen. */
export function draftProblems(d: OrderDraft, cart: CartLine[]): string[] {
  const out: string[] = [];
  if (d.phone.replace(/\D/g, "").length < 8) out.push("Add the customer's phone number");
  if (d.channel === "delivery" && !d.address.trim()) out.push("Add the delivery address");
  if (!cart.length) out.push("Add at least one item");
  return out;
}

export function orderBody(branchId: string, d: OrderDraft, cart: CartLine[]) {
  const delivery = d.channel === "delivery";
  return {
    source: d.source,
    branchId,
    channel: d.channel,
    customer: { name: d.name.trim() || null, phone: d.phone.trim() },
    address: delivery ? { text: d.address.trim(), area: d.area.trim() || null, lat: d.pin?.lat ?? null, lng: d.pin?.lng ?? null, notes: d.addressNotes.trim() || null } : null,
    items: cart.map((l) => ({ itemId: l.itemId, quantity: l.quantity, optionIds: l.optionIds, notes: l.notes.trim() || null })),
    deliveryFee: delivery ? d.deliveryFee : 0,
    paymentType: d.paymentType,
    notes: d.notes.trim() || null,
    scheduledFor: d.scheduledFor ? new Date(d.scheduledFor).toISOString() : null,
  };
}

/** The time the order is priced for: its scheduled time, or now. */
export const orderTime = (d: OrderDraft, now = new Date()) => (d.scheduledFor && !Number.isNaN(new Date(d.scheduledFor).getTime()) ? new Date(d.scheduledFor) : now);

/** One of a customer's saved addresses, as the lookup answers it. */
export interface SavedAddress {
  id: string;
  text: string;
  area: string | null;
  lat: number | null;
  lng: number | null;
  notes: string | null;
  lastUsedAt: string | null;
}

/** The draft fields a saved address fills in, its pin included. */
export const fromSaved = (a: SavedAddress): Partial<OrderDraft> => ({ address: a.text, area: a.area ?? "", addressNotes: a.notes ?? "", pin: a.lat != null && a.lng != null ? { lat: a.lat, lng: a.lng } : null });

const inRange = (lat: number, lng: number) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * A point from what a customer sends on WhatsApp or staff paste: a Google or Apple Maps link with
 * coordinates in it, or plain "lat, lng". Short links (maps.app.goo.gl) hide the point, so they give
 * null and staff search or place the pin instead.
 */
export function parseLocation(text: string): { lat: number; lng: number } | null {
  let s = text.trim();
  if (!s) return null;
  try {
    s = decodeURIComponent(s);
  } catch {
    // Keep the text as it came.
  }
  const num = String.raw`(-?\d{1,3}(?:\.\d+)?)`;
  const tries = [
    // The place itself in a Google Maps link (the @ part is only where the map was looking).
    new RegExp(String.raw`!3d${num}!4d${num}`),
    new RegExp(String.raw`[?&](?:q|query|ll|daddr|destination|sll)=(?:loc:)?${num}\s*,\s*${num}`),
    new RegExp(String.raw`/place/${num}\s*,\s*${num}`),
    new RegExp(String.raw`@${num},${num}`),
    new RegExp(String.raw`^${num}\s*[, ]\s*${num}$`),
  ];
  for (const re of tries) {
    const m = re.exec(s);
    if (!m) continue;
    const lat = Number(m[1]);
    const lng = Number(m[2]);
    if (inRange(lat, lng)) return { lat: round6(lat), lng: round6(lng) };
  }
  return null;
}

/** A link that opens the pin in Google Maps, for the slip and for checking. */
export const mapsLink = (p: { lat: number; lng: number }) => `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`;

/** A customer lookup result, as the API answers it. */
export interface CustomerLookup {
  customer: { id: string; name: string | null; phone: string | null } | null;
  addresses: SavedAddress[];
  orders: { id: string; number: string; branchId: string; branchName: string; total: number; placedAt: string; state: string; items: { itemId: string | null; name: string; quantity: number; options: { optionId: string | null; name: string }[] }[] }[];
  orderCount: number;
}

/** A past order as cart lines, keeping only dishes and picks the live menu still has. Returns what was left out. */
export function repeatOrder(menu: MenuSnapshot, past: CustomerLookup["orders"][number]): { cart: CartLine[]; skipped: string[] } {
  let cart: CartLine[] = [];
  const skipped: string[] = [];
  for (const i of past.items) {
    const p = i.itemId ? menu.products[i.itemId] : undefined;
    if (!p) {
      skipped.push(i.name);
      continue;
    }
    const known = new Set(p.optionGroups.flatMap((g) => g.options.map((o) => o.id)));
    const picks = i.options.map((o) => o.optionId).filter((id): id is string => !!id && known.has(id));
    cart = addLine(cart, p.id, picks, i.quantity);
  }
  return { cart, skipped };
}

/** A taken order as GET /orders/:id answers it: what an edit starts from. */
export interface OrderToEdit {
  source: string;
  channel: string;
  commercialState: string;
  deliveryFee: number;
  paymentType: string | null;
  scheduledFor: string | null;
  notes: string | null;
  customer: { name: string | null; phone: string | null } | null;
  address: { text: string; area: string | null; lat: number | null; lng: number | null; notes: string | null } | null;
  delivery: { deliveryState: string } | null;
  items: { itemId?: string | null; name: string; quantity: number; notes: string | null; options: { optionId?: string | null }[] }[];
}

/** Whether staff can still change or cancel an order here: taken in Crumb, open, and the driver doesn't have it yet (as the API decides). */
export const canChange = (o: Pick<OrderToEdit, "source" | "commercialState" | "delivery">) =>
  (o.source === "phone" || o.source === "whatsapp") && o.commercialState === "accepted" && (!o.delivery || ["planning", "assigned", "at_pickup"].includes(o.delivery.deliveryState));

/** A datetime-local value (YYYY-MM-DDTHH:mm, local time) for an instant. */
const localInput = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/**
 * The screen's draft and cart for changing a taken order. Lines keep their notes; a dish or choice no
 * longer on the live menu is left out and named in `skipped`, since the order is re-priced from it.
 */
export function editFromOrder(menu: MenuSnapshot, o: OrderToEdit): { draft: OrderDraft; cart: CartLine[]; skipped: string[] } {
  const a = o.address;
  const draft: OrderDraft = {
    source: o.source === "whatsapp" ? "whatsapp" : "phone",
    channel: o.channel === "pickup" ? "pickup" : "delivery",
    phone: o.customer?.phone ?? "",
    name: o.customer?.name ?? "",
    address: a?.text ?? "",
    area: a?.area ?? "",
    addressNotes: a?.notes ?? "",
    pin: a?.lat != null && a.lng != null ? { lat: a.lat, lng: a.lng } : null,
    deliveryFee: o.deliveryFee,
    paymentType: o.paymentType === "card" ? "card" : "cash",
    notes: o.notes ?? "",
    scheduledFor: o.scheduledFor ? localInput(o.scheduledFor) : "",
  };
  const cart: CartLine[] = [];
  const skipped: string[] = [];
  for (const [n, i] of o.items.entries()) {
    const p = i.itemId ? menu.products[i.itemId] : undefined;
    if (!p) {
      skipped.push(i.name);
      continue;
    }
    const known = new Set(p.optionGroups.flatMap((g) => g.options.map((x) => x.id)));
    const optionIds = i.options.map((x) => x.optionId).filter((id): id is string => !!id && known.has(id));
    cart.push({ key: `${lineKey(p.id, optionIds)}#edit-${n}`, itemId: p.id, optionIds, quantity: i.quantity, notes: i.notes ?? "" });
  }
  return { draft, cart, skipped };
}

/** What GET /dispatch/delivery-quote answers for the order's pin and basket. */
export interface DeliveryQuote {
  hasZones: boolean;
  deliverable: boolean;
  zone: { id: string; nameEn: string; nameAr: string } | null;
  deliveryFee: number | null;
  minOrder: number | null;
  shortBy: number;
  freeOver: number | null;
}

/**
 * The fee the order goes out with, as the server will charge it: the zone's when the branch has zones
 * and the address is pinned, else what staff typed. `problem` stops the order (the server refuses it
 * too): outside every zone, or under the zone's minimum.
 */
export function zoneFee(quote: DeliveryQuote | null, typed: number): { fee: number; fromZone: boolean; problem: { text: string; values?: Record<string, string | number> } | null } {
  if (!quote?.hasZones) return { fee: typed, fromZone: false, problem: null };
  if (!quote.deliverable) return { fee: typed, fromZone: false, problem: { text: "This address is outside the branch's delivery zones" } };
  const fee = quote.deliveryFee ?? 0;
  if (quote.shortBy > 0 && quote.minOrder != null) return { fee, fromZone: true, problem: { text: "The minimum order here is {min}. Add {short} more.", values: { min: quote.minOrder, short: quote.shortBy } } };
  return { fee, fromZone: true, problem: null };
}
