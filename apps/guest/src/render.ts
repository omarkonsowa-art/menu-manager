import { formatMoney, menuAt, priceAt, type Locale, type MenuNow, type MenuSnapshot, type SnapshotProduct } from "@menu/core";

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

const UI = {
  en: { privacy: "Privacy", search: "Search the menu", soldOut: "Sold out", from: "from", noResults: "No dishes match your search.", unavailable: "This dish isn't available right now.", other: "العربية", notFound: "This menu is not available.", published: "Updated" },
  ar: { privacy: "الخصوصية", search: "ابحث في القائمة", soldOut: "نفدت الكمية", from: "يبدأ من", noResults: "لا توجد أطباق مطابقة لبحثك.", unavailable: "هذا الطبق غير متاح حالياً.", other: "English", notFound: "هذه القائمة غير متاحة.", published: "آخر تحديث" },
} as const;

/** Arabic text falls back to English when a translation is missing, and vice versa. */
const pick = (t: { en: string; ar: string }, lang: Locale) => (lang === "ar" ? t.ar || t.en : t.en || t.ar);

function productCard(p: SnapshotProduct, snap: MenuSnapshot, lang: Locale, categoryId: string, view: MenuNow, at: Date): string {
  const ui = UI[lang];
  const money = (m: number) => formatMoney(m, snap.brand.currency, lang);
  // One winning offer per price at this moment; the current branch price is shown struck through beside it.
  const now = priceAt(p, at, view.timezone);
  const was = now.wasPrice !== null ? `<s class="was">${esc(money(now.wasPrice))}</s> ` : "";
  const price =
    now.displayPrice === null ? "" : `<span class="price${now.wasPrice !== null ? " offer" : ""}">${was}${now.priceIsFrom ? `${ui.from} ` : ""}${esc(money(now.displayPrice))}</span>`;
  const groups = p.optionGroups
    .map((g) => {
      const opts = g.options
        .map((o) => {
          const current = now.optionPrices[o.id] ?? o.price;
          const struck = o.id in now.optionPrices ? `<s class="was">${esc(g.kind === "size" ? money(o.price) : `+${money(o.price)}`)}</s> ` : "";
          const showPrice = g.kind === "size" ? money(current) : current > 0 || struck ? `+${money(current)}` : "";
          return `<li>${esc(pick(o.name, lang))}${showPrice ? ` <span class="opt-price">${struck}${esc(showPrice)}</span>` : ""}</li>`;
        })
        .join("");
      return `<div class="group"><span class="group-name">${esc(pick(g.name, lang))}</span><ul>${opts}</ul></div>`;
    })
    .join("");
  const soldOut = p.availability === "sold_out";
  const search = esc(`${p.name.en} ${p.name.ar} ${p.description.en} ${p.description.ar}`.toLowerCase());
  const promo = now.promotionIds.length ? ` data-promotion-id="${esc(now.promotionIds.join(" "))}"` : "";
  return `<article class="dish${soldOut ? " sold-out" : ""}" data-product-id="${esc(p.id)}" data-placement-id="${esc(`${categoryId}:${p.id}`)}"${promo} data-search="${search}">
${p.imageUrl ? `<img src="${esc(p.imageUrl)}" alt="" loading="lazy" width="96" height="96">` : ""}
<div class="body"><div class="head"><h3>${esc(pick(p.name, lang))}</h3>${soldOut ? `<span class="badge">${ui.soldOut}</span>` : price}</div>
${pick(p.description, lang) ? `<p>${esc(pick(p.description, lang))}</p>` : ""}${groups}</div></article>`;
}

/** JSON safe to embed in a <script> element. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

export interface RenderOptions {
  /** Load the analytics collector and show the privacy link. Off until the privacy notice is approved. */
  analytics?: boolean;
}

