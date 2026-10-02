import { formatMoney, type Locale, type MenuSnapshot, type SnapshotCategory, type SnapshotProduct } from "@menu/core";

/**
 * Markup shared by the server (first paint) and the browser (language switch, search, sheets),
 * so both always draw the same thing. Keep this file free of Node and DOM APIs.
 */

export const UI = {
  en: {
    search: "Search dishes, e.g. kofta, molokheya",
    soldOut: "Sold out",
    from: "from",
    dishes: (n: number) => `${n} ${n === 1 ? "dish" : "dishes"}`,
    noResults: "No dishes match",
    noResultsHint: "Try another spelling, or search in Arabic.",
    unavailable: "This dish isn't available right now.",
    notFound: "This menu is not available.",
    updated: "Menu updated",
    offline: "Offline · showing the saved menu",
    language: "Language: English",
    clear: "Clear search",
    close: "Close",
    size: "Size",
    choose: "Choose one",
    extras: "Extras",
    preferences: "Preferences",
    preferencesHint: "e.g. no onions, well done, extra sauce",
    add: "Add to order",
    added: "Added",
    soldOutToday: "Sold out today",
    addHint: "Saved on this phone. Show it to your waiter when you are ready.",
    order: "Order",
    items: (n: number) => `${n} ${n === 1 ? "item" : "items"}`,
    table: "Table ___",
    estimate: "Estimated total",
    estimateNote: "An estimate to help you choose. Your waiter confirms the bill.",
    clearOrder: "Clear order",
    clearQuestion: "Clear all dishes from your order?",
    keep: "Keep",
    remove: "Remove",
    less: "Less",
    more: "More",
    emptyOrder: "Your order is empty",
    emptyOrderHint: "Open any dish and tap “Add to order”.",
    notToday: "Not available today",
  },
  ar: {
    search: "ابحث عن طبق، مثل كفتة أو ملوخية",
    soldOut: "نفد",
    from: "يبدأ من",
    dishes: (n: number) => `${n} طبق`,
    noResults: "لا توجد أطباق مطابقة",
    noResultsHint: "جرّب كتابة أخرى، أو ابحث بالإنجليزية.",
    unavailable: "هذا الطبق غير متاح حالياً.",
    notFound: "هذه القائمة غير متاحة.",
    updated: "آخر تحديث للمنيو",
    offline: "غير متصل · يعرض المنيو المحفوظ",
    language: "اللغة: عربي",
    clear: "مسح البحث",
    close: "إغلاق",
    size: "الحجم",
    choose: "اختر واحدًا",
    extras: "إضافات",
    preferences: "تفضيلاتك",
    preferencesHint: "مثلًا: بدون بصل، استواء كامل، صوص زيادة",
    add: "أضف إلى الطلب",
    added: "تمت الإضافة",
    soldOutToday: "نفد اليوم",
    addHint: "محفوظ على هاتفك. اعرضه على النادل عندما تكون جاهزًا.",
    order: "طلبي",
    items: (n: number) => `${n} ${n === 1 ? "صنف" : "أصناف"}`,
    table: "طاولة ___",
    estimate: "الإجمالي التقريبي",
    estimateNote: "تقدير لمساعدتك في الاختيار. النادل يؤكد الحساب.",
    clearOrder: "مسح الطلب",
    clearQuestion: "هل تريد مسح كل الأطباق من طلبك؟",
    keep: "إبقاء",
    remove: "حذف",
    less: "أقل",
    more: "أكثر",
    emptyOrder: "طلبك فارغ",
    emptyOrderHint: "افتح أي طبق واضغط «أضف إلى الطلب».",
    notToday: "غير متاح اليوم",
  },
} as const;

export type Strings = (typeof UI)[Locale];

export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** Arabic text falls back to English when a translation is missing, and vice versa. */
export const pick = (t: { en: string; ar: string }, lang: Locale) => (lang === "ar" ? t.ar || t.en : t.en || t.ar);

/** What the page needs from a snapshot. The browser gets this as JSON to redraw in either language. */
export type MenuData = Pick<MenuSnapshot, "publicationId" | "publishedAt" | "categories" | "products" | "unavailable"> & {
  brand: Pick<MenuSnapshot["brand"], "id" | "name" | "currency" | "notice">;
  branch: Pick<MenuSnapshot["branch"], "id" | "name">;
};

