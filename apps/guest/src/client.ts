import type { Dietary, Locale, SnapshotCategory, SnapshotProduct } from "@menu/core";
import {
  PAD,
  MINUS,
  PLUS,
  TICK,
  TORN,
  UI,
  bannersNow,
  chipsHTML,
  dietChipsHTML,
  defaultSelection,
  dishTile,
  TILE_SIZES,
  esc,
  groupNote,
  groupTitle,
  infoHTML,
  kindOf,
  menusLine,
  optionPrice,
  priceHTML,
  priceShown,
  viewAt,
  offNow,
  type PriceShown,
  money as fmt,
  pick,
  quickAddHTML,
  reconcileLine,
  sameLine,
  say,
  sectionsHTML,
  tagsHTML,
  slidesHTML,
  selectionNames,
  selectionProblem,
  toggleOption,
  unitPrice,
  updatedText,
  type MenuData,
  type OrderLine,
} from "./view";
import { normalizeQuery } from "@menu/analytics/src/normalize";
import "./favorites";
import { menuExpiry, nextLocalMidnight } from "./freshness";
import type {} from "./checkout-types";

/*
 * Guest menu in the browser. The server already drew the menu; this adds the Order (طلبي),
 * search, the category bar and switching language in place. Ported from the approved mockup.
 * The Order lives on the guest's phone. Only where the branch takes online orders does it get a
 * checkout button, whose script (src/checkout.ts) loads when tapped and sends the order.
 */

const $ = <T extends Element = HTMLElement>(s: string, root: ParentNode = document) => root.querySelector(s) as T;
const $$ = <T extends Element = HTMLElement>(s: string, root: ParentNode = document) => [...root.querySelectorAll(s)] as T[];
const root = document.documentElement;
root.classList.add("js");

const meta: { branchId: string; publicationId: string; qrId: string; table?: string; checkout?: [src: string, en: string, ar: string] } = JSON.parse($("#menu-meta").textContent!);
let unavailable: string[] = (JSON.parse($("#menu-unavailable").textContent!) as string[]).map(normalizeQuery);
/**
 * Both languages of the menu, fetched right after the page shows so the first paint stays
 * small. It is the exact publication this page was drawn from, cached as immutable.
 * Everything that needs it waits on `ready`.
 */
let data = null as unknown as MenuData;
const ready: Promise<MenuData> = fetch($("#main").dataset.menu!)
  .then((r) => (r.ok ? (r.json() as Promise<MenuData>) : Promise.reject(new Error(String(r.status)))))
  .then((d) => {
    data = d;
    order = loadOrder();
    renderOrderButton();
    markSaved();
    return d;
  });
const withData = (fn: () => void) => void ready.then(fn, () => {});
let lang = root.lang as Locale;
const t = () => UI[lang];
const money = (minor: number) => fmt(minor, data, lang);
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Timings come from CSS tokens so the design thread can tune them in one place. */
const ms = (name: string, fallback: number) => parseFloat(getComputedStyle(root).getPropertyValue(name)) || fallback;
/** Prices right now, so offers that start or end while the page is open show correctly. */
const priceNow = (p: SnapshotProduct): PriceShown => {
  const at = new Date();
  return priceShown(p, at, viewAt(data, at).timezone);
};
const categoryOf = (pid: string): SnapshotCategory | undefined => data.categories.find((c) => c.productIds.includes(pid));

/* ---------- the Order, kept on this phone ---------- */

const ORDER_KEY = `menu-order:${meta.branchId}`;
const store = {
  get<T>(k: string, d: T): T {
    try {
      const v = localStorage.getItem(k);
      return v ? (JSON.parse(v) as T) : d;
    } catch {
      return d;
    }
  },
  set(k: string, v: unknown) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {
      /* private mode or full: the Order still works until the page closes */
    }
  },
};
/**
 * The Order lasts until the branch's next midnight (PRD section 7), so yesterday's choices never
 * greet tomorrow's guest. Saved as { until, lines }; a bare list is the older format, kept as is.
 */
type SavedOrder = { until: number; lines: OrderLine[] };
const keepOrder = () => {
  const now = new Date();
  store.set(ORDER_KEY, { until: nextLocalMidnight(now, data ? viewAt(data, now).timezone : "Africa/Cairo").getTime(), lines: order } satisfies SavedOrder);
};
/** Saved lines, fitted to the current menu once it has loaded. */
const loadOrder = () => {
  const saved = store.get<SavedOrder | OrderLine[] | null>(ORDER_KEY, null);
  const expired = !!saved && !Array.isArray(saved) && !(Date.now() < saved.until);
  if (expired)
    try {
      localStorage.removeItem(ORDER_KEY);
    } catch {
      /* storage blocked: nothing was kept anyway */
    }
  const lines = expired || !saved ? [] : Array.isArray(saved) ? saved : Array.isArray(saved.lines) ? saved.lines : [];
  return data ? lines.map((l) => reconcileLine(l, data)).filter((l): l is OrderLine => !!l) : lines.filter((l) => l && typeof l.pid === "string" && l.qty >= 1);
};
let order = loadOrder();
const saveOrder = () => {
  keepOrder();
  renderOrderButton();
  markSaved();
};
// Another tab of the same menu changed the Order.
addEventListener("storage", (e) => {
  if (e.key !== ORDER_KEY || !data) return;
  order = loadOrder();
  renderOrderButton();
  markSaved();
  if (scrim.dataset.kind === "order" && !closing) openOrder(false, true);
});

// A page left open past the branch's midnight drops its Order when the guest comes back to it.
document.addEventListener("visibilitychange", () => {
  const saved = store.get<SavedOrder | OrderLine[] | null>(ORDER_KEY, null);
  if (document.visibilityState !== "visible" || !saved || Array.isArray(saved) || Date.now() < saved.until) return;
  order = loadOrder();
  renderOrderButton();
  markSaved();
});

/* ---------- chrome ---------- */

function renderOrderButton() {
  const count = order.reduce((a, l) => a + l.qty, 0);
  const b = $("#orderbtn");
  b.setAttribute("aria-label", `${t().order}, ${t().items(count)}`);
  b.innerHTML = PAD() + (count ? `<span class="badge">${count}</span>` : "");
}

const countOf = (pid: string) => order.reduce((a, l) => a + (l.pid === pid ? l.qty : 0), 0);

/** The − beside Add, added the first time a dish goes in the Order (it repeats on every dish otherwise). */
function qrmOf(d: HTMLElement) {
  let rm = $<HTMLButtonElement>(".qrm", d);
  const add = $(".qadd", d);
  if (!rm && add) {
    add.insertAdjacentHTML("beforebegin", `<button type="button" class="qrm" aria-label="${t().remove}" hidden>${MINUS}</button>`);
    rm = $<HTMLButtonElement>(".qrm", d);
  }
  return rm;
}

