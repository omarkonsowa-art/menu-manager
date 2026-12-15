import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { fixedLanguage, keys, MEDIA_BRAND, MEDIA_FILE, type Locale, type MenuSnapshot, type PickerEntry, type PlaceEntry } from "@menu/core";
import { PRIVACY_PLACEHOLDERS, renderMenu, renderNotFound, renderPicker, renderPlace, renderPrivacy, renderUnavailable, type PrivacyDetails } from "./render";
import { COLLECTOR_JS } from "./collector.generated";
import { acceptEvents, forwardToIngest, type IngestMessage } from "./analytics";
import { SERVICE_WORKER } from "./sw";

/** The checkout script, bundled from src/checkout.ts at build time (see apps/guest/build.ts). */
declare const __CHECKOUT_JS__: string | undefined;
const CHECKOUT_JS = typeof __CHECKOUT_JS__ === "string" ? __CHECKOUT_JS__ : "";
import { menuData } from "./view";
import { menuExpiry } from "./freshness";

export interface Env {
  MENU_KV: KVNamespace;
  SNAPSHOTS: R2Bucket;
  /**
   * One data point per menu served (index = branch id). Summed per branch per day, this is the
   * denominator for analytics tracking coverage. Optional so the menu never depends on it.
   */
  MENUS_SERVED?: AnalyticsEngineDataset;
  /**
   * Guest analytics. "on" loads the collector and accepts events; anything else (the default)
   * leaves the menu exactly as before. Stays off until Omar approves the privacy notice.
   */
  ANALYTICS?: string;
  /** Received batches wait here, so the menu never waits on the database. */
  ANALYTICS_QUEUE?: Queue<IngestMessage>;
  /** Where the queue consumer delivers batches: a service binding, or a URL plus token. */
  INGEST?: Fetcher;
  INGEST_URL?: string;
  INGEST_TOKEN?: string;
  /** Privacy notice details (see PrivacyDetails); the notice shows placeholders until they're set. */
  PRIVACY_CONTROLLER_EN?: string;
  PRIVACY_CONTROLLER_AR?: string;
  PRIVACY_EMAIL?: string;
  PRIVACY_PROVIDERS_EN?: string;
  PRIVACY_PROVIDERS_AR?: string;
  /**
   * The API Worker (service binding), for guest online orders only: POST /m/:token/order and its
   * quote. The menu itself never calls it, so menus stay up when the API is down.
   */
  API?: Fetcher;
  /** Orders per guest IP (Cloudflare rate limiting binding). Absent locally: no limit. */
  ORDER_LIMIT?: RateLimit;
  /**
   * Apple Pay on the web (Paymob's Pixel): the file Apple asks this domain to serve to verify it,
   * "apple-developer-merchantid-domain-association", pasted whole. Unset: 404, no Apple Pay.
   */
  APPLE_PAY_DOMAIN_ASSOCIATION?: string;
}

const analyticsOn = (env: Env) => env.ANALYTICS === "on";

const privacyDetails = (env: Env): PrivacyDetails => {
  const d = PRIVACY_PLACEHOLDERS;
  return {
    controller: { en: env.PRIVACY_CONTROLLER_EN || d.controller.en, ar: env.PRIVACY_CONTROLLER_AR || d.controller.ar },
    email: env.PRIVACY_EMAIL || d.email,
    providers: { en: env.PRIVACY_PROVIDERS_EN || d.providers.en, ar: env.PRIVACY_PROVIDERS_AR || d.providers.ar },
  };
};

/**
 * Guest menu worker. It reads only published data (KV pointers + R2 snapshots) and never
 * talks to the database. Only an online order (a branch that takes them) goes on to the API.
 */
const app = new Hono<{ Bindings: Env }>();

/** Snapshots are immutable, so each isolate can keep the ones it has read. */
const snapshotCache = new Map<string, MenuSnapshot>();

const LANG_COOKIE = "menu_lang";