/** The guest page as it is at `at`: only the menus on now, and the offers on now. */
export function renderMenu(snap: MenuSnapshot, lang: Locale, token: string, at: Date = new Date(), opts: RenderOptions = {}): string {
  const ui = UI[lang];
  const view = menuAt(snap, at);
  const t = snap.brand.theme;
  const dir = lang === "ar" ? "rtl" : "ltr";
  const other: Locale = lang === "ar" ? "en" : "ar";
  const nav = view.categories.map((c) => `<a href="#${c.id}">${esc(pick(c.name, lang))}</a>`).join("");
  const sections = view.categories
    .map(
      (c) => `<section id="${c.id}" class="cat" data-category-id="${esc(c.id)}"><h2>${esc(pick(c.name, lang))}</h2>
${c.productIds.map((id) => productCard(snap.products[id]!, snap, lang, c.id, view, at)).join("\n")}</section>`,
    )
    .join("\n");
  const menuNames = view.menus.length ? `<div class="menus" aria-live="polite">${view.menus.map((m) => esc(pick(m.name, lang))).join(" · ")}</div>` : "";
  const title = `${pick(snap.brand.name, lang)} · ${pick(snap.branch.name, lang)}`;
  const published = new Date(snap.publishedAt).toLocaleDateString(lang === "ar" ? "ar-EG" : "en-GB", { day: "numeric", month: "short", year: "numeric" });

  return `<!doctype html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
:root{--p:${t.primary};--bg:${t.background};--s:${t.surface};--t:${t.text};--m:color-mix(in srgb,var(--t) 60%,transparent)}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--t);font:16px/1.5 ${lang === "ar" ? t.fontAr : t.fontEn}}
header{padding:20px 16px 8px;display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
header h1{margin:0;font-size:1.4rem}
header .branch{color:var(--m);font-size:.9rem}
.lang{color:var(--p);text-decoration:none;font-weight:600;padding:6px 10px;border:1px solid var(--p);border-radius:999px;white-space:nowrap}
.notice{margin:0 16px 8px;padding:8px 12px;border-radius:8px;background:#fef3c7;color:#78350f;font-size:.85rem}
.bar{position:sticky;top:0;z-index:2;background:var(--bg);padding:8px 16px;border-bottom:1px solid color-mix(in srgb,var(--t) 10%,transparent)}
.bar input{width:100%;padding:10px 12px;border-radius:10px;border:1px solid color-mix(in srgb,var(--t) 20%,transparent);font:inherit;background:var(--s)}
nav{display:flex;gap:8px;overflow-x:auto;padding-top:8px;scrollbar-width:none}
nav a{flex:none;color:var(--t);text-decoration:none;padding:6px 12px;border-radius:999px;background:var(--s);font-size:.85rem;border:1px solid color-mix(in srgb,var(--t) 12%,transparent)}
main{padding:0 16px 48px}
.cat h2{font-size:1.1rem;margin:24px 0 8px;color:var(--p);scroll-margin-top:110px}
.dish{display:flex;gap:12px;background:var(--s);border-radius:12px;padding:12px;margin-bottom:10px;box-shadow:0 1px 2px rgb(0 0 0/.06)}
.dish img{border-radius:8px;object-fit:cover;flex:none}
.body{flex:1;min-width:0}
.head{display:flex;justify-content:space-between;gap:8px;align-items:baseline}
.head h3{margin:0;font-size:1rem}
.price{font-weight:700;white-space:nowrap;color:var(--p)}
.was{font-weight:400;color:var(--m);margin-inline-end:4px}
.menus{margin:0 16px 4px;color:var(--m);font-size:.85rem}
.dish p{margin:4px 0 0;color:var(--m);font-size:.9rem}
.group{margin-top:6px;font-size:.85rem}
.group-name{font-weight:600;margin-inline-end:6px}
.group ul{display:inline;margin:0;padding:0;list-style:none}
.group li{display:inline}
.group li+li::before{content:" · ";color:var(--m)}
.opt-price{color:var(--m)}
.sold-out{opacity:.6}
.badge{font-size:.75rem;font-weight:700;background:var(--t);color:var(--s);padding:2px 8px;border-radius:999px;white-space:nowrap}
.empty{display:none;text-align:center;color:var(--m);padding:32px 0}
footer{color:var(--m);font-size:.75rem;text-align:center;padding:0 16px 24px}
</style>
</head>
<body>
<header><div><h1>${esc(pick(snap.brand.name, lang))}</h1><div class="branch">${esc(pick(snap.branch.name, lang))}</div></div>
<a class="lang" href="/m/${esc(token)}?lang=${other}" hreflang="${other}" lang="${other}">${UI[lang].other}</a></header>
${snap.brand.notice ? `<div class="notice" role="note">${esc(pick(snap.brand.notice, lang))}</div>` : ""}
${menuNames}
<div class="bar"><input type="search" id="q" placeholder="${ui.search}" aria-label="${ui.search}" autocomplete="off"><nav>${nav}</nav></div>
<main>${sections}<p class="empty" id="empty" data-none="${ui.noResults}" data-unavailable="${ui.unavailable}">${ui.noResults}</p></main>
<script type="application/json" id="menu-meta">${scriptJson({ publicationId: snap.publicationId, branchId: snap.branch.id, brandId: snap.brand.id, qrId: token })}</script>
<script type="application/json" id="menu-schedule">${scriptJson({ menuIds: view.menus.map((m) => m.id), nextChange: view.nextChange?.toISOString() ?? null })}</script>
<script type="application/json" id="menu-unavailable">${scriptJson(view.unavailable.map((u) => `${u.name.en} ${u.name.ar}`.toLowerCase()))}</script>
<footer>${ui.published} ${esc(published)}${opts.analytics ? ` · <a href="/m/${esc(token)}/privacy?lang=${lang}" style="color:inherit">${ui.privacy}</a>` : ""}</footer>
${opts.analytics ? `<script src="/a/c.js" defer></script>` : ""}
<script>
(()=>{const q=document.getElementById('q'),e=document.getElementById('empty');
q.addEventListener('input',()=>{const v=q.value.trim().toLowerCase();let any=false;
document.querySelectorAll('.cat').forEach(s=>{let n=0;s.querySelectorAll('.dish').forEach(d=>{const m=!v||d.dataset.search.includes(v);d.hidden=!m;if(m)n++});s.hidden=n===0;if(n)any=true});
const un=JSON.parse(document.getElementById('menu-unavailable').textContent);
e.textContent=!any&&v&&un.some(n=>n.includes(v))?e.dataset.unavailable:e.dataset.none;
e.style.display=any?'none':'block'})})();
(()=>{const meta=JSON.parse(document.getElementById('menu-schedule').textContent);if(!meta.nextChange)return;
const at=Date.parse(meta.nextChange),k='menu-scroll:'+location.pathname;
try{const y=sessionStorage.getItem(k);if(y!==null){sessionStorage.removeItem(k);scrollTo(0,+y)}}catch{}
const go=()=>{try{sessionStorage.setItem(k,String(scrollY))}catch{}location.reload()};
const check=()=>{if(Date.now()>=at&&document.visibilityState==='visible')go()};
setTimeout(check,Math.min(Math.max(at-Date.now()+1000,0),2147483647));document.addEventListener('visibilitychange',check)})();
</script>
</body>
</html>`;
}