/** How many of each dish are in the Order, on the dish photo, and the − beside Add (added here too). */
function markSaved() {
  for (const d of $$(".dish")) {
    // Analytics tells the same dish apart in each section it's placed in (see dishRow).
    const cat = d.closest<HTMLElement>("[data-category-id]");
    if (cat && !d.dataset.placementId) d.dataset.placementId = `${cat.dataset.categoryId}:${d.dataset.productId}`;
    if (!d.classList.contains("is-sold") && !$(".qadd", d)) {
      const row = $(".price-row", d);
      const acts = $(".acts", row) ?? row.appendChild(Object.assign(document.createElement("span"), { className: "acts" }));
      acts.insertAdjacentHTML("beforeend", quickAddHTML(lang));
    }
    // Add says what it will do: dishes with choices open so the guest picks them (see quickAdd).
    const p = data?.products[d.dataset.productId!];
    const add = $(".qadd", d);
    if (add && p) add.ariaLabel = `${p.optionGroups.some((g) => g.options.length) ? t().pickFirst : t().quickAdd}: ${pick(p.name, lang)}`;
    const n = countOf(d.dataset.productId!);
    const tile = $(".tile", d);
    const mark = $(".saved-mark", tile);
    const rm = n ? qrmOf(d) : $<HTMLButtonElement>(".qrm", d);
    if (rm) rm.hidden = !n;
    if (!n) mark?.remove();
    else if (!mark) tile.insertAdjacentHTML("beforeend", `<span class="saved-mark"><b>${n}</b></span>`);
    else if (mark.textContent !== String(n)) mark.innerHTML = `<b>${n}</b>`;
  }
}

/** One dish's count after a quick add or remove: the old number flips away like a rolodex card. */
function rollCount(dish: HTMLElement, up: boolean) {
  const n = countOf(dish.dataset.productId!);
  const tile = $(".tile", dish);
  const mark = $(".saved-mark", tile);
  const rm = n ? qrmOf(dish) : $<HTMLButtonElement>(".qrm", dish);
  if (rm && rm.hidden !== !n) {
    rm.hidden = !n;
    if (n && !calm()) rm.animate([{ opacity: 0, transform: `translateX(${lang === "ar" ? -8 : 8}px)` }, { opacity: 1, transform: "none" }], { duration: 260, easing: "ease-out" });
  }
  if (!n) return mark?.remove();
  if (!mark) return tile.insertAdjacentHTML("beforeend", `<span class="saved-mark"><b>${n}</b></span>`);
  const old = $$("b", mark);
  mark.style.minWidth = `${mark.offsetWidth}px`;
  mark.insertAdjacentHTML("beforeend", `<b>${n}</b>`);
  const nu = mark.lastElementChild as HTMLElement;
  if (calm()) {
    old.forEach((b) => b.remove());
    mark.style.minWidth = "";
    return;
  }
  const d = up ? 1 : -1;
  const o: KeyframeAnimationOptions = { duration: 300, easing: "cubic-bezier(.3,.7,.3,1)", fill: "forwards" };
  old.forEach((b) => b.animate([{ transform: "none", opacity: 1 }, { transform: `translateY(${-d * 100}%) rotateX(${d * 60}deg)`, opacity: 0 }], o));
  nu.animate([{ transform: `translateY(${d * 100}%) rotateX(${-d * 60}deg)`, opacity: 0 }, { transform: "none", opacity: 1 }], o).onfinish = () => {
    $$("b", mark).slice(0, -1).forEach((b) => b.remove());
    nu.getAnimations().forEach((x) => x.cancel());
    mark.style.minWidth = "";
  };
}

/**
 * When this copy of the menu was last known to be current. The service worker marks a saved copy it
 * serves offline with when it was saved (see /m/sw.js); a live check clears the mark.
 */
let checkedAt = Number(root.dataset.savedAt) || Date.now();
let fromSaved = !!root.dataset.savedAt;
function renderFoot() {
  const foot = $("#foot");
  foot.querySelector(".offline")?.remove();
  if (navigator.onLine !== false && !fromSaved) return;
  const time = new Date(checkedAt).toLocaleTimeString(lang === "ar" ? "ar-EG" : "en-GB", { hour: "2-digit", minute: "2-digit" });
  foot.insertAdjacentHTML("afterbegin", `<span class="offline">${esc(t().offline(time))}</span>`);
}

function renderChrome() {
  root.lang = lang;
  root.dir = lang === "ar" ? "rtl" : "ltr";
  document.title = `${pick(data.brand.name, lang)} · ${pick(data.branch.name, lang)}`;
  const l = $("#lang");
  l.setAttribute("aria-checked", String(lang === "ar"));
  l.setAttribute("aria-label", t().language);
  l.setAttribute("href", `?lang=${lang === "ar" ? "en" : "ar"}`);
  if (data.brand.notice) $("#notice").textContent = pick(data.brand.notice, lang);
  $("#branch").textContent = pick(data.branch.name, lang);
  const q = $<HTMLInputElement>("#q");
  q.placeholder = t().search;
  q.setAttribute("aria-label", t().search);
  $("#clear").setAttribute("aria-label", t().clear);
  $("#foot").lastElementChild!.textContent = updatedText(data, lang);
  const info = document.querySelector<HTMLElement>("#info");
  if (info) {
    info.innerHTML = infoHTML(data, lang);
    info.hidden = !info.innerHTML;
  }
  renderFoot();
  renderOrderButton();
}

function renderMain() {
  const at = new Date();
  const view = viewAt(data, at);
  $("#main").innerHTML = sectionsHTML(data, lang, view, at);
  $("#chips").innerHTML = chipsHTML(data, lang, view);
  $("#diets").innerHTML = dietChipsHTML(data, lang, view, diets);
  $("#menus").innerHTML = menusLine(view, lang);
  markSaved();
  applySearch();
  activeCat = null;
  spy();
}

/* ---------- search: filters the dishes in place ---------- */

let query = "";
/** Dietary chips the guest turned on: a dish shows only when it carries all of them. */
const diets = new Set<Dietary>();
function applySearch() {
  // أ/إ/آ, ة/ه, ى/ي and tashkeel all match each other; the menu text itself is shown unchanged.
  const q = normalizeQuery(query);
  // In Favorites mode only hearted dishes are drawn, so only they count as results.
  const favsOnly = $("#main").classList.contains("favs");
  let any = false;
  for (const sec of $$("#main .cat")) {
    let n = 0;
    for (const d of $$(".dish", sec)) {
      const p = data.products[d.dataset.productId!]!;
      const hit = (!q || [p.name.en, p.name.ar, p.description.en, p.description.ar].some((s) => normalizeQuery(s).includes(q))) && [...diets].every((x) => p.dietary?.includes(x)) && (!favsOnly || d.classList.contains("is-fav"));
      d.hidden = !hit;
      if (hit) n++;
    }
    sec.hidden = n === 0;
    if (n) any = true;
  }
  $("#chips").hidden = !!q || diets.size > 0;
  const empty = $("#empty");
  empty.hidden = any || !q;
  if (!any)
    empty.innerHTML = q && unavailable.some((n) => n.includes(q))
      ? `<strong>${t().unavailable}</strong>`
      : q ? `<strong>${t().noResults} “${esc(query)}”</strong>${t().noResultsHint}` : `<strong>${t().noResults}</strong>`;
  // Searching from far down the menu: bring the first results up under the search box instead of
  // leaving the guest at whatever is left of the page's old length.
  if (q || diets.size) {
    const top = $("#main").getBoundingClientRect().top + scrollY - $(".nav").offsetHeight;
    if (scrollY > top) scrollTo(0, Math.max(0, top));
  }
}
const q = $<HTMLInputElement>("#q");
q.addEventListener("input", () =>
  withData(() => {
    query = q.value.trim();
    $("#clear").hidden = !query;
    applySearch();
    if (!query) spy();
  }),
);
$("#clear").addEventListener("click", () => {
  q.value = "";
  query = "";
  $("#clear").hidden = true;
  applySearch();
  spy();
});