function chooseLang(c: { req: { query(k: string): string | undefined; header(k: string): string | undefined } }, cookie: string | undefined, fallback: Locale, fixed?: Locale | null): { lang: Locale; fromQuery: boolean } {
  // The restaurant switched the language switch off and set one language: every guest gets it.
  if (fixed) return { lang: fixed, fromQuery: false };
  const q = c.req.query("lang");
  if (q === "en" || q === "ar") return { lang: q, fromQuery: true };
  if (cookie === "en" || cookie === "ar") return { lang: cookie, fromQuery: false };
  const accept = (c.req.header("accept-language") ?? "").toLowerCase();
  for (const part of accept.split(",")) {
    const tag = part.trim().split(";")[0]!.split("-")[0];
    if (tag === "ar" || tag === "en") return { lang: tag, fromQuery: false };
  }
  return { lang: fallback, fromQuery: false };
}

async function loadMenu(env: Env, token: string): Promise<{ snap: MenuSnapshot; hidden: boolean; table: string | null; ordering: boolean } | null> {
  const branchId = await env.MENU_KV.get(keys.qr(token));
  if (!branchId) return null;
  // The table and the online-ordering switch are read alongside, so they cost no extra wait.
  const [snapshotKey, hidden, table, ordering] = await Promise.all([
    env.MENU_KV.get(keys.live(branchId)),
    env.MENU_KV.get(keys.hidden(branchId)),
    env.MENU_KV.get(keys.qrTable(token)),
    env.MENU_KV.get(keys.ordering(branchId)),
  ]);
  if (!snapshotKey) return null;
  const snap = await loadSnapshot(env, snapshotKey);
  // A table code is for eating in: its Order stays a list for the waiter.
  return snap ? { snap, hidden: hidden !== null, table, ordering: ordering === "1" && !table } : null;
}

async function loadSnapshot(env: Env, snapshotKey: string): Promise<MenuSnapshot | null> {
  const cached = snapshotCache.get(snapshotKey);
  if (cached) return cached;
  const obj = await env.SNAPSHOTS.get(snapshotKey);
  if (!obj) return null;
  const snap = await obj.json<MenuSnapshot>();
  snapshotCache.set(snapshotKey, snap);
  return snap;
}

function cacheSeconds(expires: Date, now: Date) {
  return Math.max(0, Math.min(60, Math.floor((expires.getTime() - now.getTime()) / 1000)));
}

/** The publication live for a QR link, read from KV alone (the live pointer names the snapshot). */
async function livePublication(env: Env, token: string): Promise<string | null> {
  const branchId = await env.MENU_KV.get(keys.qr(token));
  if (!branchId) return null;
  // A suspended restaurant's menus are offline, so open pages are never told they're current.
  const [snapshotKey, hidden] = await Promise.all([env.MENU_KV.get(keys.live(branchId)), env.MENU_KV.get(keys.hidden(branchId))]);
  if (!snapshotKey || hidden !== null) return null;
  const prefix = keys.snapshot(branchId, "").slice(0, -".json".length);
  const pub = snapshotKey.startsWith(prefix) ? snapshotKey.slice(prefix.length, -".json".length) : "";
  return pub && keys.snapshot(branchId, pub) === snapshotKey ? pub : null;
}

// PRD 12: indexing is off by default. Search engines may still find a menu link, but won't list it.
app.use("*", async (c, next) => {
  await next();
  try {
    c.res.headers.set("X-Robots-Tag", "noindex");
  } catch {
    c.res = new Response(c.res.body, c.res);
    c.res.headers.set("X-Robots-Tag", "noindex");
  }
});

app.get("/healthz", (c) => c.text("ok"));

// Apple's check that this domain may show Apple Pay (Apple Developer > Merchant ID > Merchant Domains).
app.get("/.well-known/apple-developer-merchantid-domain-association", (c) => {
  const file = c.env.APPLE_PAY_DOMAIN_ASSOCIATION?.trim();
  if (!file) return c.text("Not found", 404);
  c.header("Cache-Control", "public, max-age=3600");
  return c.text(file);
});

// Registered before /m/:token so it isn't read as a QR token. The page asks for it with ?v=<hash>
// (CHECKOUT_SRC), so a new version is a new address and each one can be kept for a year.
app.get("/m/checkout.js", (c) => {
  c.header("Content-Type", "text/javascript; charset=utf-8");
  c.header("Cache-Control", c.req.query("v") ? "public, max-age=31536000, immutable" : "public, max-age=0, s-maxage=300");
  return c.body(CHECKOUT_JS);
});