export function renderNotFound(lang: Locale): string {
  return `<!doctype html><html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Menu</title></head>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px"><p>${UI[lang].notFound}</p><p lang="${lang === "ar" ? "en" : "ar"}">${UI[lang === "ar" ? "en" : "ar"].notFound}</p></body></html>`;
}

const PRIVACY = {
  en: {
    title: "Privacy on this menu",
    intro: "You can browse this menu without an account, and we never ask for your name, phone number or email. To keep the menu working well and learn which dishes guests are interested in, we measure how the menu is used.",
    collect: ["A random browser id kept on your phone for up to 180 days. It is not linked to your name, number or any account.", "Which categories and dishes you open, what you search for, which offers you tap, what you add to your Order list (the dish only), your language, and how long the menu is actively open.", "Whether you use a phone, tablet or computer.", "Your IP address, used for approximate city and to protect the service. It is kept apart from menu activity and deleted after 30 days."],
    notCollect: "Your notes in your Order list stay on your phone and are never sent to us or the kitchen. We do not use your precise location, and we do not sell your information or use it for advertising. These figures describe browsing only; they never record an order or a purchase.",
    keep: "Menu activity is kept for 24 months, then only totals that cannot identify a browser.",
    switchLabel: "Measure this browser",
    on: "Measurement is on for this browser.",
    off: "Measurement is off for this browser. The menu works exactly the same.",
    back: "Back to the menu",
  },
  ar: {
    title: "الخصوصية في هذا المنيو",
    intro: "يمكنك تصفح هذا المنيو دون إنشاء حساب، ولا نطلب منك أبدًا اسمك أو رقم هاتفك أو بريدك الإلكتروني. لكي يعمل المنيو بشكل جيد ولنعرف الأطباق التي تهم ضيوفنا، نقيس طريقة استخدام المنيو.",
    collect: ["معرّف عشوائي للمتصفح يُحفظ على هاتفك لمدة أقصاها 180 يومًا، ولا يرتبط باسمك أو رقمك أو أي حساب.", "الأقسام والأطباق التي تفتحها، وما تبحث عنه، والعروض التي تضغط عليها، وما تضيفه إلى «طلبي» (اسم الطبق فقط)، واللغة، والمدة التي يكون فيها المنيو مفتوحًا وقيد الاستخدام.", "هل تستخدم هاتفًا أم جهازًا لوحيًا أم كمبيوتر.", "عنوان IP لتقدير مدينتك التقريبية ولحماية الخدمة، ويُحفظ منفصلًا عن نشاط التصفح ويُحذف بعد 30 يومًا."],
    notCollect: "ملاحظاتك في «طلبي» تبقى على هاتفك ولا تُرسل إلينا أو إلى المطبخ أبدًا. لا نستخدم موقعك الدقيق، ولا نبيع معلوماتك ولا نستخدمها للإعلانات. هذه الأرقام تصف التصفح فقط، ولا تسجّل أي طلب أو عملية شراء.",
    keep: "نحتفظ بنشاط التصفح لمدة 24 شهرًا، ثم نحتفظ بالإجماليات فقط بشكل لا يمكن من خلاله تحديد أي متصفح.",
    switchLabel: "قياس هذا المتصفح",
    on: "القياس مفعّل لهذا المتصفح.",
    off: "القياس متوقف لهذا المتصفح، وسيعمل المنيو كما هو تمامًا.",
    back: "العودة إلى المنيو",
  },
} as const;