$("#diets").addEventListener("click", (e) =>
  withData(() => {
    const b = (e.target as Element).closest<HTMLElement>(".diet-chip");
    if (!b) return;
    const d = b.dataset.diet as Dietary;
    if (!diets.delete(d)) diets.add(d);
    b.setAttribute("aria-pressed", String(diets.has(d)));
    applySearch();
    if (!diets.size) spy();
  }),
);

/* ---------- category bar: highlight follows the section nearest the top ---------- */

let activeCat: string | null = null;
let spyLockUntil = 0;
let chipsTouchedAt = 0;
/** Set while the language switch lands the bar on the current category without scrolling it visibly. */
let instantChips = false;
function setActiveCat(id: string) {
  if (id === activeCat) return;
  activeCat = id;
  const chips = $("#chips");
  for (const ch of $$(".chip", chips)) ch.setAttribute("aria-current", String(ch.dataset.cat === id));
  const chip = $(`.chip[data-cat="${CSS.escape(id)}"]`, chips);
  // Leave the bar alone while the guest is swiping it.
  if (!chip || Date.now() - chipsTouchedAt < 1500) return;
  const a = chip.getBoundingClientRect();
  const b = chips.getBoundingClientRect();
  chips.scrollBy({ left: a.left + a.width / 2 - (b.left + b.width / 2), behavior: reduced() || instantChips ? "auto" : "smooth" });
}
function spy() {
  if (query || diets.size || Date.now() < spyLockUntil) return;
  const line = $(".nav").getBoundingClientRect().bottom + 16;
  const secs = $$("#main .cat");
  if (!secs.length) return;
  let cur = secs[0]!;
  for (const sec of secs) {
    if (sec.getBoundingClientRect().top <= line) cur = sec;
    else break;
  }
  setActiveCat(cur.id);
}
let spyQueued = false;
addEventListener(
  "scroll",
  () => {
    if (spyQueued) return;
    spyQueued = true;
    requestAnimationFrame(() => {
      spyQueued = false;
      spy();
    });
  },
  { passive: true },
);
$("#chips").addEventListener("click", (e) => {
  const b = (e.target as Element).closest<HTMLElement>(".chip");
  const sec = b && document.getElementById(b.dataset.cat!);
  if (!b || !sec) return;
  const top = scrollY + sec.getBoundingClientRect().top - $(".nav").offsetHeight - 8;
  spyLockUntil = Date.now() + 900;
  activeCat = null;
  chipsTouchedAt = 0;
  setActiveCat(b.dataset.cat!);
  scrollTo({ top, behavior: reduced() ? "auto" : "smooth" });
});
for (const ev of ["touchstart", "pointerdown", "wheel"]) $("#chips").addEventListener(ev, () => (chipsTouchedAt = Date.now()), { passive: true });

/* ---------- banners: a carousel with one gold pill gliding between the dots ---------- */

const track = () => document.getElementById("track");
const slideAt = (tr: HTMLElement) => Math.round(Math.abs(tr.scrollLeft) / (tr.clientWidth + 10));
/** The pill is 12px wider than a dot, so it sits 6px before the dot's left edge. */
const dotX = (i: number) => {
  const d = document.getElementById("dots")?.children[i] as HTMLElement | undefined;
  return d ? d.offsetLeft - 6 : 0;
};
function setDot(i: number, instant = false) {
  const dots = document.getElementById("dots");
  if (!dots) return;
  $$("span", dots).forEach((d, j) => d.classList.toggle("on", i === j));
  const pill = $(".pill", dots);
  if (instant) pill.style.transition = "none";
  pill.style.transform = `translateX(${dotX(i)}px)`;
  if (instant) {
    void pill.offsetWidth;
    pill.style.transition = "";
  }
}
/** The slides in the current language. The set of banners stays the one the page was drawn with. */
function renderPromos() {
  const tr = track();
  if (!tr) return;
  const ids = $$(".promo", tr).map((b) => b.dataset.bannerId);
  const now = bannersNow(data, new Date(), viewAt(data, new Date()).timezone).filter((b) => ids.includes(b.id));
  if (now.length === ids.length) tr.innerHTML = slidesHTML(now, lang);
  tr.scrollLeft = 0;
}
if (track()) {
  const tr = track()!;
  setDot(0, true);
  tr.addEventListener("scroll", () => !switching && setDot(slideAt(tr)), { passive: true });
  addEventListener("resize", () => setDot(Math.max(0, $$("#dots span").findIndex((d) => d.classList.contains("on"))), true));
  document.fonts?.ready.then(() => setDot(slideAt(tr), true));
  tr.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>(".promo");
    if (!b) return;
    if (b.dataset.goCat) return $<HTMLElement>(`.chip[data-cat="${CSS.escape(b.dataset.goCat)}"]`)?.click();
    if (!b.dataset.goPromo) return;
    measure()?.promotionClicked(b.dataset.goPromo, { tapped: e.isTrusted });
    // An offer: bring its first dish into view and light up every dish it covers.
    const dishes = $$(`#main .dish[data-promotion-id~="${CSS.escape(b.dataset.goPromo)}"]`).filter((d) => !d.closest("[hidden]"));
    if (!dishes.length) return;
    dishes[0]!.scrollIntoView({ block: "center", behavior: reduced() ? "auto" : "smooth" });
    for (const d of dishes) {
      d.classList.remove("glow");
      void d.offsetWidth;
      d.classList.add("glow");
    }
  });
  // Turn the slides every 5s until the guest touches them.
  const auto = setInterval(() => {
    if (reduced() || !scrim.hidden || switching || tr.children.length < 2) return;
    const i = (slideAt(tr) + 1) % tr.children.length;
    tr.scrollTo({ left: (lang === "ar" ? -1 : 1) * i * (tr.clientWidth + 10), behavior: "smooth" });
  }, 5000);
  tr.addEventListener("pointerdown", () => clearInterval(auto), { once: true });
}

/* ---------- sheets ---------- */

/** The analytics collector, when the menu loaded it (only while analytics is switched on). */
type Measure = {
  detailOpened(productId: string, placementId?: string, opts?: { tapped?: boolean }): boolean;
  detailClosed(): void;
  listChanged(productId: string, quantityDelta: number): void;
  listOpened(): void;
  promotionClicked(promotionId: string, opts?: { tapped?: boolean }): boolean;
};
const measure = () => (window as unknown as { __menuAnalytics?: Measure }).__menuAnalytics;