export function menuData(snap: MenuSnapshot): MenuData {
  const { brand, branch } = snap;
  return {
    publicationId: snap.publicationId,
    publishedAt: snap.publishedAt,
    brand: { id: brand.id, name: brand.name, currency: brand.currency, notice: brand.notice },
    branch: { id: branch.id, name: branch.name },
    categories: snap.categories,
    products: snap.products,
    unavailable: snap.unavailable,
  };
}

export const money = (minor: number, data: MenuData, lang: Locale) => formatMoney(minor, data.brand.currency, lang);

/* ---------- icons ---------- */

const GLYPH = {
  flame: '<path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2.2 1-3.6 2-4.6.3 1.6 1 2.6 2 3.1C10.5 8.5 11 5.5 12 3Z"/>',
  pot: '<path d="M4 10h16v3a7 7 0 0 1-7 7h-2a7 7 0 0 1-7-7v-3Z"/><path d="M2 10h20M9 6c0-1 1-1 1-2M14 6c0-1 1-1 1-2"/>',
  leaf: '<path d="M5 19c0-8 5-14 15-14 0 10-6 15-14 15"/><path d="M5 19 13 11"/>',
  sweet: '<path d="M4 14h16l-1.5 6h-13L4 14Z"/><path d="M6 14c0-3.5 2.7-6 6-6s6 2.5 6 6M12 8V5"/>',
  cup: '<path d="M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9Z"/><path d="M17 11h1.5a2.5 2.5 0 0 1 0 5H17M8 3c0 1.5 1 1.5 1 3M12 3c0 1.5 1 1.5 1 3"/>',
  glass: '<path d="M6 4h12l-1.5 15a2 2 0 0 1-2 2h-5a2 2 0 0 1-2-2L6 4Z"/><path d="M6.6 10h10.8M14 4l2-2"/>',
};
type Glyph = keyof typeof GLYPH;

/** Placeholder art per kind of category, used until dishes have photos. */
const KINDS: [RegExp, Glyph][] = [
  [/grill|seekh|mandi|kitchen|family|delivery|signature|meat|chicken|kofta/i, "flame"],
  [/soup|molokheya|tagine|fattah|rice|mbakbaka|live/i, "pot"],
  [/salad|appetizer|starter/i, "leaf"],
  [/dessert|zalabia|sweet/i, "sweet"],
  [/coffee|hot|matcha|herb|tea/i, "cup"],
];
export const kindOf = (category: SnapshotCategory): Glyph => KINDS.find(([re]) => re.test(category.name.en))?.[1] ?? "glass";

/** Each glyph is drawn once per page (GLYPH_DEFS) and referenced by every tile, which keeps the page light. */
export const GLYPH_DEFS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${Object.entries(GLYPH)
  .map(([k, d]) => `<symbol id="g-${k}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${d}</symbol>`)
  .join("")}</defs></svg>`;
export const glyph = (k: Glyph) => `<svg aria-hidden="true"><use href="#g-${k}"/></svg>`;

const icon = (d: string, w = 24) =>
  `<svg width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
/** A waiter's order pad: the Order button and sheet title. */
export const PAD = (w = 24) => icon('<path d="M6 4h12v15.5l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3V4Z"/><path d="M9 2v3M15 2v3M9 9h6M9 12.5h6M9 16h3"/>', w);
export const SEARCH = icon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', 18);
export const TICK =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

/* ---------- menu ---------- */

export function priceHTML(p: SnapshotProduct, data: MenuData, lang: Locale): string {
  if (p.displayPrice === null) return "";
  const from = p.priceIsFrom ? `<span class="from">${UI[lang].from}</span>` : "";
  return `${from}<span>${esc(money(p.displayPrice, data, lang))}</span>`;
}

export function dishTile(p: SnapshotProduct, kind: Glyph, extraClass = ""): string {
  const art = p.imageUrl ? `<img src="${esc(p.imageUrl)}" alt="" loading="lazy" decoding="async">` : glyph(kind);
  return `<div class="tile${extraClass}">${art}</div>`;
}

