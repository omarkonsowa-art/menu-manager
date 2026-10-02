import type { Locale, MenuSnapshot } from "@menu/core";
import { CSS } from "./styles";
import { GLYPH_DEFS, PAD, SEARCH, UI, chipsHTML, esc, menuData, menusLine, pick, scheduleMeta, sectionsHTML, updatedText, viewAt } from "./view";

/** The browser script, bundled from src/client.ts at build time (see apps/guest/build.ts). */
declare const __CLIENT_JS__: string | undefined;
const CLIENT_JS = typeof __CLIENT_JS__ === "string" ? __CLIENT_JS__ : "";

/** JSON safe to embed in a <script> element. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

const FONTS = "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=Reem+Kufi:wght@500;600;700&display=swap";

/** The skewer under the wordmark: a placeholder brand mark until the logo arrives. */
const SKEWER = `<svg class="skewer" viewBox="0 0 320 18" preserveAspectRatio="none" aria-hidden="true"><line x1="0" y1="9" x2="320" y2="9" stroke="var(--char-muted)" stroke-width="1.5"/><circle cx="312" cy="9" r="4" fill="none" stroke="var(--char-muted)" stroke-width="1.5"/><rect x="24" y="2" width="34" height="14" rx="7" fill="var(--ember)"/><rect x="64" y="3" width="26" height="12" rx="6" fill="var(--on-char)" opacity=".85"/><rect x="96" y="2" width="34" height="14" rx="7" fill="var(--ember)"/><rect x="136" y="3" width="26" height="12" rx="6" fill="var(--on-char)" opacity=".85"/><rect x="168" y="2" width="34" height="14" rx="7" fill="var(--ember)"/></svg>`;

const HUMP = `<svg class="hump" viewBox="0 0 132 44" aria-hidden="true"><path d="M0 16C34 16 36 0 66 0S98 16 132 16V44H0Z" fill="var(--gold-fill)"/></svg>`;

/**
 * The whole menu in one language, readable before (or without) the script. The script then
 * takes over: Order, search, the category bar and switching language in place.
 */
export function renderMenu(snap: MenuSnapshot, lang: Locale, token: string, at: Date = new Date()): string {
  const ui = UI[lang];
  const data = menuData(snap);
  const view = viewAt(data, at);
  const dir = lang === "ar" ? "rtl" : "ltr";
  const other: Locale = lang === "ar" ? "en" : "ar";
  const title = `${pick(snap.brand.name, lang)} · ${pick(snap.branch.name, lang)}`;
  const opt = (l: Locale, label: string) => `<span class="lopt${l === lang ? " on" : ""}" data-l="${l}">${label}</span>`;

  return `<!doctype html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#231F1C">
<title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${FONTS}" media="print" onload="this.media='all'">
<style>${CSS}</style>
</head>
<body>
${GLYPH_DEFS}
<div class="app">
${snap.brand.notice ? `<div class="notice" id="notice" role="note">${esc(pick(snap.brand.notice, lang))}</div>` : ""}
<header class="brand" dir="ltr">
<div class="brand-top">
<div class="wordmark"><span class="ar" lang="ar">${esc(snap.brand.name.ar || snap.brand.name.en)}</span><span class="en" lang="en">${esc(snap.brand.name.en)}</span></div>
<a class="lang" id="lang" href="/m/${esc(token)}?lang=${other}" role="switch" aria-checked="${lang === "ar"}" aria-label="${ui.language}"><span class="thumb" aria-hidden="true"><span class="thumb-in"><span class="lopt">EN</span><span class="lopt">عربي</span></span></span>${opt("en", "EN")}${opt("ar", "عربي")}</a>
</div>
${SKEWER}
<div class="branch" id="branch">${esc(pick(snap.branch.name, lang))}</div>
<div id="menus">${menusLine(view, lang)}</div>
</header>
<div class="nav">
<label class="search">${SEARCH}<input id="q" type="search" autocomplete="off" placeholder="${ui.search}" aria-label="${ui.search}"><button type="button" class="clear" id="clear" hidden aria-label="${ui.clear}">✕</button></label>
<div class="chips" id="chips">${chipsHTML(data, lang, view)}</div>
</div>
<main id="main" data-menu="/m/${esc(token)}/menu.json?pub=${esc(snap.publicationId)}">${sectionsHTML(data, lang, view, at)}</main>
<div class="empty" id="empty" hidden></div>
<footer class="foot" id="foot"><span>${esc(updatedText(data, lang))}</span></footer>
</div>
<nav class="tabbar" id="tabbar" dir="ltr" hidden><div class="bar"><div class="side"></div>${HUMP}<div class="side"></div></div><div class="safe"></div><button type="button" class="orderbtn" id="orderbtn" aria-label="${ui.order}">${PAD()}</button></nav>
<div class="scrim" id="scrim" hidden></div>
<script type="application/json" id="menu-meta">${scriptJson({ publicationId: snap.publicationId, branchId: snap.branch.id, brandId: snap.brand.id, qrId: token })}</script>
<script type="application/json" id="menu-schedule">${scriptJson(scheduleMeta(view))}</script>
<script type="application/json" id="menu-unavailable">${scriptJson(view.unavailable.map((u) => `${u.name.en} ${u.name.ar}`.toLowerCase()))}</script>
<script>${CLIENT_JS}</script>
</body>
</html>`;
}

export function renderNotFound(lang: Locale): string {
  return `<!doctype html><html lang="${lang}" dir="${lang === "ar" ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Menu</title></head>
<body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px"><p>${UI[lang].notFound}</p><p lang="${lang === "ar" ? "en" : "ar"}">${UI[lang === "ar" ? "en" : "ar"].notFound}</p></body></html>`;
}