const scrim = $("#scrim");
let closing: ReturnType<typeof setTimeout> | null = null;
function openSheet(html: string, kind: "dish" | "order", again = false) {
  const stay = again || (!scrim.hidden && scrim.dataset.kind === kind && !closing);
  if (closing) {
    clearTimeout(closing);
    closing = null;
    scrim.getAnimations({ subtree: true }).forEach((a) => a.cancel());
  }
  scrim.dataset.kind = kind;
  scrim.classList.toggle("under", kind === "order");
  $("#orderbtn").classList.toggle("small", kind === "order");
  if (scrim.hidden) opener = document.activeElement as HTMLElement;
  const had = !stay || scrim.contains(document.activeElement);
  scrim.innerHTML = `<div class="sheet${stay ? " static" : ""}" role="dialog" aria-modal="true" tabindex="-1">${html}</div>`;
  scrim.hidden = false;
  document.body.style.overflow = "hidden";
  const sheet = $(".sheet", scrim);
  sheet.setAttribute("aria-label", $("h2", sheet)?.textContent ?? "");
  // Focus moves into the sheet when it opens (and stays there on a redraw), and back on close.
  if (had) sheet.focus({ preventScroll: true });
  return sheet;
}
/** The control that opened the sheet, focused again when it closes. */
let opener: HTMLElement | null = null;
function closeSheet() {
  if (scrim.hidden || closing) return;
  if (scrim.dataset.kind === "dish") measure()?.detailClosed();
  $("#orderbtn").classList.remove("small");
  const sheet = $(".sheet", scrim);
  const done = () => {
    scrim.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    closing = null;
    scrim.hidden = true;
    scrim.innerHTML = "";
    scrim.dataset.kind = "";
    document.body.style.overflow = "";
    opener?.focus({ preventScroll: true });
  };
  if (!sheet || !Element.prototype.animate || reduced()) return done();
  const isOrder = scrim.dataset.kind === "order";
  const dur = isOrder ? ms("--sheet-ms", 1300) : ms("--dish-sheet-ms", 220);
  sheet.animate([{ transform: "none" }, { transform: "translateY(100%)" }], {
    duration: dur,
    easing: isOrder ? getComputedStyle(root).getPropertyValue("--sheet-ease").trim() || "ease-in-out" : "cubic-bezier(.5,0,.75,0)",
    fill: "forwards",
  });
  scrim.animate([{ background: "rgba(10, 8, 7, .5)" }, { background: "rgba(10, 8, 7, 0)" }], { duration: dur, fill: "forwards" });
  closing = setTimeout(done, dur);
}
scrim.addEventListener("click", (e) => {
  if (e.target === scrim) closeSheet();
});
document.addEventListener("keydown", (e) => {
  if (scrim.hidden || closing) return;
  if (e.key === "Escape") closeSheet();
  // Tab and Shift+Tab go round the open sheet's controls instead of leaving it.
  else if (e.key === "Tab") {
    const els = $$<HTMLElement>("button:not(:disabled),input,textarea", scrim);
    const a = document.activeElement;
    if (!scrim.contains(a) || a === els[e.shiftKey ? 0 : els.length - 1] || (e.shiftKey && a === scrim.firstChild)) {
      e.preventDefault();
      els[e.shiftKey ? els.length - 1 : 0]?.focus();
    }
  }
});

/** A dish: pick size and options, choose how many, add it to the Order. */
/** `tapped`: opened by the guest's own tap or key press (the handler's event.isTrusted). */
function openDish(pid: string, placementId: string | undefined, tapped: boolean) {
  const p = data.products[pid];
  if (!p) return;
  measure()?.detailOpened(pid, placementId, { tapped });
  const cat = categoryOf(pid);
  const draft: OrderLine = { pid, qty: 1, sel: defaultSelection(p) };
  const sold = p.availability === "sold_out";
  const draw = (again: boolean) => {
    const ui = t();
    const now = priceNow(p);
    const groups = p.optionGroups
      .filter((g) => g.options.length)
      .map((g) => {
        const title = pick(g.name, lang) || groupTitle(g, lang);
        const note = groupNote(g, lang);
        const opts = g.options
          .map((o) => {
            const cur = optionPrice(o, now);
            const lowered = cur !== o.price;
            const fmt = (m: number) => (g.kind === "size" ? money(m) : `+ ${money(m)}`);
            const out = o.availability === "sold_out";
            const price = out ? ui.soldOut : g.kind === "size" || cur > 0 || lowered ? fmt(cur) : "";
            const on = draft.sel[g.id]?.includes(o.id);
            return `<button type="button" class="opt" data-g="${esc(g.id)}" data-o="${esc(o.id)}" aria-pressed="${!!on}"${out && !on ? " disabled" : ""}>${say(o.name, lang)}${price ? ` <small>${lowered && !out ? `<s>${esc(fmt(o.price))}</s> ` : ""}${esc(price)}</small>` : ""}</button>`;
          })
          .join("");
        return `<div class="group"><h4>${esc(title)}${note ? ` <small>${esc(note)}</small>` : ""}</h4><div class="opts">${opts}</div></div>`;
      })
      .join("");
    const missing = sold ? null : selectionProblem(p, draft.sel, lang);
    const desc = pick(p.description, lang);
    const sheet = openSheet(
      `<div class="grab"></div>
<div class="sheet-head"><h2>${say(p.name, lang)}</h2><button type="button" class="x" data-close aria-label="${ui.close}">✕</button></div>
${dishTile(p, cat ? kindOf(cat) : "glass", " hero-tile", { eager: true, sizes: TILE_SIZES.hero })}
<div class="price" style="font-size:17px">${now.displayPrice === null ? "" : missing ? priceHTML(now, data, lang) : `<span>${esc(money(unitPrice(p, draft.sel, now)))}</span>`}${sold ? ` <span class="tag sold">${ui.soldOut}</span>` : ""}${tagsHTML(p, lang)}</div>
${desc ? `<p class="desc">${esc(desc)}</p>` : ""}
${groups}
<div class="row">
<div class="stepper"><button type="button" data-q="-1" aria-label="${ui.less}">−</button><span>${draft.qty}</span><button type="button" data-q="1" aria-label="${ui.more}">+</button></div>
<button type="button" class="primary" id="add" ${sold || missing ? "disabled" : ""}>${sold ? ui.soldOutToday : PAD(18) + ui.add}</button>
</div>${missing ? `<p class="desc" role="status">${esc(missing)}</p>` : ""}`,
      "dish",
      again,
    );
    sheet.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLButtonElement>("button");
      if (!b) return;
      if (b.hasAttribute("data-close")) return closeSheet();
      if (b.dataset.g) {
        const g = p.optionGroups.find((x) => x.id === b.dataset.g)!;
        draft.sel[g.id] = toggleOption(g, draft.sel[g.id] ?? [], b.dataset.o!);
        return redraw();
      }
      if (b.dataset.q) {
        draft.qty = Math.max(1, Math.min(20, draft.qty + Number(b.dataset.q)));
        return redraw();
      }
      if (b.id === "add") {
        const line = { ...draft };
        const same = order.find((l) => sameLine(l, line));
        if (same) same.qty = Math.min(99, same.qty + line.qty);
        else order.push(line);
        saveOrder();
        measure()?.listChanged(pid, line.qty);
        b.innerHTML = TICK + t().added;
        b.disabled = true;
        setTimeout(() => {
          closeSheet();
          bump();
        }, 450);
      }
    });
  };
  const redraw = () => {
    const top = $(".sheet", scrim)?.scrollTop ?? 0;
    draw(true);
    $(".sheet", scrim).scrollTop = top;
  };
  draw(false);
}
/** The + on a dish: adds the cheapest size and first choices, without opening the dish. */
function quickAdd(btn: HTMLButtonElement, pid: string, tapped: boolean) {
  const p = data.products[pid];
  if (!p || p.availability === "sold_out") return;
  const line: OrderLine = { pid, qty: 1, sel: defaultSelection(p) };
  // Dishes with any choices inside (sizes, sides, extras) open instead, so the guest picks them
  // rather than getting the first option without asking.
  if (p.optionGroups.some((g) => g.options.length) || selectionProblem(p, line.sel, lang)) return openDish(pid, btn.closest<HTMLElement>(".dish")?.dataset.placementId, tapped);
  const same = order.find((l) => sameLine(l, line));
  if (same) same.qty = Math.min(99, same.qty + 1);
  else order.push(line);
  keepOrder();
  renderOrderButton();
  measure()?.listChanged(pid, 1);
  rollCount(btn.closest<HTMLElement>(".dish")!, true);
  btn.innerHTML = `${TICK}<span>${t().addShort}</span>`;
  btn.classList.remove("done");
  void btn.offsetWidth;
  btn.classList.add("done");
  clearTimeout(Number(btn.dataset.timer));
  btn.dataset.timer = String(
    setTimeout(() => {
      btn.innerHTML = `${PLUS}<span>${t().addShort}</span>`;
      btn.classList.remove("done");
    }, 900),
  );
  bump();
}
/** The − beside Add takes one off the dish's most recently added line. */
function quickRemove(btn: HTMLButtonElement, pid: string) {
  const k = order.map((l) => l.pid).lastIndexOf(pid);
  if (k < 0) return;
  if (--order[k]!.qty < 1) order.splice(k, 1);
  keepOrder();
  renderOrderButton();
  measure()?.listChanged(pid, -1);
  rollCount(btn.closest<HTMLElement>(".dish")!, false);
}
const bump = () => {
  const ob = $("#orderbtn");
  ob.classList.remove("bump");
  void ob.offsetWidth;
  ob.classList.add("bump");
};
$("#main").addEventListener("click", (e) => {
  const d = (e.target as Element).closest<HTMLElement>(".dish");
  if (!d) return;
  const q = (e.target as Element).closest<HTMLButtonElement>(".qadd");
  const r = (e.target as Element).closest<HTMLButtonElement>(".qrm");
  // The menu data may still be loading; the tap that asked is still the guest's own.
  const tapped = e.isTrusted;
  withData(() => (q ? quickAdd(q, d.dataset.productId!, tapped) : r ? quickRemove(r, d.dataset.productId!) : openDish(d.dataset.productId!, d.dataset.placementId, tapped)));
});