// Registered before /m/:token so it isn't read as a QR token.
app.get("/m/sw.js", (c) => {
  c.header("Content-Type", "text/javascript; charset=utf-8");
  c.header("Cache-Control", "public, max-age=0, s-maxage=3600");
  return c.body(SERVICE_WORKER);
});

app.get("/m/:token", async (c) => {
  const token = c.req.param("token");
  const cookie = getCookie(c, LANG_COOKIE);
  const found = await loadMenu(c.env, token);
  const snap = found?.snap;
  const { lang, fromQuery } = chooseLang(c, cookie, snap?.brand.defaultLocale ?? "ar", fixedLanguage(snap?.brand.design));
  if (fromQuery) setCookie(c, LANG_COOKIE, lang, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "Lax" });
  c.header("Content-Language", lang);
  c.header("Vary", "Accept-Language, Cookie");
  const now = new Date();
  const expires = snap ? menuExpiry(snap, now) : null;
  // Short shared caching keeps the menu fast while price changes still show within a minute, and
  // never past the next moment a scheduled menu or offer switches, or the branch's day ends.
  c.header("Cache-Control", `public, max-age=0, s-maxage=${expires ? cacheSeconds(expires, now) : 60}`);
  if (!snap) return c.html(renderNotFound(lang), 404);
  // The restaurant is suspended with its menus taken offline: say so under its own name.
  if (found.hidden) return c.html(renderUnavailable(snap, lang), 503);
  c.header("X-Menu-Publication", snap.publicationId);
  // The service worker keeps this with its saved copy and won't show that copy offline after it.
  c.header("X-Menu-Expires", expires!.toISOString());
  try {
    // The service worker's own copy of a page the guest already loaded (x-menu-warm) isn't a second visit,
    // and the uptime check (every 30 minutes per branch) isn't a guest.
    if (c.req.header("x-menu-warm") !== "1" && !c.req.header("user-agent")?.startsWith("menu-uptime-check/")) c.env.MENUS_SERVED?.writeDataPoint({ indexes: [snap.branch.id], blobs: [snap.brand.id, snap.publicationId, token, lang], doubles: [1] });
  } catch {
    // Counting must never break the menu.
  }
  return c.html(renderMenu(snap, lang, token, now, { analytics: analyticsOn(c.env), table: found.table, ordering: found.ordering }));
});

// The brand QR, when the restaurant switched its branch picker on. Branch QR links never come here.
app.get("/b/:token", async (c) => {
  const raw = await c.env.MENU_KV.get(keys.picker(c.req.param("token")));
  const listed = raw ? (JSON.parse(raw) as PickerEntry).branches : [];
  const live = (await Promise.all(listed.map(async (b) => ({ ...b, key: await c.env.MENU_KV.get(keys.live(b.id)) })))).filter((b) => b.key);
  const snap = live[0] ? await loadSnapshot(c.env, live[0].key!) : null;
  const { lang, fromQuery } = chooseLang(c, getCookie(c, LANG_COOKIE), snap?.brand.defaultLocale ?? "ar", fixedLanguage(snap?.brand.design));
  if (fromQuery) setCookie(c, LANG_COOKIE, lang, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "Lax" });
  c.header("Cache-Control", "public, max-age=0, s-maxage=60");
  c.header("Vary", "Accept-Language, Cookie");
  if (!snap) return c.html(renderNotFound(lang), 404);
  // Suspension hides every branch of the organization at once, so the first one tells.
  if (await c.env.MENU_KV.get(keys.hidden(live[0]!.id))) return c.html(renderUnavailable(snap, lang), 503);
  // One branch open: nothing to choose, go straight to its menu.
  if (live.length === 1) return c.redirect(`/m/${live[0]!.token}`, 302);
  return c.html(renderPicker(snap, live, lang, c.req.param("token")));
});

