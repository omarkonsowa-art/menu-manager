import { componentClasses, footerText, FEATURE_OFF_CLASS, featureOn, GUEST_FEATURES, fontsUrl, type BrandDesign, type Localized, type Locale, type MenuSnapshot } from "@menu/core";
import { cssFor } from "./styles";
import { menuExpiry } from "./freshness";
import { GLYPH_DEFS, PAD, SEARCH, UI, bannersHTML, chipsHTML, dietChipsHTML, esc, infoHTML, layoutClass, linksHTML, menuData, menusLine, pick, scheduleMeta, sectionsHTML, updatedText, viewAt } from "./view";

/** The browser script, bundled from src/client.ts at build time (see apps/guest/build.ts). */
declare const __CLIENT_JS__: string | undefined;
const CLIENT_JS = typeof __CLIENT_JS__ === "string" ? __CLIENT_JS__ : "";
/** Short hash of the checkout script (src/checkout.ts), so its address changes whenever it does. */
declare const __CHECKOUT_V__: string | undefined;
export const CHECKOUT_SRC = `/m/checkout.js?v=${typeof __CHECKOUT_V__ === "string" ? __CHECKOUT_V__ : "dev"}`;

/** Browser chrome follows the menu's colors: the header band's color in each scheme the menu shows. */
function themeMeta(design?: BrandDesign): string {
  const light = design?.branding.light.deep ?? "#231F1C";
  const dark = design ? design.branding.dark?.deep : "#0D0C0B";
  const scheme = dark ? (design?.branding.colorScheme ?? "auto") : "light";
  if (scheme === "auto") return `<meta name="color-scheme" content="light dark">\n<meta name="theme-color" content="${esc(light)}" media="(prefers-color-scheme: light)">\n<meta name="theme-color" content="${esc(dark!)}" media="(prefers-color-scheme: dark)">`;
  return `<meta name="color-scheme" content="${esc(scheme)}">\n<meta name="theme-color" content="${esc(scheme === "dark" ? dark! : light)}">`;
}

/** JSON safe to embed in a <script> element. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

const FONTS = "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Reem+Kufi:wght@500;600;700&display=swap";

/** The skewer under the wordmark: a placeholder brand mark until the logo arrives. */
const SKEWER = `<svg class="skewer" viewBox="0 0 320 18" preserveAspectRatio="none" aria-hidden="true"><line x1="0" y1="9" x2="320" y2="9" stroke="var(--char-muted)" stroke-width="1.5"/><circle cx="312" cy="9" r="4" fill="none" stroke="var(--char-muted)" stroke-width="1.5"/><rect x="24" y="2" width="34" height="14" rx="7" fill="var(--ember)"/><rect x="64" y="3" width="26" height="12" rx="6" fill="var(--on-char)" opacity=".85"/><rect x="96" y="2" width="34" height="14" rx="7" fill="var(--ember)"/><rect x="136" y="3" width="26" height="12" rx="6" fill="var(--on-char)" opacity=".85"/><rect x="168" y="2" width="34" height="14" rx="7" fill="var(--ember)"/></svg>`;

const HUMP = `<svg class="hump" viewBox="0 0 112 30" aria-hidden="true"><path d="M0 16C29 16 31 0 56 0S83 16 112 16V30H0Z" fill="var(--gold-fill)"/></svg>`;

/**
 * The whole menu in one language, readable before (or without) the script. The script then
 * takes over: Order, search, the category bar and switching language in place.
 */
export interface RenderOptions {
  /** Load the analytics collector and show the privacy link. Off until the privacy notice is approved. */
  analytics?: boolean;
  /** The table the scanned code is on, shown on the guest's Order for the waiter. */
  table?: string | null;
  /**
   * Draw for a dashboard preview frame, which has no guest worker behind it: the script reads the
   * menu data from the page itself, photos and the logo load from the guest site, and the
   * dashboard's own toggle picks the language, so the page's toggle is shown but does nothing.
   */
  preview?: { guestBaseUrl: string };
  /**
   * The branch takes online orders: the Order gets a checkout button, whose script loads only when
   * tapped. Its address and label (English, Arabic) ride in the page's meta, so menus without ordering
   * carry none of it.
   */
  ordering?: boolean;
}

/**
 * The menu footer as a slim line on the bottom bar, where guests see it without scrolling to the
 * end; a tap goes to the full text at the end of the menu. Both languages are drawn and the page's
 * lang shows one, so switching language needs no script.
 */
