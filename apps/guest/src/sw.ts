/**
 * Service worker for /m/. Menu pages and their data are network-first, so guests always get the latest
 * published menu, with the last copy kept for when the connection drops. The guest's Order
 * lives in localStorage, so it survives either way. Fonts are cache-first.
 */
export const SERVICE_WORKER = `
const PAGES = "menu-pages-v1", FONTS = "menu-fonts-v1";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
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
      .then((res) => { if (res.ok) { const copy = res.clone(); caches.open(PAGES).then((c) => c.put(key, copy)); } return res; })
      .catch(() => caches.open(PAGES).then((c) => c.match(key)).then((hit) => hit || Response.error())),
  );
});
`;