// A multi-brand QR (several brands at one location): guests choose a brand, then open its branch menu.
app.get("/p/:token", async (c) => {
  const raw = await c.env.MENU_KV.get(keys.place(c.req.param("token")));
  const listed = raw ? (JSON.parse(raw) as PlaceEntry).branches : [];
  const live = (await Promise.all(listed.map(async (b) => ({ ...b, key: await c.env.MENU_KV.get(keys.live(b.id)) })))).filter((b) => b.key);
  const snaps = await Promise.all(live.map(async (b) => ({ snap: await loadSnapshot(c.env, b.key!), token: b.token })));
  const shown = snaps.filter((s): s is { snap: MenuSnapshot; token: string } => !!s.snap);
  const { lang, fromQuery } = chooseLang(c, getCookie(c, LANG_COOKIE), shown[0]?.snap.brand.defaultLocale ?? "ar");
  if (fromQuery) setCookie(c, LANG_COOKIE, lang, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "Lax" });
  c.header("Cache-Control", "public, max-age=0, s-maxage=60");
  c.header("Vary", "Accept-Language, Cookie");
  if (!shown.length) return c.html(renderNotFound(lang), 404);
  // Suspension hides every branch of the organization at once, so the first one tells.
  if (await c.env.MENU_KV.get(keys.hidden(live[0]!.id))) return c.html(renderUnavailable(shown[0]!.snap, lang), 503);
  // One brand open: nothing to choose, go straight to its menu.
  if (shown.length === 1) return c.redirect(`/m/${shown[0]!.token}`, 302);
  return c.html(renderPlace(shown, lang, c.req.param("token")));
});

/**
 * Dish photos. Each file name carries the hash of the photo, so a file never changes once written:
 * browsers and the CDN may keep it for a year. Only names the publisher makes are looked up.
 */
app.get("/media/:brandId/:file", async (c) => {
  const { brandId, file } = c.req.param();
  if (!MEDIA_BRAND.test(brandId) || !MEDIA_FILE.test(file)) return c.notFound();
  const obj = await c.env.SNAPSHOTS.get(`media/${brandId}/${file}`);
  if (!obj) return c.notFound();
  return new Response(obj.body, {
    headers: {
      "Content-Type": obj.httpMetadata?.contentType ?? "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      ETag: obj.httpEtag,
    },
  });
});

app.get("/m/:token/privacy", (c) => {
  const q = c.req.query("lang");
  const lang: Locale = q === "en" || q === "ar" ? q : (getCookie(c, LANG_COOKIE) as Locale | undefined) ?? "ar";
  return c.html(renderPrivacy(lang === "en" ? "en" : "ar", c.req.param("token"), privacyDetails(c.env)));
});

app.get("/a/c.js", (c) => {
  if (!analyticsOn(c.env)) return c.notFound();
  c.header("Content-Type", "text/javascript; charset=utf-8");
  c.header("Cache-Control", "public, max-age=300");
  return c.body(COLLECTOR_JS);
});

app.post("/a/events", async (c) => {
  if (!analyticsOn(c.env)) return c.notFound();
  return acceptEvents(c.req.raw, c.env.ANALYTICS_QUEUE);
});

/**
 * Guest online orders (Crumb Delivery). The worker only checks the branch takes them and limits
 * orders per IP; the API prices every line from the live menu and records the order.
 */