function tabNote(data: ReturnType<typeof menuData>): string {
  const f = footerText(data.brand.design?.branding);
  if (!f.en && !f.ar) return "";
  const line = (l: Locale) => `<span lang="${l}" dir="${l === "ar" ? "rtl" : "ltr"}">${esc(pick(f, l))}</span>`;
  return `<a class="tabnote" href="#info">${line("en")}${line("ar")}</a>`;
}

export function renderMenu(snap: MenuSnapshot, lang: Locale, token: string, at: Date = new Date(), opts: RenderOptions = {}): string {
  const ui = UI[lang];
  const data = menuData(snap);
  const view = viewAt(data, at);
  const dir = lang === "ar" ? "rtl" : "ltr";
  const other: Locale = lang === "ar" ? "en" : "ar";
  const title = `${pick(snap.brand.name, lang)} · ${pick(snap.branch.name, lang)}`;
  const design = snap.brand.design;
  const header = design?.layout.header ?? "wordmark";
  const logo = header !== "wordmark" ? design!.branding.logoUrl : null;
  const darkLogo = logo ? design!.branding.logo?.darkUrl : null;
  const names = `<span class="ar" lang="ar">${esc(snap.brand.name.ar || snap.brand.name.en)}</span><span class="en" lang="en">${esc(snap.brand.name.en)}</span>`;
  // With a dark version both logos are on the page and the colors in use pick one (see designTokens).
  const logos = logo
    ? darkLogo
      ? `<img class="logo l" src="${esc(logo)}" alt="${esc(pick(snap.brand.name, lang))}"><img class="logo d" src="${esc(darkLogo)}" alt="${esc(pick(snap.brand.name, lang))}" loading="lazy">`
      : `<img class="logo" src="${esc(logo)}" alt="${esc(pick(snap.brand.name, lang))}">`
    : "";
  const wordmark = logo ? (header === "both" ? logos + names : logos) : names;
  const icon = design?.branding.logo?.iconUrl;
  const opt = (l: Locale, label: string) => `<span class="lopt${l === lang ? " on" : ""}" data-l="${l}">${label}</span>`;
  // Search and the Order list are merchant toggles; switched off, the page keeps their markup (the script expects it) and hides them.
  const classes = [...GUEST_FEATURES.filter((f) => !featureOn(design, f)).map((f) => FEATURE_OFF_CLASS[f]), ...componentClasses(design?.branding.components)].filter(Boolean).join(" ");

  return `<!doctype html>
<html lang="${lang}" dir="${dir}"${classes ? ` class="${classes}"` : ""}>
<head>
<meta charset="utf-8">
${opts.preview?.guestBaseUrl ? `<base href="${esc(opts.preview.guestBaseUrl.replace(/\/*$/, "/"))}">\n` : ""}<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${themeMeta(design)}
<title>${esc(title)}</title>
${icon ? `<link rel="icon" href="${esc(icon)}">\n<link rel="apple-touch-icon" href="${esc(icon)}">\n` : ""}<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${esc(design ? fontsUrl(design) : FONTS)}" media="print" onload="this.media='all'">
<style>${cssFor(design)}${opts.preview ? ".lang{pointer-events:none}" : ""}</style>
</head>
<body>
${GLYPH_DEFS}
<div class="app">
${snap.brand.notice ? `<div class="notice" id="notice" role="note">${esc(pick(snap.brand.notice, lang))}</div>` : ""}
<header class="brand" dir="ltr">
<div class="brand-top">
<div class="wordmark">${wordmark}</div>
<a class="lang" id="lang" href="/m/${esc(token)}?lang=${other}" role="switch" aria-checked="${lang === "ar"}" aria-label="${ui.language}"><span class="thumb" aria-hidden="true"><span class="thumb-in"><span class="lopt">EN</span><span class="lopt">عربي</span></span></span>${opt("en", "EN")}${opt("ar", "عربي")}</a>
</div>
${logo ? "" : SKEWER}
<div class="branch" id="branch">${esc(pick(snap.branch.name, lang))}</div>
<div id="menus">${menusLine(view, lang)}</div>
</header>
${bannersHTML(data, lang, at, view.timezone)}
<div class="nav">
<label class="search">${SEARCH}<input id="q" type="search" autocomplete="off" placeholder="${ui.search}" aria-label="${ui.search}"><button type="button" class="clear" id="clear" hidden aria-label="${ui.clear}">✕</button></label>
<div class="diets" id="diets">${dietChipsHTML(data, lang, view)}</div>
<div class="chips" id="chips">${chipsHTML(data, lang, view)}</div>
</div>
<main id="main" data-menu="${esc(opts.preview ? `data:application/json,${encodeURIComponent(JSON.stringify(data))}` : `/m/${token}/menu.json?pub=${snap.publicationId}`)}" class="${layoutClass(data)}">${sectionsHTML(data, lang, view, at)}</main>
<div class="empty" id="empty" hidden></div>
<section class="info" id="info"${infoHTML(data, lang) ? "" : " hidden"}>${infoHTML(data, lang)}</section>
${linksHTML(data) ? `<section class="info" id="links">${linksHTML(data)}</section>` : ""}
<footer class="foot" id="foot">${opts.analytics ? `<a id="privacy" href="/m/${esc(token)}/privacy" data-en="${PRIVACY.en.link}" data-ar="${PRIVACY.ar.link}" style="color:inherit">${PRIVACY[lang].link}</a> · ` : ""}<span>${esc(updatedText(data, lang))}</span></footer>
</div>
<nav class="tabbar" id="tabbar" dir="ltr" hidden><div class="bar"><div class="side"></div>${HUMP}<div class="side"></div></div>${tabNote(data)}<div class="safe"></div><button type="button" class="orderbtn" id="orderbtn" aria-label="${ui.order}">${PAD()}</button></nav>
<div class="scrim" id="scrim" hidden></div>
<script type="application/json" id="menu-meta">${scriptJson({ publicationId: snap.publicationId, branchId: snap.branch.id, brandId: snap.brand.id, qrId: token, ...(opts.table ? { table: opts.table } : {}), ...(opts.ordering && !opts.preview ? { checkout: [CHECKOUT_SRC, "Order now", "اطلب الآن"] } : {}) })}</script>
<script type="application/json" id="menu-schedule">${scriptJson({ ...scheduleMeta(view), expires: menuExpiry(snap, at).toISOString() })}</script>
<script type="application/json" id="menu-unavailable">${scriptJson(view.unavailable.map((u) => `${u.name.en} ${u.name.ar}`.toLowerCase()))}</script>
<script>${CLIENT_JS}</script>
${opts.analytics ? `<script src="/a/c.js" defer></script>` : ""}
</body>
</html>`;
}

