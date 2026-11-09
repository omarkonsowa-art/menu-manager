import { BADGE_LABELS, footerText, shownLinks, type ShownLink, type SocialKey, DIETARY_LABELS, bannersAt, dietaryOnMenu, formatMoney, groupLimits, limitsLabel, menuAt, photoFrameVars, photoSrc, photoSrcset, photoZoom, priceAt, type Banner, type Locale, type MenuSnapshot, type Minor, type SnapshotCategory, type SnapshotProduct } from "@menu/core";

/**
 * Markup shared by the server (first paint) and the browser (language switch, search, sheets),
 * so both always draw the same thing. Keep this file free of Node and DOM APIs.
 */

export const UI = {
  en: {
    search: "Search dishes, e.g. kofta, molokheya",
    soldOut: "Sold out",
    from: "from",
    noResults: "No dishes match",
    noResultsHint: "Try another spelling, or search in Arabic.",
    unavailable: "This dish isn't available right now.",
    notFound: "This menu is not available.",
    updated: "Menu updated",
    fresh: "The menu was just updated",
    offline: (time: string) => `Offline — last updated at ${time}; confirm prices and availability with staff`,
    language: "Language: English",
    clear: "Clear search",
    close: "Close",
    size: "Size",
    choose: "Choose one",
    extras: "Extras",
    add: "Add to order",
    added: "Added",
    soldOutToday: "Sold out today",
    quickAdd: "Add to order",
    pickFirst: "Choose options",
    addShort: "Add",
    addedShort: "Added",
    order: "Order",
    items: (n: number) => `${n} ${n === 1 ? "item" : "items"}`,
    table: (name: string) => `Table ${name}`,
    estimate: "Estimated total",
    estimateNote: "An estimate to help you choose. Nothing is sent from your phone: show this list to your waiter to order, and they confirm the bill.",
    clearOrder: "Clear order",
    clearQuestion: "Clear all dishes from your order?",
    keep: "Keep",
    remove: "Remove",
    offers: "Offers",
    less: "Less",
    more: "More",
    emptyOrder: "Your order is empty",
    emptyOrderHint: "Tap + on any dish, or open it to choose options.",
    notToday: "Not available today",
    closed: "Nothing is available right now",
    closedHint: "Please ask a member of staff.",
    backAt: "The menu is back at",
    call: "Call",
    whatsapp: "WhatsApp",
    favorite: "Favorite",
    favorites: "Favorites",
    favsNote: "Favorites are saved on this phone only. Clearing browser data removes them.",
    favsGone: (n: number) => `${n === 1 ? "One favorite isn't" : `${n} favorites aren't`} on the menu right now.`,
    dietFilter: "Show only",
    required: "Required",
    pickMore: (n: number, group: string) => `Choose ${n} more: ${group}`,
    optionSoldOut: "A choice is sold out",
    notNow: "Not available now",
    hours: "Opening hours",
    wifi: "Wi-Fi",
    wifiPassword: "Password",
    contact: "Contact",
  },
  ar: {
    search: "ابحث عن طبق، مثل كفتة أو ملوخية",
    soldOut: "نفد",
    from: "يبدأ من",
    noResults: "لا توجد أطباق مطابقة",
    noResultsHint: "جرّب كتابة أخرى، أو ابحث بالإنجليزية.",
    unavailable: "هذا الطبق غير متاح حالياً.",
    notFound: "هذه القائمة غير متاحة.",
    updated: "آخر تحديث للمنيو",
    fresh: "تم تحديث المنيو للتو",
    offline: (time: string) => `غير متصل — آخر تحديث الساعة ${time}؛ يرجى تأكيد الأسعار والتوافر مع فريق المطعم`,
    language: "اللغة: عربي",
    clear: "مسح البحث",
    close: "إغلاق",
    size: "الحجم",
    choose: "اختر واحدًا",
    extras: "إضافات",
    add: "أضف إلى الطلب",
    added: "تمت الإضافة",
    soldOutToday: "نفد اليوم",
    quickAdd: "أضف إلى الطلب",
    pickFirst: "اختر الإضافات",
    addShort: "أضف",
    addedShort: "تمت",
    order: "طلبي",
    items: (n: number) => `${n} ${n === 1 ? "صنف" : "أصناف"}`,
    table: (name: string) => `طاولة ${name}`,
    estimate: "الإجمالي التقريبي",
    estimateNote: "تقدير لمساعدتك في الاختيار. لا يُرسل شيء من هاتفك: اعرض هذه القائمة على النادل لتطلب، وهو يؤكد الحساب.",
    clearOrder: "مسح الطلب",
    clearQuestion: "هل تريد مسح كل الأطباق من طلبك؟",
    keep: "إبقاء",
    remove: "حذف",
    offers: "العروض",
    less: "أقل",
    more: "أكثر",
    emptyOrder: "طلبك فارغ",
    emptyOrderHint: "اضغط + على أي طبق، أو افتحه لاختيار التفاصيل.",
    notToday: "غير متاح اليوم",
    closed: "لا توجد أطباق متاحة الآن",
    closedHint: "يرجى السؤال من فريق العمل.",
    backAt: "يعود المنيو الساعة",
    call: "اتصال",
    whatsapp: "واتساب",
    favorite: "مفضّل",
    favorites: "المفضّلة",
    favsNote: "المفضّلة محفوظة على هذا الهاتف فقط، ومسح بيانات المتصفح يحذفها.",
    favsGone: (n: number) => (n === 1 ? "طبق مفضّل غير متاح في المنيو الآن." : `${n} أطباق مفضّلة غير متاحة في المنيو الآن.`),
    dietFilter: "اعرض فقط",
    required: "مطلوب",
    pickMore: (n: number, group: string) => `اختر ${n} أيضًا: ${group}`,
    optionSoldOut: "أحد الاختيارات نفد",
    notNow: "غير متاح الآن",
    hours: "مواعيد العمل",
    wifi: "واي فاي",
    wifiPassword: "كلمة السر",
    contact: "تواصل معنا",
  },
} as const;