const ORDER_PATHS = { order: "/api/public/orders", quote: "/api/public/orders/quote" } as const;
async function forwardOrder(c: { env: Env; req: { param(k: "token"): string; raw: Request; header(k: string): string | undefined } }, kind: keyof typeof ORDER_PATHS): Promise<Response> {
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  const token = c.req.param("token");
  const body = (await c.req.raw.json().catch(() => null)) as Record<string, unknown> | null;
  // Problems are told in the guest's language; the checkout sends it.
  const ar = body?.lang !== "en";
  const say = (en: string, arText: string) => (ar ? arText : en);
  const branchId = await c.env.MENU_KV.get(keys.qr(token));
  const [on, table, hidden] = branchId ? await Promise.all([c.env.MENU_KV.get(keys.ordering(branchId)), c.env.MENU_KV.get(keys.qrTable(token)), c.env.MENU_KV.get(keys.hidden(branchId))]) : [null, null, null];
  if (on !== "1" || table || hidden !== null) return json({ error: say("This menu doesn't take online orders.", "هذا المنيو لا يستقبل طلبات أونلاين.") }, 404);
  if (!c.env.API) return json({ error: say("Online ordering isn't available right now. Please call the restaurant.", "الطلب أونلاين غير متاح الآن. من فضلك اتصل بالمطعم.") }, 503);
  const ip = c.req.header("cf-connecting-ip") ?? "";
  const auth = c.req.header("authorization");
  if (kind === "order" && c.env.ORDER_LIMIT && ip) {
    const { success } = await c.env.ORDER_LIMIT.limit({ key: ip });
    if (!success) return json({ error: say("Too many orders from this connection. Please wait a minute and try again.", "طلبات كثيرة من هذا الاتصال. انتظر دقيقة وحاول مرة أخرى.") }, 429);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: say("Send the order as JSON", "تعذّر قراءة الطلب") }, 400);
  const res = await c.env.API.fetch(`https://api${ORDER_PATHS[kind]}`, {
    method: "POST",
    // The app's sign-in token goes on: a guest spending a loyalty reward must be signed in.
    headers: { "content-type": "application/json", ...(ip ? { "x-guest-ip": ip } : {}), ...(auth ? { authorization: auth } : {}) },
    body: JSON.stringify({ ...body, qr: token }),
  });
  return new Response(res.body, { status: res.status, headers: { "Content-Type": res.headers.get("content-type") ?? "application/json", "Cache-Control": "no-store" } });
}

app.post("/m/:token/order", (c) => forwardOrder(c, "order"));
app.post("/m/:token/order/quote", (c) => forwardOrder(c, "quote"));

/**
 * A guest back from paying online (or waiting on it): asks the API whether the payment went through
 * and, if so, which order it became. The payment id is the key; it never names another menu's order.
 */
app.get("/m/:token/payment/:id", async (c) => {
  const id = c.req.param("id");
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  if (!/^pay_[a-z0-9]{8,32}$/.test(id)) return json({ error: "Not found" }, 404);
  if (!c.env.API) return json({ error: "Not available" }, 503);
  const res = await c.env.API.fetch(`https://api/api/public/payments/${id}?lang=${c.req.query("lang") === "en" ? "en" : "ar"}`);
  return new Response(res.body, { status: res.status, headers: { "Content-Type": res.headers.get("content-type") ?? "application/json", "Cache-Control": "no-store" } });
});

// Polled by open menus every 30 seconds to notice a new publication. KV only, never cached.
app.get("/m/:token/live", async (c) => {
  c.header("Cache-Control", "no-store");
  const publicationId = await livePublication(c.env, c.req.param("token"));
  return publicationId ? c.json({ publicationId }) : c.json({ error: "not found" }, 404);
});

app.get("/m/:token/menu.json", async (c) => {
  const pub = c.req.query("pub");
  // ?pub= names one immutable publication (the page asks for the one it was drawn from).
  if (pub !== undefined) {
    const branchId = /^[A-Za-z0-9_-]{1,64}$/.test(pub) ? await c.env.MENU_KV.get(keys.qr(c.req.param("token"))) : null;
    const hidden = branchId ? (await c.env.MENU_KV.get(keys.hidden(branchId))) !== null : false;
    const snap = branchId && !hidden ? await loadSnapshot(c.env, keys.snapshot(branchId, pub)) : null;
    if (!snap) return c.json({ error: "not found" }, 404);
    c.header("Cache-Control", "public, max-age=31536000, immutable");
    return c.json(menuData(snap));
  }
  const found = await loadMenu(c.env, c.req.param("token"));
  if (!found || found.hidden) return c.json({ error: "not found" }, 404);
  c.header("Cache-Control", "public, max-age=0, s-maxage=60");
  return c.json(found.snap);
});

export default {
  fetch: app.fetch,
  /** Queue consumer: hand stored batches to the analytics ingest service; retried if it is down. */
  async queue(batch: MessageBatch<IngestMessage>, env: Env) {
    try {
      await forwardToIngest(batch.messages.map((m) => m.body), env);
      batch.ackAll();
    } catch {
      batch.retryAll({ delaySeconds: 10 });
    }
  },
} satisfies ExportedHandler<Env, IngestMessage>;