/**
 * The brand QR's branch picker: the brand's header and one link per branch with a live menu, each
 * to that branch's own QR link. Drawn in the brand's published design (from one of its live menus).
 */
/** Only the picker page uses it, so it stays out of the menu page's script. */
const PICK_BRANCH = { en: "Choose your branch", ar: "اختر الفرع" };

export function renderPicker(snap: MenuSnapshot, branches: { token: string; name: Localized }[], lang: Locale, self: string): string {
  const design = snap.brand.design;
  const other: Locale = lang === "ar" ? "en" : "ar";
  return `<!doctype html>
<html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${themeMeta(design)}
<title>${esc(pick(snap.brand.name, lang))}</title>
<link rel="stylesheet" href="${esc(design ? fontsUrl(design) : FONTS)}" media="print" onload="this.media='all'">
<style>${cssFor(design)}.picker{display:grid;gap:12px;padding:24px 16px}.picker h1{font:700 21px/1.3 var(--font-display);margin:0 0 4px}.pick{display:block;padding:14px 18px;background:var(--surface);color:var(--ink);border:1px solid var(--line);border-radius:var(--radius);font-size:17px;font-weight:600;text-decoration:none}</style>
</head>
<body>
<div class="app">
<header class="brand"><div class="brand-top"><div class="wordmark"><span class="ar">${esc(pick(snap.brand.name, lang))}</span></div><a class="lang" href="/b/${esc(self)}?lang=${other}"><span class="lopt on">${other === "ar" ? "عربي" : "EN"}</span></a></div></header>
<main class="picker"><h1>${PICK_BRANCH[lang]}</h1>${branches.map((b) => `<a class="pick" href="/m/${esc(b.token)}?lang=${lang}">${esc(pick(b.name, lang))}</a>`).join("")}</main>
</div>
</body>
</html>`;
}