/** One dish row. data-product-id / data-placement-id are analytics hooks: keep them stable. */
export function dishRow(p: SnapshotProduct, c: SnapshotCategory, data: MenuData, lang: Locale): string {
  const ui = UI[lang];
  const sold = p.availability === "sold_out";
  const desc = pick(p.description, lang);
  return `<button type="button" class="dish${sold ? " is-sold" : ""}" data-product-id="${esc(p.id)}" data-placement-id="${esc(`${c.id}:${p.id}`)}">` +
    `<div class="dish-text"><h3>${esc(pick(p.name, lang))}</h3>${desc ? `<p>${esc(desc)}</p>` : ""}` +
    `<div class="price">${priceHTML(p, data, lang)}${sold ? ` <span class="tag sold">${ui.soldOut}</span>` : ""}</div></div>` +
    dishTile(p, kindOf(c)) +
    `</button>`;
}

export function sectionsHTML(data: MenuData, lang: Locale): string {
  const ui = UI[lang];
  return data.categories
    .map((c) => {
      const items = c.productIds.map((id) => data.products[id]).filter((p): p is SnapshotProduct => !!p);
      if (!items.length) return "";
      return `<section id="${esc(c.id)}" class="cat" data-category-id="${esc(c.id)}"><h2>${esc(pick(c.name, lang))} <small>${ui.dishes(items.length)}</small></h2>` +
        items.map((p) => dishRow(p, c, data, lang)).join("") +
        `</section>`;
    })
    .join("");
}

export function chipsHTML(data: MenuData, lang: Locale): string {
  return data.categories
    .filter((c) => c.productIds.some((id) => data.products[id]))
    .map((c) => `<button type="button" class="chip" data-cat="${esc(c.id)}">${esc(pick(c.name, lang))}</button>`)
    .join("");
}

export function updatedText(data: MenuData, lang: Locale): string {
  const when = new Date(data.publishedAt).toLocaleDateString(lang === "ar" ? "ar-EG" : "en-GB", { day: "numeric", month: "short", year: "numeric" });
  return `${UI[lang].updated} ${when}`;
}

/* ---------- order ---------- */

/** One line on the guest's Order. Options are stored by id so a republished menu can't shift them. */
export interface OrderLine {
  pid: string;
  qty: number;
  /** option group id -> chosen option ids */
  sel: Record<string, string[]>;
  note: string;
}

/** Default choices for a dish: the cheapest size, the first choice, no extras. */
export function defaultSelection(p: SnapshotProduct): Record<string, string[]> {
  const sel: Record<string, string[]> = {};
  for (const g of p.optionGroups) {
    if (!g.options.length) continue;
    if (g.kind === "size") sel[g.id] = [g.options.reduce((a, b) => (b.price < a.price ? b : a)).id];
    else if (g.kind === "choice") sel[g.id] = [g.options[0]!.id];
    else sel[g.id] = [];
  }
  return sel;
}

/**
 * Fit a saved line to the current menu: drop options that no longer exist and fill in
 * required picks. Returns null when the dish is gone from the menu.
 */
export function reconcileLine(line: OrderLine, data: MenuData): OrderLine | null {
  const p = data.products[line.pid];
  if (!p || !(line.qty >= 1)) return null;
  const defaults = defaultSelection(p);
  const sel: Record<string, string[]> = {};
  for (const g of p.optionGroups) {
    const kept = (line.sel?.[g.id] ?? []).filter((id) => g.options.some((o) => o.id === id));
    sel[g.id] = g.kind === "extra" ? kept : kept.length ? kept.slice(0, 1) : (defaults[g.id] ?? []);
  }
  return { pid: p.id, qty: Math.min(99, Math.floor(line.qty)), sel, note: typeof line.note === "string" ? line.note : "" };
}

/** Price of one unit: a size carries the full price; choices and extras add to it. */
export function unitPrice(p: SnapshotProduct, sel: Record<string, string[]>): number {
  const size = p.optionGroups.find((g) => g.kind === "size" && g.options.length);
  let total = size ? (size.options.find((o) => sel[size.id]?.includes(o.id))?.price ?? p.displayPrice ?? 0) : (p.displayPrice ?? 0);
  for (const g of p.optionGroups) {
    if (g === size) continue;
    for (const o of g.options) if (sel[g.id]?.includes(o.id)) total += o.price;
  }
  return total;
}

export function selectionNames(p: SnapshotProduct, sel: Record<string, string[]>, lang: Locale): string[] {
  return p.optionGroups.flatMap((g) => g.options.filter((o) => sel[g.id]?.includes(o.id)).map((o) => pick(o.name, lang)));
}

export const sameLine = (a: OrderLine, b: OrderLine) =>
  a.pid === b.pid && a.note.trim() === b.note.trim() && JSON.stringify(a.sel) === JSON.stringify(b.sel);