/** The Order as a guest check. An estimate only: nothing is sent anywhere. */
const orderTotal = () => {
  const off = offNow(data, new Date());
  return order.reduce((a, l) => {
    const p = data.products[l.pid]!;
    return p.availability === "sold_out" || off.has(l.pid) ? a : a + unitPrice(p, l.sel, priceNow(p)) * l.qty;
  }, 0);
};
let orderBusy = false;
function openOrder(confirming = false, again = false) {
  const ui = t();
  const off = offNow(data, new Date());
  const rows = order
    .map((l, i) => {
      const p = data.products[l.pid] as SnapshotProduct;
      const sold = p.availability === "sold_out" || off.has(l.pid);
      const det = selectionNames(p, l.sel, lang);
      return `<div class="line${sold ? " gone" : ""}">
<span class="q">${l.qty}×</span>
<div style="min-width:0"><h3>${say(p.name, lang)}</h3>${det.length ? `<div class="det">${det.map(esc).join(" · ")}</div>` : ""}${sold ? `<div class="det"><span class="tag sold">${p.availability === "sold_out" ? ui.notToday : ui.notNow}</span></div>` : ""}</div>
<span class="amt">${priceNow(p).displayPrice === null ? "" : esc(money(unitPrice(p, l.sel, priceNow(p)) * l.qty))}</span>
<div class="ctrls"><div class="stepper"><button type="button" data-i="${i}" data-d="-1" aria-label="${ui.less}">−</button><span>${l.qty}</span><button type="button" data-i="${i}" data-d="1" aria-label="${ui.more}">+</button></div><button type="button" class="rm" data-rm="${i}" aria-label="${ui.remove}">${TORN}<span>${ui.remove}</span></button></div>
</div>`;
    })
    .join("");
  const foot = !order.length
    ? ""
    : confirming
      ? `<span class="notch-wrap"><div class="confirm notched"><span>${ui.clearQuestion}</span><span style="display:flex;gap:8px"><button type="button" class="ghost" data-no>${ui.keep}</button><button type="button" class="primary" data-yes>${ui.clearOrder}</button></span></div></span>`
      : `${meta.checkout ? `<button type="button" class="primary cob" data-co>${meta.checkout[lang === "ar" ? 2 : 1]}</button>` : ""}<span class="notch-wrap"><button type="button" class="ghost notched" data-clear>${ui.clearOrder}</button></span>`;
  // Empty or not, the receipt keeps its head and estimate, so it never changes shape abruptly.
  const sheet = openSheet(
    `<div class="grab"></div>
<div class="sheet-head"><h2>${PAD()}${ui.order}</h2><button type="button" class="x" data-close aria-label="${ui.close}">✕</button></div>
<div class="check"><div class="check-head"><strong>${esc(pick(data.brand.name, lang))}</strong>${meta.table ? `<span>${esc(/^(table|طاولة)/i.test(meta.table) ? meta.table : ui.table(meta.table))}</span>` : ""}</div>${order.length ? rows : emptyHTML()}
<div class="est"><span>${ui.estimate}</span><strong>${esc(money(orderTotal()))}</strong></div>
<p class="hint" style="text-align:start;margin:4px 0 6px">${meta.checkout ? "" : ui.estimateNote}</p></div>
<div class="order-foot">${foot}</div>`,
    "order",
    again,
  );
  sheet.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>("button");
    if (!b) return;
    if (b.hasAttribute("data-close")) return closeSheet();
    if (orderBusy) return;
    if (b.hasAttribute("data-co")) return press(b, 180, () => openCheckout(b));
    if (b.hasAttribute("data-clear")) return press(b, 180, () => morphFoot(() => openOrder(true, true)));
    if (b.hasAttribute("data-no")) return press(b, 180, () => morphFoot(() => openOrder(false, true)));
    if (b.hasAttribute("data-yes")) return press(b, 200, clearAll);
    if (b.dataset.rm) return removeAt(Number(b.dataset.rm));
    if (b.dataset.d) {
      const i = Number(b.dataset.i);
      const l = order[i]!;
      if (l.qty + Number(b.dataset.d) < 1) return removeAt(i);
      const qty = Math.min(99, l.qty + Number(b.dataset.d));
      if (qty !== l.qty) measure()?.listChanged(l.pid, qty - l.qty);
      l.qty = qty;
      saveOrder();
      openOrder(false, true);
    }
  });
}
/** The checkout script loads the first time a guest taps checkout, never with the page. */
let checkoutScript: Promise<unknown> | null = null;
function openCheckout(b?: HTMLButtonElement, payment?: string) {
  if (b) b.disabled = true;
  checkoutScript ??= new Promise((ok, no) => {
    const s = document.head.appendChild(document.createElement("script"));
    s.onload = ok;
    s.onerror = no;
    s.src = meta.checkout![0];
  });
  checkoutScript.then(
    () =>
      window.menuCheckout!({
        token: meta.qrId,
        lang,
        data,
        lines: order,
        sheet: (html) => openSheet(html, "order", true),
        back: () => openOrder(false, true),
        close: closeSheet,
        placed: () => {
          order = [];
          saveOrder();
          markSaved();
        },
        payment,
      }),
    // Offline: the guest can tap again.
    () => b && (b.disabled = !!(checkoutScript = null)),
  );
}
// Back from paying online: the checkout says how it went (and empties the Order once paid).
const paid = new URLSearchParams(location.search).get("payment");
if (paid && meta.checkout) {
  history.replaceState(null, "", location.pathname);
  withData(() => openCheckout(undefined, paid));
}
const emptyHTML = () => `<div class="empty"><strong>${t().emptyOrder}</strong>${t().emptyOrderHint}</div>`;
const calm = () => reduced() || !Element.prototype.animate;