/** Only the multi-brand page uses these, so they stay out of the menu page's script. */
const PICK_BRAND = { en: "Choose a restaurant", ar: "اختر المطعم" };
const HEX = /^#[0-9a-fA-F]{3,8}$/;

/**
 * The multi-brand QR's page: one tile per brand at this location, in that brand's header color with
 * its logo (or its name when it has none), each linking to the brand's branch menu here. Drawn from
 * each brand's live menu, so it shows what guests already see on those menus.
 */
export function renderPlace(brands: { snap: MenuSnapshot; token: string }[], lang: Locale, self: string): string {
  const other: Locale = lang === "ar" ? "en" : "ar";
  const tiles = brands
    .map(({ snap, token }) => {
      const name = pick(snap.brand.name, lang);
      const b = snap.brand.design?.branding;
      const bg = b && HEX.test(b.light.deep) ? b.light.deep : HEX.test(snap.brand.theme.primary) ? snap.brand.theme.primary : "#231F1C";
      const fg = b && HEX.test(b.light.onDeep) ? b.light.onDeep : "#FFFFFF";
      const logo = b?.logoUrl;
      return `<a class="brand-tile" href="/m/${esc(token)}?lang=${lang}" style="--tile:${bg};--on-tile:${fg}">${logo ? `<img src="${esc(logo)}" alt="">` : ""}<span>${esc(name)}</span></a>`;
    })
    .join("");
  return `<!doctype html>
<html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>${PICK_BRAND[lang]}</title>
<style>
:root{--bg:#F4F2EE;--ink:#1E1C1A;--muted:#6B655E}
@media (prefers-color-scheme:dark){:root{--bg:#121110;--ink:#F2EFEA;--muted:#A39C93}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif}
.place{max-width:560px;margin:0 auto;padding:20px 16px 32px}
.place-top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px}
.place h1{font-size:21px;line-height:1.3;margin:0}
.lang{color:var(--muted);font-size:15px;font-weight:600;text-decoration:none;padding:8px 12px;border:1px solid currentColor;border-radius:999px}
.brands{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.brand-tile{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;min-height:150px;padding:18px 12px;border-radius:16px;background:var(--tile);color:var(--on-tile);text-decoration:none;text-align:center;font-size:17px;font-weight:650;line-height:1.3;box-shadow:inset 0 0 0 1px rgba(128,128,128,.28)}
.brand-tile img{max-width:80%;max-height:72px;object-fit:contain}
.brand-tile:active{transform:scale(.98)}
</style>
</head>
<body>
<main class="place">
<div class="place-top"><h1>${PICK_BRAND[lang]}</h1><a class="lang" href="/p/${esc(self)}?lang=${other}" lang="${other}">${other === "ar" ? "عربي" : "EN"}</a></div>
<div class="brands">${tiles}</div>
</main>
</body>
</html>`;
}

export function renderNotFound(lang: Locale): string {
  return `<!doctype html><html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Menu</title></head>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px"><p>${UI[lang].notFound}</p><p lang="${lang === "ar" ? "en" : "ar"}">${UI[lang === "ar" ? "en" : "ar"].notFound}</p></body></html>`;
}