/** Privacy notice with the "stop measuring this browser" switch (stored only on the guest's phone). */
export function renderPrivacy(lang: Locale, token: string): string {
  const t = PRIVACY[lang];
  return `<!doctype html>
<html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${t.title}</title>
<style>body{margin:0 auto;max-width:640px;padding:24px 16px;font:16px/1.6 system-ui,sans-serif;color:#1c1917;background:#fafaf9}h1{font-size:1.4rem}label{display:flex;gap:10px;align-items:center;font-weight:600;padding:12px;border:1px solid #d6d3d1;border-radius:10px;background:#fff}input{width:20px;height:20px}#state{color:#57534e}</style>
</head>
<body>
<h1>${t.title}</h1>
<p>${t.intro}</p>
<ul>${t.collect.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>
<p>${esc(t.notCollect)}</p>
<p>${esc(t.keep)}</p>
<label><input type="checkbox" id="measure"> ${t.switchLabel}</label>
<p id="state" role="status"></p>
<p><a href="/m/${esc(token)}?lang=${lang}">${t.back}</a></p>
<script>
(()=>{const box=document.getElementById('measure'),st=document.getElementById('state');
const get=()=>{try{return localStorage.getItem('menu_measure')!=='off'}catch{return false}};
const show=()=>{box.checked=get();st.textContent=box.checked?${JSON.stringify(t.on)}:${JSON.stringify(t.off)}};
box.addEventListener('change',()=>{try{if(box.checked)localStorage.removeItem('menu_measure');else{localStorage.setItem('menu_measure','off');localStorage.removeItem('menu_vid')}}catch{}show()});show()})();
</script>
</body>
</html>`;
}