/** A springy press on a button, then the action once it has been felt. */
function press(el: HTMLElement, after: number, then: () => void) {
  if (calm()) return then();
  el.animate([{ transform: "scale(1)" }, { transform: "scale(.93)", offset: 0.35 }, { transform: "scale(1.02)", offset: 0.75 }, { transform: "scale(1)" }], { duration: 280, easing: "ease-out" });
  setTimeout(then, after);
}

/** "Clear order" grows into the confirm box and back, instead of jumping. */
function morphFoot(redraw: () => void) {
  const before = $(".order-foot .notched", scrim);
  const h0 = before?.offsetHeight ?? 0;
  const w0 = before?.offsetWidth ?? 0;
  redraw();
  const el = $(".order-foot .notched", scrim);
  if (!el || !h0 || calm()) return;
  el.style.overflow = "hidden";
  const a = el.animate([{ height: `${h0}px`, width: `${w0}px` }, { height: `${el.offsetHeight}px`, width: `${el.offsetWidth}px` }], { duration: 420, easing: "cubic-bezier(.45,0,.2,1)" });
  if (el.children.length) for (const c of el.children) c.animate([{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 1 }], { duration: 420, easing: "ease-out" });
  else el.animate([{ color: "transparent" }, { color: "transparent", offset: 0.35 }, { color: getComputedStyle(el).color }], { duration: 420 });
  a.onfinish = () => (el.style.overflow = "");
}

/*
 * Removing dishes happens in place, without redrawing the sheet, so the receipt and its footer
 * never blink: a dish slides off the check and its row closes up (one dish, or all of them for
 * Clear order); the total fades to its new value; the last one out brings in the empty note.
 */
const slideOut = (ln: HTMLElement, delay = 0) => {
  const h = ln.offsetHeight;
  const dx = lang === "ar" ? -60 : 60;
  return ln.animate(
    [
      { transform: "none", opacity: 1, height: `${h}px` },
      { transform: `translateX(${dx}px)`, opacity: 0, height: `${h}px`, offset: 0.6 },
      { transform: `translateX(${dx}px)`, opacity: 0, height: "0px", paddingTop: "0px", paddingBottom: "0px", borderBottomWidth: "0px" },
    ],
    { duration: 520, delay, easing: "cubic-bezier(.5,0,.3,1)", fill: "forwards" },
  );
};
function setTotal() {
  const z = $(".check .est strong", scrim);
  const v = money(orderTotal());
  if (!z || z.textContent === v) return;
  z.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160 }).onfinish = () => {
    z.textContent = v;
    z.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
  };
}
function reindex() {
  $$(".check .line", scrim).forEach((ln, i) => {
    for (const b of $$("[data-rm], [data-i]", ln)) b.dataset[b.dataset.rm !== undefined ? "rm" : "i"] = String(i);
  });
}
/** Clear order folds away once nothing is left to clear. */
function dropClear() {
  const w = $(".order-foot .notch-wrap", scrim);
  if (!w) return;
  const h = w.offsetHeight;
  w.animate(
    [
      { opacity: 1, transform: "none", height: `${h}px` },
      { opacity: 0, transform: "translateY(14px) scale(.92)", height: `${h}px`, offset: 0.55 },
      { opacity: 0, transform: "translateY(14px) scale(.92)", height: "0px" },
    ],
    { duration: 620, easing: "cubic-bezier(.45,0,.2,1)", fill: "forwards" },
  ).onfinish = () => w.remove();
}
/**
 * The empty note opens up where the dishes were. It grows while the last row is still closing,
 * so the sheet glides to its new height instead of dipping.
 */
function toEmpty() {
  const gone = $$(".check .line", scrim);
  setTimeout(() => gone.forEach((l) => l.remove()), 260);
  const head = $(".check .check-head", scrim);
  head.insertAdjacentHTML("afterend", emptyHTML());
  const em = head.nextElementSibling as HTMLElement;
  const h = em.offsetHeight;
  em.style.overflow = "hidden";
  em.animate([{ height: "0px", opacity: 0, paddingTop: "0px", paddingBottom: "0px", transform: "translateY(6px)" }, { opacity: 0.35, offset: 0.45 }, { height: `${h}px`, opacity: 1, transform: "none" }], {
    duration: 700,
    easing: "cubic-bezier(.25,.8,.3,1)",
  }).onfinish = () => (em.style.overflow = "");
}
function removeAt(i: number) {
  const gone = order[i];
  if (gone) measure()?.listChanged(gone.pid, -gone.qty);
  const ln = $$(".check .line", scrim)[i];
  if (!ln || calm()) {
    order.splice(i, 1);
    saveOrder();
    return openOrder(false, true);
  }
  orderBusy = true;
  const last = order.length === 1;
  if (last) {
    dropClear();
    setTimeout(toEmpty, 300);
  }
  slideOut(ln).onfinish = () => {
    order.splice(i, 1);
    if (!last) {
      ln.remove();
      reindex();
    }
    saveOrder();
    setTotal();
    orderBusy = false;
  };
}
function clearAll() {
  order.forEach((l) => measure()?.listChanged(l.pid, -l.qty));
  if (calm()) {
    order = [];
    saveOrder();
    return openOrder(false, true);
  }
  orderBusy = true;
  const lines = $$(".check .line", scrim);
  lines.forEach((ln, k) => slideOut(ln, k * 90));
  setTimeout(dropClear, 120);
  const end = 520 + (lines.length - 1) * 90;
  setTimeout(toEmpty, end - 220);
  setTimeout(() => {
    order = [];
    saveOrder();
    setTotal();
    orderBusy = false;
  }, end);
}

$("#orderbtn").addEventListener("click", () => {
  if (!scrim.hidden && scrim.dataset.kind === "order" && !closing) closeSheet();
  else {
    measure()?.listOpened();
    withData(() => openOrder());
  }
});

/* ---------- language switch ---------- */

let thumbTarget: Locale | null = null;
/** Slide the toggle's highlight onto a language. `instant` skips the slide (first draw, font swap). */
function placeThumb(l: Locale = thumbTarget ?? lang, instant = false) {
  const opt = $(`.lang > .lopt[data-l="${l}"]`);
  const th = $(".lang .thumb");
  const inner = th.firstElementChild as HTMLElement;
  if (instant) th.style.transition = inner.style.transition = "none";
  th.style.width = `${opt.offsetWidth}px`;
  th.style.transform = `translateX(${opt.offsetLeft}px)`;
  inner.style.transform = `translateX(${-opt.offsetLeft}px)`;
  if (instant) {
    void th.offsetWidth;
    th.style.transition = inner.style.transition = "";
  }
}