export type Strings = (typeof UI)[Locale];

export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** Arabic text falls back to English when a translation is missing, and vice versa. */
export const pick = (t: { en: string; ar: string }, lang: Locale) => (lang === "ar" ? t.ar || t.en : t.en || t.ar);

/** pick() as HTML: text shown in the other language is marked with its language and direction, so it reads right. */
export function say(t: { en: string; ar: string }, lang: Locale): string {
  const own = lang === "ar" ? t.ar : t.en;
  if (own) return esc(own);
  const other = lang === "ar" ? t.en : t.ar;
  return other ? `<bdi lang="${lang === "ar" ? "en" : "ar"}" dir="${lang === "ar" ? "ltr" : "rtl"}">${esc(other)}</bdi>` : "";
}

/**
 * What the page draws from: the published snapshot. The browser gets the same JSON to redraw in
 * either language, so whatever decides sections and prices runs the same on both sides.
 */
export type MenuData = MenuSnapshot;
export const menuData = (snap: MenuSnapshot): MenuData => snap;

/** What the guest sees at one moment: the sections of the menus on now (menuAt from @menu/core). */
export interface MenuView {
  categories: SnapshotCategory[];
  menus: { id: string; name: { en: string; ar: string } }[];
  unavailable: MenuSnapshot["unavailable"];
  nextChange: Date | null;
  timezone: string;
}
export const viewAt = (data: MenuData, at: Date): MenuView => menuAt(data, at);

/**
 * Dishes on the Order that the menu isn't offering at this moment (outside their hours, or their
 * section's menu is off). They stay on the Order, marked, and drop out of the estimate.
 */
export const offNow = (data: MenuData, at: Date) => new Set(viewAt(data, at).unavailable.map((u) => u.id));

/** A dish's prices at one moment, offers included (priceAt from @menu/core). */
export interface PriceShown {
  displayPrice: Minor | null;
  priceIsFrom: boolean;
  /** The undiscounted price, struck through, when an offer lowers it. */
  wasPrice: Minor | null;
  /** optionId -> price now, for options an offer lowers. */
  optionPrices: Record<string, Minor>;
  promotionIds: string[];
  /** The dish's own price now, before sizes and choices: what a guest's picks are added to. */
  base: Minor | null;
}
export const priceShown = (p: SnapshotProduct, at: Date, tz: string): PriceShown => priceAt(p, at, tz);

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
  .join("")}<symbol id="i-plus" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></symbol><symbol id="i-minus" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"><path d="M5 12h14"/></symbol></defs></svg>`;
