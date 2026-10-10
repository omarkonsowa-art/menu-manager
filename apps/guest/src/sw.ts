/**
 * Shown offline instead of a saved menu that is no longer today's (or when nothing was saved).
 * The guest's Order lives in localStorage, so it is still there once they reconnect.
 */
export const RECONNECT_PAGE = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>المنيو · Menu</title></head>
<body id="reconnect" style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px;line-height:1.6">
<p><strong>أعد الاتصال بالإنترنت لعرض منيو اليوم وأسعاره.</strong></p>
<p lang="en" dir="ltr"><strong>Reconnect to see today's menu and prices.</strong></p>
<p style="color:#57534e">قائمة «طلبي» محفوظة على هذا الهاتف.<br><span lang="en" dir="ltr">Your Order list is saved on this phone.</span></p>
<button type="button" onclick="location.reload()" style="font:inherit;padding:8px 20px">حاول مرة أخرى · Try again</button>
<script>addEventListener("online", () => location.reload());</script>
</body></html>`;

/**
 * Service worker for /m/. Menu pages and their data are network-first, so guests always get the latest
 * published menu, with the last copy kept for when the connection drops. A saved page is only shown
 * until its X-Menu-Expires (the branch's next midnight or next scheduled switch, whichever is first);
 * after that, offline guests see RECONNECT_PAGE rather than yesterday's prices. A saved page is
 * marked with when it was saved (data-saved-at on <html>) so the footer can say so. The guest's
 * Order lives in localStorage, so it survives either way. Fonts are cache-first.
 */
export const SERVICE_WORKER = `
const PAGES = "menu-pages-v2", FONTS = "menu-fonts-v1";
const RECONNECT = ${JSON.stringify(RECONNECT_PAGE)};
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k.startsWith("menu-pages-") && k !== PAGES).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()),
));
const reconnect = () => new Response(RECONNECT, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
// Pages are kept with the moment they were saved, next to the server's X-Menu-Expires.
const save = (key, res, page) => (page
  ? res.arrayBuffer().then((body) => {
      const headers = new Headers(res.headers);
      headers.set("x-menu-saved", String(Date.now()));
      return new Response(body, { status: res.status, statusText: res.statusText, headers });
    })
  : Promise.resolve(res)
).then((copy) => caches.open(PAGES).then((c) => c.put(key, copy)));
const savedPage = (hit) => {
  const expires = hit ? Date.parse(hit.headers.get("x-menu-expires") || "") : NaN;
  if (!hit || !(Date.now() < expires)) return reconnect();
  const saved = Number(hit.headers.get("x-menu-saved")) || 0;
  return hit.text().then((html) => new Response(html.replace("<html", '<html data-saved-at="' + saved + '"'), { status: hit.status, headers: hit.headers }));
};
// On a guest's first visit the page and its menu data load before this worker controls the page,
// so nothing would be saved for offline use until a second visit. The page sends their addresses
// here once the worker is ready, and they are saved now (marked x-menu-warm so they aren't counted
// as another visit).
self.addEventListener("message", (e) => {
  const urls = e.data && Array.isArray(e.data.warm) ? e.data.warm : [];
  e.waitUntil(Promise.all(urls.map((u) => {
    const url = new URL(u, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith("/m/")) return null;
    const page = !url.pathname.endsWith("/menu.json");
    const key = page ? url.origin + url.pathname : url.href;
    return caches.open(PAGES).then((c) => c.match(key)).then((hit) => hit || fetch(url.href, { headers: { "x-menu-warm": "1" }, credentials: "same-origin" })
      .then((res) => (res.ok ? save(key, res, page) : null))).catch(() => {});
  })));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    e.respondWith(caches.open(FONTS).then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok || res.type === "opaque") c.put(req, res.clone()); return res; }))));
    return;
  }
  if (url.origin !== location.origin || !url.pathname.startsWith("/m/")) return;
  const page = req.mode === "navigate";
  if (!page && !url.pathname.endsWith("/menu.json")) return;
  // A page is kept per QR link whatever its ?lang=; menu data per publication.
  const key = page ? url.origin + url.pathname : url.href;
  e.respondWith(
    fetch(req)
      .then((res) => { if (res.ok) e.waitUntil(save(key, res.clone(), page).catch(() => {})); return res; })
      .catch(() => caches.open(PAGES).then((c) => c.match(key)).then((hit) => (page ? savedPage(hit) : hit || Response.error()))),
  );
});
`;