/** The placeholder glides to the other side of the search bar and morphs into the other language. */
function morphSearch(next: Locale, total: number) {
  const box = $(".search");
  const icon = $(":scope > svg", box);
  if (q.value) return;
  const measure = () => ({ b: box.getBoundingClientRect(), i: q.getBoundingClientRect(), c: icon.getBoundingClientRect(), rtl: getComputedStyle(box).direction === "rtl" });
  const from = measure();
  box.setAttribute("dir", next === "ar" ? "rtl" : "ltr");
  const to = measure();
  box.removeAttribute("dir");
  const ghost = (txt: string, lg: Locale) => {
    const g = document.createElement("span");
    g.className = "ph-ghost";
    g.textContent = txt;
    g.lang = lg;
    box.append(g);
    return g;
  };
  const g1 = ghost(q.placeholder, lang);
  const g2 = ghost(UI[next].search, next);
  const gi = icon.cloneNode(true) as SVGElement;
  gi.classList.add("ic-ghost");
  box.append(gi);
  const x = (m: typeof from, w: number) => (m.rtl ? m.i.right - w : m.i.left) - m.b.left;
  const ease = "cubic-bezier(.65,0,.35,1)";
  box.classList.add("morphing");
  g1.animate(
    [
      { transform: `translateX(${x(from, g1.offsetWidth)}px)`, opacity: 1, filter: "blur(0)" },
      { opacity: 0, filter: "blur(5px)", offset: 0.55 },
      { transform: `translateX(${x(to, g1.offsetWidth)}px)`, opacity: 0, filter: "blur(5px)" },
    ],
    { duration: total, easing: ease, fill: "forwards" },
  );
  g2.animate(
    [
      { transform: `translateX(${x(from, g2.offsetWidth)}px)`, opacity: 0, filter: "blur(5px)" },
      { opacity: 0, filter: "blur(5px)", offset: 0.4 },
      { transform: `translateX(${x(to, g2.offsetWidth)}px)`, opacity: 1, filter: "blur(0)" },
    ],
    { duration: total, easing: ease, fill: "forwards" },
  );
  gi.animate(
    [
      { transform: `translateX(${from.c.left - from.b.left}px) scale(1)`, opacity: 1 },
      { transform: `translateX(${from.c.left - from.b.left}px) scale(.4)`, opacity: 0, offset: 0.25 },
      { transform: `translateX(${to.c.left - to.b.left}px) scale(.4)`, opacity: 0, offset: 0.7 },
      { transform: `translateX(${to.c.left - to.b.left}px) scale(1)`, opacity: 1 },
    ],
    { duration: total, easing: "ease-in-out", fill: "forwards" },
  );
  setTimeout(() => {
    box.classList.remove("morphing");
    g1.remove();
    g2.remove();
    gi.remove();
  }, total + 20);
}

let switching = false;
function switchLang(next: Locale) {
  thumbTarget = next;
  if (next === lang) return;
  // Remember the choice for the next visit, and drop ?lang= so a refresh keeps it too.
  document.cookie = `menu_lang=${next}; path=/; max-age=31536000; samesite=lax`;
  if (location.search.includes("lang=")) history.replaceState(null, "", location.pathname + location.hash);
  // Keep the guest on the same section after the layout flips direction.
  const navH = $(".nav").getBoundingClientRect().bottom;
  const anchor = (activeCat && document.getElementById(activeCat)) || $$("#main .cat:not([hidden])").find((el) => el.getBoundingClientRect().bottom > navH);
  const offset = anchor ? anchor.getBoundingClientRect().top : 0;
  const wasScrolled = scrollY > 0;
  const apply = () => {
    lang = next;
    renderChrome();
    renderMain();
    renderPromos();
    const el = anchor && wasScrolled && document.getElementById(anchor.id);
    if (el) scrollTo(0, scrollY + el.getBoundingClientRect().top - offset);
    // Land the category bar on the current category before it swipes in.
    activeCat = null;
    chipsTouchedAt = 0;
    instantChips = true;
    spy();
    instantChips = false;
    if (!scrim.hidden && !closing) scrim.dataset.kind === "order" ? openOrder(false, true) : closeSheet();
  };
  for (const o of $$(".lang > .lopt")) o.classList.toggle("on", o.dataset.l === next);
  placeThumb(next);
  if (reduced() || !Element.prototype.animate) return apply();

  // The chips swipe sideways inside their bar; the sections on screen swipe away as cards
  // (up when going to English, down when going to Arabic) and their translations rise in.
  switching = true;
  const OUT = ms("--switch-out-ms", 720);
  const IN = ms("--switch-in-ms", 1080);
  const d = next === "ar" ? 1 : -1;
  const v = next === "en" ? 1 : -1;
  const lift = Math.round(innerHeight * 0.38);
  const chips = () => [...$("#chips").children, ...(track()?.children ?? [])] as HTMLElement[];
  const width = (el: HTMLElement) => el.parentElement!.clientWidth + 24;
  const onScreen = () =>
    $$("#main .cat:not([hidden])").filter((el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < innerHeight;
    });
  const soft = () => ["#notice", "#branch", "#foot"].map((s) => document.querySelector<HTMLElement>(s)).filter((el): el is HTMLElement => !!el);
  const swipeOut = "cubic-bezier(.5,0,.75,.35)";
  const swipeIn = "cubic-bezier(.16,.84,.3,1)";
  document.body.classList.add("rolling");
  morphSearch(next, OUT + IN);
  // The banner pill travels across the bar to where the first banner's dot sits in the new direction.
  const tr = track();
  if (tr) tr.style.scrollSnapType = "none";
  const dots = document.getElementById("dots");
  const pill = dots && $(".pill", dots);
  let pillGlide: Animation | null = null;
  if (dots && pill) {
    const fromX = new DOMMatrix(getComputedStyle(pill).transform).m41;
    dots.dir = next === "ar" ? "rtl" : "ltr";
    const toX = dotX(0);
    dots.removeAttribute("dir");
    pillGlide = pill.animate([{ transform: `translateX(${fromX}px)` }, { transform: `translateX(${toX}px)` }], { duration: OUT + IN, easing: "cubic-bezier(.65,0,.35,1)", fill: "forwards" });
  }
  const outs = [
    ...chips().map((el) => el.animate([{ transform: "none" }, { transform: `translateX(${d * width(el)}px)` }], { duration: OUT, easing: swipeOut, fill: "forwards" })),
    ...onScreen().map((sec, k) =>
      sec.animate([{ transform: "none", opacity: 1, filter: "blur(0)" }, { opacity: 0.9, filter: "blur(0)", offset: 0.3 }, { transform: `translateY(${-v * lift}px)`, opacity: 0, filter: "blur(3px)" }], {
        duration: OUT - 60 * Math.min(k, 1),
        delay: 60 * Math.min(k, 1),
        easing: swipeOut,
        fill: "forwards",
      }),
    ),
    ...soft().map((el) => el.animate([{ filter: "blur(0)", opacity: 1 }, { filter: "blur(4px)", opacity: 0.4 }], { duration: OUT, easing: "ease-in", fill: "forwards" })),
  ];
  setTimeout(() => {
    apply();
    outs.forEach((a) => a.cancel());
    chips().forEach((el) => el.animate([{ transform: `translateX(${-d * width(el)}px)` }, { transform: "none" }], { duration: IN, easing: swipeIn }));
    onScreen().forEach((sec, k) =>
      sec.animate([{ transform: `translateY(${v * lift}px)`, opacity: 0, filter: "blur(3px)" }, { opacity: 0.85, filter: "blur(0)", offset: 0.5 }, { transform: "none", opacity: 1, filter: "blur(0)" }], {
        duration: IN - 90 * Math.min(k, 1),
        delay: 90 * Math.min(k, 1),
        easing: swipeIn,
        fill: "backwards",
      }),
    );
    soft().forEach((el) => el.animate([{ filter: "blur(4px)", opacity: 0.4 }, { filter: "blur(0)", opacity: 1 }], { duration: IN, easing: "ease-out" }));
    setTimeout(() => {
      switching = false;
      document.body.classList.remove("rolling");
      if (tr) {
        tr.scrollLeft = 0;
        tr.style.scrollSnapType = "";
      }
      setDot(0, true);
      pillGlide?.cancel();
    }, IN);
  }, OUT);
}
$("#lang").addEventListener("click", (e) => {
  e.preventDefault();
  if (switching) return;
  // Without the menu data (offline on a first visit) fall back to loading the other language.
  ready.then(
    () => switchLang(lang === "ar" ? "en" : "ar"),
    () => (location.href = $("#lang").getAttribute("href")!),
  );
});