export const glyph = (k: Glyph) => `<svg aria-hidden="true"><use href="#g-${k}"/></svg>`;

const icon = (d: string, w = 24) =>
  `<svg width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
/** A waiter's order pad: the Order button and sheet title. */
export const PAD = (w = 24) => icon('<path d="M6 4h12v15.5l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-2 1.3V4Z"/><path d="M9 2v3M15 2v3M9 9h6M9 12.5h6M9 16h3"/>', w);
/** The order pad torn in two: removing a dish from the Order. */
export const TORN = icon('<path d="M9 2v3M15 2v3M5 4h12v6.4l-2.3 1.4-2.2-1.6-2.4 1.6-2.3-1.5L5 11.5Z"/><path d="M8.5 7.5h5"/><g transform="rotate(9 14 18)"><path d="M7.3 14.6l2.3-1.5 2.4 1.6 2.3-1.6 2.3 1.5 2.4-1.4V22l-2-1.3-2 1.3-2-1.3-2 1.3-2-1.3-1.7 1.1Z"/><path d="M10 17.5h5"/></g>', 15);
/** The + beside each dish's price (and the − once it is in the Order), drawn once in GLYPH_DEFS. */
export const MINUS = '<svg aria-hidden="true"><use href="#i-minus"/></svg>';
export const PLUS = '<svg aria-hidden="true"><use href="#i-plus"/></svg>';

/**
 * A dish's quick Add. The page script adds it to every dish that isn't sold out: it only works with
 * the script anyway, and drawing it once per dish on the server cost over a kilobyte per page.
 */
export const quickAddHTML = (lang: Locale) => `<button type="button" class="qadd" aria-label="${UI[lang].quickAdd}">${PLUS}<span>${UI[lang].addShort}</span></button>`;
export const SEARCH = icon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', 18);
export const TICK =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

/* ---------- menu ---------- */

export function priceHTML(now: PriceShown, data: MenuData, lang: Locale): string {
  if (now.displayPrice === null) return "";
  const from = now.priceIsFrom ? `<span class="from">${UI[lang].from}</span>` : "";
  const was = now.wasPrice !== null ? `<s class="was">${esc(money(now.wasPrice, data, lang))}</s>` : "";
  return `${from}${was}<span${was ? ' class="now"' : ""}>${esc(money(now.displayPrice, data, lang))}</span>`;
}

/** The dish's badges, then its dietary tags: only what the merchant set, in both languages. */
export const tagsHTML = (p: SnapshotProduct, lang: Locale) =>
  (p.badges ?? []).map((b) => `<span class="tag b-${b}">${esc(pick(BADGE_LABELS[b], lang))}</span>`).join("") +
  (p.dietary ?? []).map((d) => `<span class="tag diet">${esc(pick(DIETARY_LABELS[d], lang))}</span>`).join("");

/** Photo display widths for the browser to choose a file by: list tile, grid card, dish sheet. */
export const TILE_SIZES = { list: "92px", grid: "(max-width:480px) 50vw,240px", hero: "(max-width:480px) 100vw,480px" };
const tileSizes = (data: MenuData) =>
  data.brand.design?.layout.card === "grid" ? TILE_SIZES.grid : data.brand.design?.branding.components?.photo === "large" ? TILE_SIZES.hero : TILE_SIZES.list;
/** Dishes near the top of the page whose photos load straight away; the rest load as guests scroll. */
const EAGER_DISHES = 4;

/**
 * A dish's picture over its category glyph, so a missing or slow photo still leaves a drawn tile and
 * never holds up the menu. Uploaded photos come in several widths with their size given (nothing
 * shifts when one arrives) and are cropped around their focal point.
 */
export function dishTile(p: SnapshotProduct, kind: Glyph, extraClass = "", opts: { eager?: boolean; sizes?: string } = {}): string {
  const ph = p.photo;
  const lazy = opts.eager ? "" : ' loading="lazy"';
  const framed = ph ? photoFrameVars(ph) : null;
  const look = framed ? ` class="fr" style="${esc(framed)}"` : ph?.focal ? ` style="object-position:${Number(ph.focal.x)}% ${Number(ph.focal.y)}%"` : "";
  // A framed photo is drawn larger than its tile, so ask for a file that much wider.
  const zoom = ph ? photoZoom(ph) : 1;
  const sizes = (opts.sizes ?? TILE_SIZES.list).replace(/(\d+)(px|vw)/g, (_, n: string, u: string) => `${Math.round(Number(n) * zoom)}${u}`);
  const art = ph
    ? `<img src="${esc(photoSrc(ph))}" srcset="${esc(photoSrcset(ph))}" sizes="${sizes}" width="${Number(ph.width)}" height="${Number(ph.height)}" alt=""${lazy} decoding="async"${look}>`
    : p.imageUrl ? `<img src="${esc(p.imageUrl)}" alt=""${lazy} decoding="async">` : "";
  return `<div class="tile${extraClass}">${glyph(kind)}${art}</div>`;
}

/**
 * One dish row. data-product-id is an analytics hook: keep it stable. Its data-placement-id
 * (section id:product id) is added by the page script, since repeating every product id on the
 * server cost about 2 KB per page.
 * The dish name is the row's own button (the whole row still opens it on a tap), so the Favorite,
 * Add and − buttons the page script adds sit beside it rather than nested inside another control.
 */
export function dishRow(p: SnapshotProduct, c: SnapshotCategory, data: MenuData, lang: Locale, now: PriceShown, eager = false): string {
  const ui = UI[lang];
  const promo = now.promotionIds.length ? ` data-promotion-id="${esc(now.promotionIds.join(" "))}"` : "";
  const sold = p.availability === "sold_out";
  const desc = say(p.description, lang);
  return `<div class="dish${sold ? " is-sold" : ""}" data-product-id="${esc(p.id)}"${promo}>` +
    `<div class="dish-text"><h3><button>${say(p.name, lang)}</button></h3>${desc ? `<p>${desc}</p>` : ""}` +
    `<div class="price-row"><div class="price">${priceHTML(now, data, lang)}${sold ? ` <span class="tag sold">${ui.soldOut}</span>` : ""}${tagsHTML(p, lang)}</div>` +
    `</div></div>` +
    dishTile(p, kindOf(c), "", { eager, sizes: tileSizes(data) }) +
    `</div>`;
}

/**
 * A section's cover: the image picked for it in Menu Design, else its first dish photo, else a band
 * in the brand's tile color, so "Cover images" never looks like plain headings.
 */
function coverHTML(picked: string | undefined, items: SnapshotProduct[], title: string): string {
  const first = items.find((p) => p.photo || p.imageUrl);
  const url = cssUrl(picked) ?? cssUrl(first?.photo ? photoSrc(first.photo) : first?.imageUrl);
  return `<div class="cover"${url ? ` style="background-image:${esc(url)}"` : ""}>${title}</div>`;
}

export function sectionsHTML(data: MenuData, lang: Locale, view: MenuView, at: Date): string {
  let shown = 0;
  const html = view.categories
    .map((c) => {
      const items = c.productIds.map((id) => data.products[id]).filter((p): p is SnapshotProduct => !!p);
      if (!items.length) return "";
      const title = `<h2>${say(c.name, lang)}</h2>`;
      const head = data.brand.design?.layout.sections === "covers" ? coverHTML(data.brand.design.branding.sectionCovers[c.id], items, title) : title;
      return `<section id="${esc(c.id)}" class="cat" data-category-id="${esc(c.id)}">${head}` +
        items.map((p) => dishRow(p, c, data, lang, priceShown(p, at, view.timezone), shown++ < EAGER_DISHES)).join("") +
        `</section>`;
    })
    .join("");
  return html || closedHTML(data, lang, view);
}

/**
 * The end of the menu: the branch's opening hours and guest Wi-Fi, and the brand's note (taxes and
 * service, for example). Empty when none are set. Network names and passwords stay left to right.
 */
export function infoHTML(data: MenuData, lang: Locale): string {
  const ui = UI[lang];
  const d = data.branch.details;
  const rows: string[] = [];
  const hours = d?.hours && pick(d.hours, lang);
  if (hours) rows.push(`<div class="info-row"><span class="info-k">${ui.hours}</span><span class="info-v">${esc(hours)}</span></div>`);
  if (d?.wifi)
    rows.push(
      `<div class="info-row"><span class="info-k">${ui.wifi}</span><span class="info-v"><bdi dir="ltr">${esc(d.wifi.name)}</bdi>${d.wifi.password ? ` · ${ui.wifiPassword} <bdi dir="ltr" class="info-pass">${esc(d.wifi.password)}</bdi>` : ""}</span></div>`,
    );
  const noteText = pick(footerText(data.brand.design?.branding), lang);
  if (noteText) rows.push(`<p class="info-note">${esc(noteText)}</p>`);
  return rows.join("");
}

/**
 * The brand's contact and social links, drawn once on the server in both languages (the page's
 * lang picks one with CSS), so the guest script never carries them. Empty when there are none.
 */
export function linksHTML(data: MenuData): string {
  const branding = data.brand.design?.branding;
  const [en, ar] = (["en", "ar"] as const).map((l) => shownLinks(branding?.social, branding?.links, data.branch.contact, l)) as [ShownLink[], ShownLink[]];
  if (!en.length) return "";
  const text = (en: string, ar: string) => `<span lang="en">${en}</span><span lang="ar">${ar}</span>`;
  const a = en.map((l, i) => {
    const shown = (x: ShownLink, lang: Locale) => (x.label ? esc(x.label) : x.key === "phone" ? `<bdi dir="ltr">${esc(x.value)}</bdi>` : LINK_NAMES[lang][x.key]);
    return `<a class="lnk" href="${esc(l.href)}"${l.href.startsWith("https:") ? ' target="_blank" rel="noopener"' : ""}>${LINK_ICON(l.key)}<span class="lnk-t">${text(shown(l, "en"), shown(ar[i]!, "ar"))}</span></a>`;
  });
  return `<div class="info-row"><span class="info-k">${text(UI.en.contact, UI.ar.contact)}</span><span class="info-v info-links${branding?.links?.style === "icons" ? " icons" : ""}">${a.join("")}</span></div>`;
}

const LINK_NAMES: Record<Locale, Record<SocialKey, string>> = {
  en: { instagram: "Instagram", facebook: "Facebook", tiktok: "TikTok", whatsapp: "WhatsApp", phone: "Phone", website: "Website" },
  ar: { instagram: "إنستجرام", facebook: "فيسبوك", tiktok: "تيك توك", whatsapp: "واتساب", phone: "اتصل بنا", website: "الموقع" },
};

const ICON_PATHS: Record<SocialKey, string> = {
  instagram: '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r=".6"/>',
  facebook: '<path d="M14 8h3V4h-3a4 4 0 0 0-4 4v3H7v4h3v6h4v-6h3l1-4h-4z"/>',
  tiktok: '<path d="M14 3v11a4 4 0 1 1-4-4m4-7c1 3 3 4 5 4"/>',
  whatsapp: '<path d="M4 20l1.5-4.2A8 8 0 1 1 8.3 18.7z"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
  website: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
};
const LINK_ICON = (k: SocialKey) => `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[k]}</svg>`;

/** Digits with an optional leading +, as tel: and wa.me links want them. */
const dial = (n: string) => n.replace(/[^\d+]/g, "");

/**
 * Nothing to show right now (no menu on, or every dish hidden): a branded note instead of a blank
 * page, with when the menu is back and the branch's phone and WhatsApp (the brand's when the branch
 * has none).
 */
export function closedHTML(data: MenuData, lang: Locale, view: MenuView): string {
  const ui = UI[lang];
  const social = data.brand.design?.branding.social;
  const c = data.branch.contact ?? { phone: social?.phone, whatsapp: social?.whatsapp };
  const next = view.nextChange && viewAt(data, view.nextChange).categories.length ? view.nextChange : null;
  const back = next ? `${ui.backAt} ${next.toLocaleTimeString(lang === "ar" ? "ar-EG" : "en-GB", { hour: "numeric", minute: "2-digit", timeZone: view.timezone })}. ` : "";
  const links =
    (c.phone ? `<a class="cta" href="tel:${esc(dial(c.phone))}">${ui.call} <bdi dir="ltr">${esc(c.phone)}</bdi></a>` : "") +
    (c.whatsapp ? `<a class="cta" href="https://wa.me/${esc(dial(c.whatsapp).replace("+", ""))}">${ui.whatsapp}</a>` : "");
  return `<div class="closed" id="closed">${glyph("pot")}<strong>${ui.closed}</strong><p>${esc(back)}${ui.closedHint}</p>${links ? `<p class="ctas">${links}</p>` : ""}</div>`;
}

/** A CSS url() for an https image or one uploaded to the brand, or null. Quotes, parentheses and spaces never reach the CSS. */
export const cssUrl = (u: string | null | undefined) => (u && /^(https:\/\/|\/media\/)[^\s"'()\\<>]+$/.test(u) ? `url("${u}")` : null);

/** Classes on <main> for the brand's dish and section layout (the mockup's list and plain headings by default). */
export const layoutClass = (data: MenuData) => {
  const l = data.brand.design?.layout;
  return l ? `cards-${l.card} secs-${l.sections}` : "cards-list secs-plain";
};

/** The banners showing at a moment, for this branch, in order. */
export const bannersNow = (data: MenuData, at: Date, tz: string) => (data.brand.design ? bannersAt(data.brand.design, at, tz) : []);

/** The banner slides. A tap opens the banner's section, or shows its offer's dishes. */
export function slidesHTML(banners: Omit<Banner, "branchIds">[], lang: Locale): string {
  return banners
    .map((b) => {
      const img = cssUrl(b.imageUrl);
      const go = b.categoryId ? ` data-go-cat="${esc(b.categoryId)}"` : b.promotionId ? ` data-go-promo="${esc(b.promotionId)}"` : "";
      const part = (cls: string, t: { en: string; ar: string }) => (pick(t, lang) ? `<span class="${cls}">${esc(pick(t, lang))}</span>` : "");
      return `<button type="button" class="promo s-${esc(b.style)}${img ? " has-img" : ""}" data-banner-id="${esc(b.id)}"${go}${img ? ` style="background-image:${esc(img)}"` : ""}>` +
        part("kicker", b.kicker) + part("headline", b.headline) + part("meta", b.meta) + (b.badge ? `<span class="big">${esc(b.badge)}</span>` : "") +
        `</button>`;
    })
    .join("");
}

/** The banner bar under the header: the slides and, for more than one, the dots with the gliding pill. */
export function bannersHTML(data: MenuData, lang: Locale, at: Date, tz: string): string {
  const banners = bannersNow(data, at, tz);
  if (!banners.length) return "";
  const dots = banners.length > 1 ? `<div class="dots" id="dots" aria-hidden="true">${banners.map((_, i) => `<span${i ? "" : ' class="on"'}></span>`).join("")}<i class="pill"></i></div>` : "";
  return `<section class="promos" id="promos" aria-label="${UI[lang].offers}"><div class="track" id="track">${slidesHTML(banners, lang)}</div>${dots}</section>`;
}

export function chipsHTML(data: MenuData, lang: Locale, view: MenuView): string {
  return view.categories
    .filter((c) => c.productIds.some((id) => data.products[id]))
    .map((c) => `<button type="button" class="chip" data-cat="${esc(c.id)}">${say(c.name, lang)}</button>`)
    .join("");
}

/**
 * Filter chips for the dietary attributes that dishes on now carry. Nothing when no dish has one,
 * so a menu without dietary tags looks exactly as before. `on` keeps the guest's picks across a redraw.
 */
export function dietChipsHTML(data: MenuData, lang: Locale, view: MenuView, on: ReadonlySet<string> = new Set()): string {
  const shown = dietaryOnMenu(view.categories.flatMap((c) => c.productIds.map((id) => data.products[id]).filter((p): p is SnapshotProduct => !!p)));
  return shown.length
    ? `<span class="lbl">${UI[lang].dietFilter}</span>` +
        shown.map((d) => `<button type="button" class="diet-chip" data-diet="${d}" aria-pressed="${on.has(d)}">${esc(pick(DIETARY_LABELS[d], lang))}</button>`).join("")
    : "";
}

/** The names of the menus on now (e.g. Breakfast), when the branch has scheduled menus. */
export const menusLine = (view: MenuView, lang: Locale) =>
  view.menus.length ? `<div class="menus" aria-live="polite">${view.menus.map((m) => esc(pick(m.name, lang))).join(" · ")}</div>` : "";

/** What the guest page publishes about its schedule: the menus on now and when that changes. */
export const scheduleMeta = (view: MenuView) => ({ menuIds: view.menus.map((m) => m.id), nextChange: view.nextChange?.toISOString() ?? null });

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
}

const open = (o: { availability?: "sold_out" }) => o.availability !== "sold_out";
type Group = SnapshotProduct["optionGroups"][number];

/** Default choices for a dish: the cheapest size and the first of a pick-one choice that guests can have now, no extras. */
export function defaultSelection(p: SnapshotProduct): Record<string, string[]> {
  const sel: Record<string, string[]> = {};
  for (const g of p.optionGroups) {
    const avail = g.options.filter(open);
    const { min, max } = groupLimits(g);
    if (g.kind === "size") sel[g.id] = avail.length ? [avail.reduce((a, b) => (b.price < a.price ? b : a)).id] : [];
    else if (min === 1 && max === 1 && avail.length) sel[g.id] = [avail.reduce((a, b) => (b.price < a.price ? b : a)).id];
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
    const { max } = groupLimits(g);
    const kept = (line.sel?.[g.id] ?? []).filter((id) => g.options.some((o) => o.id === id)).slice(0, max ?? undefined);
    sel[g.id] = kept.length || max !== 1 ? kept : (defaults[g.id] ?? []);
  }
  return { pid: p.id, qty: Math.min(99, Math.floor(line.qty)), sel };
}

/**
 * A tap on an option: in a pick-one group it replaces the pick (tapping it again clears an optional
 * one); otherwise it toggles, and a tap past the group's maximum changes nothing. Sold-out options can't be picked.
 */
export function toggleOption(g: Group, cur: string[], id: string): string[] {
  const o = g.options.find((x) => x.id === id);
  if (!o) return cur;
  const { min, max } = groupLimits(g);
  if (cur.includes(id)) return max === 1 && min > 0 ? cur : cur.filter((x) => x !== id);
  if (!open(o)) return cur;
  if (max === 1) return [id];
  if (max !== null && cur.length >= max) return cur;
  return g.options.map((x) => x.id).filter((x) => x === id || cur.includes(x));
}

/** Why the selection can't go on the Order yet (a required group short, or a sold-out pick), or null. */
export function selectionProblem(p: SnapshotProduct, sel: Record<string, string[]>, lang: Locale): string | null {
  const ui = UI[lang];
  for (const g of p.optionGroups) {
    const picked = g.options.filter((o) => sel[g.id]?.includes(o.id));
    if (picked.some((o) => !open(o))) return ui.optionSoldOut;
    const { min } = groupLimits(g);
    if (picked.length < min) {
      if (g.options.filter(open).length < min) return ui.unavailable;
      return ui.pickMore(min - picked.length, pick(g.name, lang) || groupTitle(g, lang));
    }
  }
  return null;
}

export const groupTitle = (g: Group, lang: Locale) => (g.kind === "size" ? UI[lang].size : g.kind === "choice" ? UI[lang].choose : UI[lang].extras);

/** The note beside a group's title: "Choose up to 3", and whether it is required. */
export function groupNote(g: Group, lang: Locale): string {
  const l = groupLimits(g);
  if (g.kind === "size") return "";
  return [limitsLabel(l, lang), l.min > 0 ? UI[lang].required : ""].filter(Boolean).join(" · ");
}

export const optionPrice = (o: { id: string; price: Minor }, now: PriceShown) => now.optionPrices[o.id] ?? o.price;

/** Price of one unit now: a size carries the full price; choices and extras add to it. */
export function unitPrice(p: SnapshotProduct, sel: Record<string, string[]>, now: PriceShown): number {
  const size = p.optionGroups.find((g) => g.kind === "size" && g.options.length);
  const picked = size?.options.find((o) => sel[size.id]?.includes(o.id));
  let total = picked ? optionPrice(picked, now) : (now.base ?? 0);
  for (const g of p.optionGroups) {
    if (g === size) continue;
    for (const o of g.options) if (sel[g.id]?.includes(o.id)) total += optionPrice(o, now);
  }
  return total;
}

export function selectionNames(p: SnapshotProduct, sel: Record<string, string[]>, lang: Locale): string[] {
  return p.optionGroups.flatMap((g) => g.options.filter((o) => sel[g.id]?.includes(o.id)).map((o) => pick(o.name, lang) + (open(o) ? "" : ` (${UI[lang].soldOut})`)));
}

export const sameLine = (a: OrderLine, b: OrderLine) =>
  a.pid === b.pid && JSON.stringify(a.sel) === JSON.stringify(b.sel);