const PRIVACY = {
  en: {
    link: "Privacy",
    title: "Privacy on this menu",
    intro: "You can browse this menu without an account, and we never ask for your name, phone number or email. To keep the menu working well and learn which dishes guests are interested in, we measure how the menu is used.",
    collect: ["A random browser id kept on your phone for up to 180 days. It is not linked to your name, number or any account.", "Which categories and dishes you open, what you search for, which offers you tap, what you add to your Order list (the dish only), your language, and how long the menu is actively open.", "Whether you use a phone, tablet or computer.", "Your IP address, used for approximate city and to protect the service. It is kept apart from menu activity and deleted after 30 days."],
    notCollect: "Your notes in your Order list stay on your phone and are never sent to us or the kitchen. We do not use your precise location, and we do not sell your information or use it for advertising. These figures describe browsing only; they never record an order or a purchase.",
    keep: "Menu activity is kept for 24 months, then only totals that cannot identify a browser. IP addresses are kept separately, with restricted access, for 30 days.",
    whoTitle: "Who is responsible",
    who: "This menu's restaurant is run by {controller}, which decides how this information is used. Its hosting providers store it on its behalf: {providers}.",
    choicesTitle: "Your choices",
    choices: "Measurement is optional. Switching it off below stops this browser being measured and forgets its browser id on this phone; the menu works the same either way.",
    requests: "To ask what we hold about this browser, or to delete it, email {email} and include the browser id below. Because we never know who you are, this id is the only way to find your browser's activity.",
    browserId: "Browser id:",
    noBrowserId: "none on this phone",
    switchLabel: "Measure this browser",
    on: "Measurement is on for this browser.",
    off: "Measurement is off for this browser. The menu works exactly the same.",
    back: "Back to the menu",
  },
  ar: {
    link: "الخصوصية",
    title: "الخصوصية في هذا المنيو",
    intro: "يمكنك تصفح هذا المنيو دون إنشاء حساب، ولا نطلب منك أبدًا اسمك أو رقم هاتفك أو بريدك الإلكتروني. لكي يعمل المنيو بشكل جيد ولنعرف الأطباق التي تهم ضيوفنا، نقيس طريقة استخدام المنيو.",
    collect: ["معرّف عشوائي للمتصفح يُحفظ على هاتفك لمدة أقصاها 180 يومًا، ولا يرتبط باسمك أو رقمك أو أي حساب.", "الأقسام والأطباق التي تفتحها، وما تبحث عنه، والعروض التي تضغط عليها، وما تضيفه إلى «طلبي» (اسم الطبق فقط)، واللغة، والمدة التي يكون فيها المنيو مفتوحًا وقيد الاستخدام.", "هل تستخدم هاتفًا أم جهازًا لوحيًا أم كمبيوتر.", "عنوان IP لتقدير مدينتك التقريبية ولحماية الخدمة، ويُحفظ منفصلًا عن نشاط التصفح ويُحذف بعد 30 يومًا."],
    notCollect: "ملاحظاتك في «طلبي» تبقى على هاتفك ولا تُرسل إلينا أو إلى المطبخ أبدًا. لا نستخدم موقعك الدقيق، ولا نبيع معلوماتك ولا نستخدمها للإعلانات. هذه الأرقام تصف التصفح فقط، ولا تسجّل أي طلب أو عملية شراء.",
    keep: "نحتفظ بنشاط التصفح لمدة 24 شهرًا، ثم نحتفظ بالإجماليات فقط بشكل لا يمكن من خلاله تحديد أي متصفح. ونحتفظ بعناوين IP منفصلة، مع صلاحيات وصول محدودة، لمدة 30 يومًا.",
    whoTitle: "الجهة المسؤولة",
    who: "يدير مطعم هذا المنيو {controller}، وهي الجهة التي تقرر كيفية استخدام هذه المعلومات. ويخزّنها مزوّدو الاستضافة نيابةً عنها: {providers}.",
    choicesTitle: "خياراتك",
    choices: "القياس اختياري. إيقافه أدناه يوقف قياس هذا المتصفح ويحذف معرّفه من هاتفك، ويعمل المنيو بالطريقة نفسها في الحالتين.",
    requests: "لمعرفة ما نحتفظ به عن هذا المتصفح أو لحذفه، راسلنا على {email} مع ذكر معرّف المتصفح أدناه. لأننا لا نعرف هويتك أبدًا، فهذا المعرّف هو الطريقة الوحيدة للعثور على نشاط متصفحك.",
    browserId: "معرّف المتصفح:",
    noBrowserId: "لا يوجد على هذا الهاتف",
    switchLabel: "قياس هذا المتصفح",
    on: "القياس مفعّل لهذا المتصفح.",
    off: "القياس متوقف لهذا المتصفح، وسيعمل المنيو كما هو تمامًا.",
    back: "العودة إلى المنيو",
  },
} as const;

/**
 * Who answers for the data. Not decided yet: set PRIVACY_CONTROLLER_EN/_AR, PRIVACY_EMAIL and
 * PRIVACY_PROVIDERS_EN/_AR on the guest Worker once Omar and the lawyer confirm them. Until then
 * the notice shows these bracketed placeholders, so it can't be mistaken for final text.
 */