/* ---------- start ---------- */

addEventListener("online", renderFoot);
addEventListener("offline", renderFoot);
$("#tabbar").hidden = false;
placeThumb(lang, true);
document.fonts?.ready.then(() => !switching && placeThumb(undefined, true));
if ("ResizeObserver" in window) new ResizeObserver(() => !switching && placeThumb(undefined, true)).observe($("#lang"));
renderFoot();
renderOrderButton();
markSaved();
spy();
ready.catch(() => {});

// When a scheduled menu or offer switches, or the branch's day ends, reload at that moment and keep
// the guest's place. Offline, the service worker then asks to reconnect instead of showing a stale
// menu. The Order is on the phone, so it carries over.
const SCROLL_KEY = `menu-scroll:${location.pathname}`;
function reloadKeepingPlace() {
  try {
    sessionStorage.setItem(SCROLL_KEY, String(scrollY));
  } catch {
    /* no session storage */
  }
  location.reload();
}
let expiresAt = 0;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
function checkExpiry() {
  if (!expiresAt || Date.now() < expiresAt || document.visibilityState !== "visible") return;
  // Never pull the page out from under an open sheet; try again shortly.
  if (!scrim.hidden) return void setTimeout(checkExpiry, 5000);
  reloadKeepingPlace();
}
function armExpiry(at: number) {
  clearTimeout(expiryTimer);
  // A copy that is already past its expiry by this phone's clock was just served (a phone clock that
  // is off, or a saved copy the service worker vouched for): reloading would only loop.
  expiresAt = at > Date.now() ? at : 0;
  if (expiresAt) expiryTimer = setTimeout(checkExpiry, Math.min(expiresAt - Date.now() + 1000, 2147483647));
}
(() => {
  const { nextChange, expires } = JSON.parse($("#menu-schedule").textContent!) as { nextChange: string | null; expires?: string };
  try {
    const y = sessionStorage.getItem(SCROLL_KEY);
    if (y !== null) {
      sessionStorage.removeItem(SCROLL_KEY);
      scrollTo(0, Number(y));
    }
  } catch {
    /* no session storage */
  }
  armExpiry(Date.parse(expires ?? nextChange ?? "") || 0);
  document.addEventListener("visibilitychange", checkExpiry);
})();

/* ---------- live updates: a newer publication replaces the menu in place ---------- */

/** A publication that changes the brand's look, notice or banners is simpler to show by reloading. */
function sameFrame(a: MenuData, b: MenuData) {
  const ids = (d: MenuData) => bannersNow(d, new Date(), viewAt(d, new Date()).timezone).map((x) => x.id).join();
  const frame = (d: MenuData) => JSON.stringify([d.brand.design, d.brand.name, !!d.brand.notice, d.branch.name]);
  return frame(a) === frame(b) && (!track() || ids(a) === ids(b));
}

/** Swaps in another publication, keeping the guest's place and their Order. False to try again later. */
async function applyPublication(publicationId: string): Promise<boolean> {
  if (!scrim.hidden || switching) return false;
  const url = `/m/${encodeURIComponent(meta.qrId)}/menu.json?pub=${encodeURIComponent(publicationId)}`;
  const next = await ready.then(
    () => fetch(url).then((r) => (r.ok ? (r.json() as Promise<MenuData>) : null)),
    () => null,
  );
  if (!scrim.hidden || switching) return false;
  if (!next || !sameFrame(data, next)) {
    reloadKeepingPlace();
    return true;
  }
  const navH = $(".nav").getBoundingClientRect().bottom;
  const anchor = (activeCat && document.getElementById(activeCat)) || $$("#main .cat:not([hidden])").find((el) => el.getBoundingClientRect().bottom > navH);
  const offset = anchor ? anchor.getBoundingClientRect().top : 0;
  const wasScrolled = scrollY > 0;
  data = next;
  meta.publicationId = publicationId;
  $("#menu-meta").textContent = JSON.stringify({ ...JSON.parse($("#menu-meta").textContent!), publicationId });
  $("#main").dataset.menu = url;
  unavailable = viewAt(data, new Date()).unavailable.map((u) => normalizeQuery(`${u.name.en} ${u.name.ar}`));
  order = loadOrder();
  renderChrome();
  renderMain();
  renderPromos();
  const el = anchor && wasScrolled && document.getElementById(anchor.id);
  if (el) scrollTo(0, scrollY + el.getBoundingClientRect().top - offset);
  spy();
  armExpiry(menuExpiry(data, new Date()).getTime());
  // Say so, so a guest who saw the old prices knows the screen changed under them.
  document.querySelector(".fresh")?.remove();
  document.body.insertAdjacentHTML("beforeend", `<p class="offline fresh" role="status">${esc(t().fresh)}</p>`);
  setTimeout(() => document.querySelector(".fresh")?.remove(), 6000);
  return true;
}

/** Asks the worker which publication is live (a KV read, never cached). */
let liveChecking = false;
async function checkLive() {
  if (liveChecking || document.visibilityState !== "visible" || navigator.onLine === false) return;
  liveChecking = true;
  try {
    const r = await fetch(`/m/${encodeURIComponent(meta.qrId)}/live`, { cache: "no-store" });
    if (!r.ok) return;
    const { publicationId } = (await r.json()) as { publicationId: string };
    if (publicationId !== meta.publicationId && !(await applyPublication(publicationId))) return;
    checkedAt = Date.now();
    fromSaved = false;
    renderFoot();
  } catch {
    /* offline or the worker is unreachable: the footer note covers it */
  } finally {
    liveChecking = false;
  }
}
setInterval(checkLive, 30_000);
document.addEventListener("visibilitychange", checkLive);
addEventListener("online", checkLive);
// A tab restored from the back-forward cache fires neither: check as soon as it is shown again.
addEventListener("pageshow", (e) => e.persisted && void checkLive());
if (fromSaved) void checkLive();
// Keep the menu readable offline once it has loaded (see /m/sw.js).
if ("serviceWorker" in navigator && location.protocol !== "file:") {
  const firstVisit = !navigator.serviceWorker.controller;
  navigator.serviceWorker
    .register("/m/sw.js", { scope: "/m/" })
    .then(() => navigator.serviceWorker.ready)
    // This page loaded before the worker was in charge: have it save the page and menu data now, so
    // the menu still opens offline after a single scan.
    .then((reg) => { if (firstVisit) reg.active?.postMessage({ warm: [location.pathname, $("#main").dataset.menu] }); })
    .catch(() => {});
}