export interface PrivacyDetails {
  controller: Record<Locale, string>;
  email: string;
  providers: Record<Locale, string>;
}
export const PRIVACY_PLACEHOLDERS: PrivacyDetails = {
  controller: { en: "[COMPANY NAME — to be confirmed]", ar: "[اسم الشركة — قيد التأكيد]" },
  email: "[PRIVACY EMAIL — to be confirmed]",
  providers: { en: "[HOSTING PROVIDERS AND LOCATION — to be confirmed]", ar: "[مزوّدو الاستضافة وموقعها — قيد التأكيد]" },
};

/** Privacy notice with the "stop measuring this browser" switch (stored only on the guest's phone). */
/**
 * Shown instead of the menu while the platform has suspended the restaurant and taken its menus
 * offline. Carries the brand's name, logo and color so guests know they scanned the right code,
 * but no dishes, prices or menu data.
 */
export function renderUnavailable(snap: MenuSnapshot, lang: Locale): string {
  const other: Locale = lang === "ar" ? "en" : "ar";
  const brand = pick(snap.brand.name, lang);
  const branch = pick(snap.branch.name, lang);
  const logo = snap.brand.design?.branding.logoUrl;
  const color = /^#[0-9a-fA-F]{3,8}$/.test(snap.brand.theme.primary) ? snap.brand.theme.primary : "#333";
  return `<!doctype html><html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(brand)}</title></head>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px;margin:0">
${logo ? `<img src="${esc(logo)}" alt="${esc(brand)}" style="max-width:160px;max-height:80px">` : `<h1 style="color:${color};margin:0 0 4px">${esc(brand)}</h1>`}
${branch ? `<p style="opacity:.7;margin:0 0 24px">${esc(branch)}</p>` : ""}
<p>${UI[lang].notFound}</p><p lang="${other}" dir="${other === "ar" ? "rtl" : "ltr"}">${UI[other].notFound}</p></body></html>`;
}

export function renderPrivacy(lang: Locale, token: string, details: PrivacyDetails = PRIVACY_PLACEHOLDERS): string {
  const t = PRIVACY[lang];
  const fill = (s: string) =>
    esc(s).replace("{controller}", `<strong>${esc(details.controller[lang])}</strong>`).replace("{providers}", esc(details.providers[lang]))
      .replace("{email}", `<a href="mailto:${esc(details.email)}">${esc(details.email)}</a>`);
  return `<!doctype html>
<html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${t.title}</title>
<style>body{margin:0 auto;max-width:640px;padding:24px 16px;font:16px/1.6 system-ui,sans-serif;color:#1c1917;background:#fafaf9}h1{font-size:1.4rem}h2{font-size:1.1rem;margin-top:1.6em}a{color:inherit}code{font-size:.85em;word-break:break-all}@media (prefers-color-scheme:dark){body{color:#e7e5e4;background:#1c1917}label{border-color:#44403c;background:#292524}#state{color:#a8a29e}}label{display:flex;gap:10px;align-items:center;font-weight:600;padding:12px;border:1px solid #d6d3d1;border-radius:10px;background:#fff}input{width:20px;height:20px}#state{color:#57534e}</style>
</head>
<body>
<h1>${t.title}</h1>
<p>${t.intro}</p>
<ul>${t.collect.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>
<p>${esc(t.notCollect)}</p>
<p>${esc(t.keep)}</p>
<h2>${t.whoTitle}</h2>
<p>${fill(t.who)}</p>
<h2>${t.choicesTitle}</h2>
<p>${esc(t.choices)}</p>
<label><input type="checkbox" id="measure"> ${t.switchLabel}</label>
<p id="state" role="status"></p>
<p>${fill(t.requests)}</p>
<p>${t.browserId} <code id="vid" dir="ltr"></code></p>
<p><a href="/m/${esc(token)}?lang=${lang}">${t.back}</a></p>
<script>
(()=>{const box=document.getElementById('measure'),st=document.getElementById('state');
const get=()=>{try{return localStorage.getItem('menu_measure')!=='off'}catch{return false}};
const vid=()=>{try{return localStorage.getItem('menu_vid')}catch{return null}};
const show=()=>{box.checked=get();st.textContent=box.checked?${JSON.stringify(t.on)}:${JSON.stringify(t.off)};document.getElementById('vid').textContent=vid()||${JSON.stringify(t.noBrowserId)}};
box.addEventListener('change',()=>{try{if(box.checked)localStorage.removeItem('menu_measure');else{localStorage.setItem('menu_measure','off');localStorage.removeItem('menu_vid')}}catch{}show()});show()})();
</script>
</body>
</html>`;
}
