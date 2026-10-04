import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { createLocalDb } from "@menu/db/local";
import { computeMetrics, type AnalyticsEvent, type Batch } from "@menu/analytics";
import { ensureAnalyticsSchema, localDay } from "@menu/analytics-server";
import { createApi } from "../apps/api/src/app";
import { createAnalyticsService } from "../apps/analytics/src/app";
import { startGuest } from "../scripts/local-env";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";

/**
 * Analytics accuracy: scripted guests whose correct result is known in advance browse the real
 * Seekh Mashwy test menu (Workers runtime, Chromium phone viewport) with analytics switched on,
 * so the menu itself loads the collector. Events travel the whole pipeline: POST /a/events, the
 * queue, the consumer, the analytics service's ingest, and Postgres. What was stored is run
 * through the reporting rules and compared with the expected ledger from the analytics spec.
 * Pass = exact counts, engaged time within 2%, nothing quarantined.
 *
 * Dishes are opened and closed through the menu's own dish sheet, which reports to the collector.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let guest: Awaited<ReturnType<typeof startGuest>>;
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let browser: Browser;
let analytics: ReturnType<typeof createAnalyticsService>;
let menuUrl: string;
let branchId: string;
const INGEST_TOKEN = "test-ingest";
/** A dish hidden in the branch, and a query that matches only it. */
let hiddenQuery: string;
/** An offer on one dish, with a banner at the top of the menu that shows it. */
let promotionId: string;

const VISIBILITY_SHIM = `(() => {
  Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: () => window.__vis ?? "visible" });
  Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => (window.__vis ?? "visible") !== "visible" });
})();`;

function chromiumPath(): string | undefined {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  return existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined;
}

interface Guest {
  context: BrowserContext;
  /** Ids of every event the browser got through to /a/events. */
  sent: Set<string>;
  /** Batches posted, resent copies included. */
  posts: number;
  visit(): Promise<Page>;
}

const rows = <T>(r: unknown) => (Array.isArray(r) ? r : (r as { rows: T[] }).rows) as T[];
const ids = new Set<string>();

/**
 * Everything the pipeline stored for this test, once every event the guests sent has come out
 * the other end of the queue. Fails if any event was quarantined.
 */
async function stored(): Promise<AnalyticsEvent[]> {
  const count = async () => {
    const got = rows<{ id: string }>(
      await dbHandle.db.execute(sql`SELECT event_id::text id FROM analytics_event UNION SELECT payload->>'event_id' FROM analytics_quarantine`),
    );
    return got.filter((r) => ids.has(r.id)).length;
  };
  await expect.poll(count, { timeout: 15_000, interval: 100 }).toBeGreaterThanOrEqual(ids.size);
  const q = rows<{ reason: string; payload: AnalyticsEvent }>(await dbHandle.db.execute(sql`SELECT reason, payload FROM analytics_quarantine`));
  expect(q.filter((r) => ids.has(r.payload?.event_id))).toEqual([]);
  // Late beacons from an earlier test's closed pages can still be coming through the queue; skip them.
  return rows<{ event: AnalyticsEvent }>(await dbHandle.db.execute(sql`SELECT event FROM analytics_event ORDER BY occurred_at`))
    .map((r) => r.event)
    .filter((e) => ids.has(e.event_id));
}

async function newGuest(opts: { failFirst?: number; resendEachBatch?: boolean; storage?: Record<string, string>; clock?: Date } = {}): Promise<Guest> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-GB", deviceScaleFactor: 2 });
  if (opts.clock) await context.clock.install({ time: opts.clock });
  const g: Guest = { context, sent: new Set(), posts: 0, visit: async () => null as unknown as Page };
  let failures = opts.failFirst ?? 0;
  await context.route("**/a/events", async (route) => {
    if (failures > 0) {
      failures--;
      return route.abort("failed");
    }
    const body = route.request().postData() ?? "{}";
    const batch = JSON.parse(body) as Batch;
    for (const e of batch.events) {
      g.sent.add(e.event_id);
      ids.add(e.event_id);
    }
    await route.continue();
    g.posts++;
    if (opts.resendEachBatch) {
      // The same batch again, as a phone does when the first answer never arrived.
      await context.request.post(route.request().url(), { data: body, headers: { "content-type": "application/json" } });
      g.posts++;
    }
  });
  if (opts.storage) {
    await context.addInitScript((kv) => {
      for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v);
    }, opts.storage);
  }
  // Web fonts arrive at a different moment on every run, and the swap moves every card on the page.
  // The scripts' expected counts assume a page that holds still, so they use the fallback fonts.
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
  await context.addInitScript(VISIBILITY_SHIM);
  g.visit = async () => {
    const page = await context.newPage();
    await page.goto(menuUrl);
    await page.waitForFunction(() => !!window.__menuAnalytics);
    return page;
  };
  return g;
}

const flush = (page: Page) => page.evaluate(() => window.__menuAnalytics!.flush());
const setVisible = (page: Page, visible: boolean) =>
  page.evaluate((v) => {
    (window as unknown as { __vis: string }).__vis = v ? "visible" : "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);
/** Opens a dish from one placement in the menu's own dish sheet, keeps it open, then closes it. */
const openDish = async (page: Page, placementId: string, holdMs: number) => {
  await page.locator(`.dish[data-placement-id="${placementId}"] h3`).click();
  await page.locator("#scrim .sheet").waitFor();
  await page.waitForTimeout(holdMs);
  await page.locator("#scrim [data-close]").click();
  await page.locator("#scrim").waitFor({ state: "hidden" });
};
const engagedMs = (events: AnalyticsEvent[]) => Object.values(computeMetrics(events).engagedMsBySession).reduce((a, b) => a + b, 0);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  await ensureAnalyticsSchema(dbHandle.db);
  analytics = createAnalyticsService({ db: dbHandle.db, ingestToken: INGEST_TOKEN, authorize: () => true });
  guest = await startGuest({ analytics: { token: INGEST_TOKEN, ingest: (req) => analytics.fetch(req) } });
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: guest.store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  const seed = await seedSeekhMashwy(accounts.owner, xlsx);

  // Hide one dish whose name appears nowhere else, so searching it can only mean "not available now".
  type P = { id: string; name: { en: string; ar: string }; description: { en: string; ar: string } };
  const products = await seed.call<P[]>("GET", `/branches/${seed.branchA.id}/products`);
  const text = (p: P) => `${p.name.en} ${p.name.ar} ${p.description.en} ${p.description.ar}`.toLowerCase();
  const target = products.find((p) => {
    const q = p.name.en.trim().toLowerCase();
    return q.length >= 6 && products.every((o) => o.id === p.id || !text(o).includes(q));
  })!;
  hiddenQuery = target.name.en.trim().toLowerCase();
  await seed.call("PUT", `/branches/${seed.branchA.id}/products/${target.id}`, { availability: "hidden" });
  const offered = products.find((p) => p.id !== target.id)!;
  const promo = await seed.call<{ id: string }>("POST", `/brands/${seed.brandId}/promotions`, {
    nameEn: "Lunch deal",
    nameAr: "عرض الغداء",
    kind: "percent_off",
    value: 10,
    branchIds: [seed.branchA.id],
    productIds: [offered.id],
  });
  promotionId = promo.id;
  await seed.call("POST", `/brands/${seed.brandId}/banners`, { headline: { en: "Lunch deal", ar: "عرض الغداء" }, style: "highlight", promotionId, branchIds: [seed.branchA.id] });
  await seed.call("POST", `/branches/${seed.branchA.id}/publish`);

  menuUrl = `${guest.url}/m/${seed.branchA.qrToken}?lang=en`;
  branchId = seed.branchA.id;
  browser = await chromium.launch({ executablePath: chromiumPath() });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await guest?.mf.dispose();
  await dbHandle?.close().catch(() => {});
});

beforeEach(async () => {
  ids.clear();
  await dbHandle.db.execute(sql`TRUNCATE analytics_event, analytics_quarantine, analytics_ip`);
});

describe("analytics accuracy (scripted guests)", () => {
  it("a fling from top to bottom of the full menu counts no views and nothing seen", async () => {
    const g = await newGuest();
    const page = await g.visit();
    await page.mouse.move(195, 500);
    const bottom = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    for (let i = 0; i < 200 && (await page.evaluate(() => scrollY)) < bottom - 5; i++) await page.mouse.wheel(0, 3000);
    expect(await page.evaluate(() => scrollY)).toBeGreaterThan(bottom - 5);
    await flush(page);
    const m = computeMetrics(await stored());
    expect(m.sessions).toBe(1);
    expect(m.dishViews).toBe(0);
    expect(m.categoryViews).toBe(0);
    expect(m.dishSeen).toBe(0);
    expect((await stored()).filter((e) => e.name === "promotion_impression")).toHaveLength(0);
    await g.context.close();
  });

  it("reading one category slowly and opening three dishes counts exactly that", async () => {
    const g = await newGuest();
    const page = await g.visit();
    const placements = await page.evaluate(() => {
      const section = [...document.querySelectorAll<HTMLElement>(".cat")].find((s, i) => i > 0 && s.querySelectorAll(".dish").length >= 4)!;
      section.scrollIntoView({ block: "start" });
      return [...section.querySelectorAll<HTMLElement>(".dish")].slice(0, 3).map((d) => d.dataset.placementId!);
    });
    await page.waitForTimeout(3500);
    const visibleCards = await page.evaluate(
      () =>
        [...document.querySelectorAll<HTMLElement>("[data-product-id]")].filter((el) => {
          const r = el.getBoundingClientRect();
          const shown = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
          return shown >= r.height * 0.5 || shown >= innerHeight * 0.25;
        }).length,
    );
    for (const p of placements) await openDish(page, p, 5000);
    await flush(page);
    const m = computeMetrics(await stored());
    expect(m.dishViews).toBe(3);
    expect(m.quickCloses).toBe(0);
    expect(m.categoryViews).toBe(1);
    expect(m.dishSeen).toBe(visibleCards);
    await g.context.close();
  }, 60_000);

  it("a dish closed after half a second is a quick close, not a view", async () => {
    const g = await newGuest();
    const page = await g.visit();
    const placement = await page.locator(".dish").first().getAttribute("data-placement-id");
    await openDish(page, placement!, 400);
    await flush(page);
    const m = computeMetrics(await stored());
    expect(m.quickCloses).toBe(1);
    expect(m.dishViews).toBe(0);
    await g.context.close();
  });

  it("after switching language in place, the redrawn dishes are still measured and the Privacy link follows", async () => {
    const g = await newGuest();
    const page = await g.visit();
    const before = await page.locator("#privacy").textContent();
    await page.locator("#lang").click();
    await page.waitForFunction((was) => document.documentElement.lang !== was, await page.evaluate(() => document.documentElement.lang));
    await page.waitForFunction(() => !document.body.classList.contains("rolling"));
    const lang = await page.evaluate(() => document.documentElement.lang);
    expect(await page.locator("#privacy").textContent()).toBe(lang === "ar" ? "الخصوصية" : "Privacy");
    expect(await page.locator("#privacy").textContent()).not.toBe(before);
    // Read a few redrawn cards: each must count as seen, exactly once.
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(2500);
    await flush(page);
    const seenIds = (await stored()).filter((e) => e.name === "item_impression").map((e) => (e as { product_id?: string }).product_id);
    expect(seenIds.length).toBeGreaterThan(0);
    expect(new Set(seenIds).size).toBe(seenIds.length);
    await g.context.close();
  });

  it("a detail opened by script, not by the guest, is ignored", async () => {
    const g = await newGuest();
    const page = await g.visit();
    const accepted = await page.evaluate(() => window.__menuAnalytics!.detailOpened("p", "c:p"));
    expect(accepted).toBe(false);
    await flush(page);
    expect(computeMetrics(await stored()).dishViews).toBe(0);
    await g.context.close();
  });

  it("a dish tapped while the menu data is still loading counts once it opens; a scripted click does not", async () => {
    const g = await newGuest();
    // A slow phone connection: the dish sheet opens well after the tap, past the deliberate-tap window.
    await g.context.route("**/menu.json*", async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    const page = await g.context.newPage();
    await page.goto(menuUrl, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => !!window.__menuAnalytics);
    const placement = (await page.locator(".dish").first().getAttribute("data-placement-id"))!;
    await openDish(page, placement, 1500);
    // Past the deliberate-tap window of the close tap, a script "taps" another dish.
    await page.waitForTimeout(800);
    await page.locator(".dish").nth(1).locator("h3").evaluate((h) => (h as HTMLElement).click());
    await page.locator("#scrim .sheet").waitFor();
    await page.waitForTimeout(1500);
    await page.locator("#scrim [data-close]").click();
    await flush(page);
    const m = computeMetrics(await stored());
    expect(m.dishViews).toBe(1);
    expect(Object.keys(m.dishViewsByPlacement)).toEqual([placement]);
    await g.context.close();
  });

  it("an offer banner left on screen for over 2 s is seen exactly once, with its offer", async () => {
    const g = await newGuest();
    const page = await g.visit();
    await page.waitForTimeout(2500);
    // Away and back: the banner was already counted, so it is not counted again.
    await page.mouse.move(195, 500);
    await page.mouse.wheel(0, 1500);
    await page.waitForTimeout(300);
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(2500);
    await flush(page);
    const seen = (await stored()).filter((e) => e.name === "promotion_impression");
    expect(seen.map((e) => e.promotion_id)).toEqual([promotionId]);
    await g.context.close();
  });

  it("opening the Order list and tapping an offer banner each count once; a scripted banner tap does not", async () => {
    const g = await newGuest();
    const page = await g.visit();
    await page.locator("#orderbtn").click();
    await page.locator("#scrim .sheet").waitFor();
    await page.locator("#orderbtn").click();
    await page.locator("#scrim").waitFor({ state: "hidden" });
    await page.locator(`.promo[data-go-promo="${promotionId}"]`).click();
    // Past the deliberate-tap window, a script "taps" the banner: not the guest, so not counted.
    await page.waitForTimeout(800);
    await page.evaluate(() => document.querySelector<HTMLElement>(".promo[data-go-promo]")!.click());
    const accepted = await page.evaluate((id) => window.__menuAnalytics!.promotionClicked(id), promotionId);
    expect(accepted).toBe(false);
    await flush(page);
    const events = await stored();
    expect(events.filter((e) => e.name === "list_open")).toHaveLength(1);
    const clicks = events.filter((e) => e.name === "promotion_click");
    expect(clicks.map((e) => e.promotion_id)).toEqual([promotionId]);
    await g.context.close();
  });

  it("five minutes with the phone locked add no engaged time", async () => {
    const g = await newGuest({ clock: new Date("2026-10-05T13:00:00") });
    const page = await g.visit();
    // Count only time from here on: page load time is not part of this script.
    await flush(page);
    const before = new Set(g.sent);
    // One input with no after-effects (a wheel keeps firing scroll events while the fake clock jumps).
    await page.keyboard.press("Shift");
    await page.clock.runFor(5_000);
    await setVisible(page, false);
    await page.clock.runFor(5 * 60_000);
    await setVisible(page, true);
    await flush(page);
    const ms = engagedMs((await stored()).filter((e) => !before.has(e.event_id)));
    expect(ms).toBeGreaterThanOrEqual(5_000);
    expect(ms).toBeLessThanOrEqual(5_000 * 1.02);
    await g.context.close();
  });

  it("three idle minutes with the menu open add at most 30 engaged seconds", async () => {
    const g = await newGuest({ clock: new Date("2026-10-05T13:00:00") });
    const page = await g.visit();
    await flush(page);
    const before = new Set(g.sent);
    // One input with no after-effects (a wheel keeps firing scroll events while the fake clock jumps).
    await page.keyboard.press("Shift");
    await page.clock.runFor(3 * 60_000);
    await flush(page);
    const ms = engagedMs((await stored()).filter((e) => !before.has(e.event_id)));
    expect(ms).toBeGreaterThanOrEqual(30_000 * 0.98);
    expect(ms).toBeLessThanOrEqual(30_000 * 1.02);
    await g.context.close();
  });

  it("the same dish opened from two categories is one dish view with both placements", async () => {
    const g = await newGuest();
    const page = await g.visit();
    const pair = await page.evaluate(() => {
      const byProduct = new Map<string, string[]>();
      for (const d of document.querySelectorAll<HTMLElement>(".dish")) {
        byProduct.set(d.dataset.productId!, [...(byProduct.get(d.dataset.productId!) ?? []), d.dataset.placementId!]);
      }
      return [...byProduct.values()].find((p) => p.length >= 2)!.slice(0, 2);
    });
    for (const p of pair) await openDish(page, p, 1500);
    await flush(page);
    const m = computeMetrics(await stored());
    expect(m.dishViews).toBe(1);
    expect(Object.keys(m.dishViewsByPlacement).sort()).toEqual([...pair].sort());
    await g.context.close();
  });

  it("a dropped send is retried and resent batches change no count", async () => {
    const g = await newGuest({ failFirst: 1, resendEachBatch: true });
    const page = await g.visit();
    const placement = await page.locator(".dish").first().getAttribute("data-placement-id");
    await openDish(page, placement!, 1500);
    await flush(page);
    // The first send failed, so the close arrives with the retry a couple of seconds later.
    await expect.poll(async () => (await stored()).some((e) => e.name === "item_close"), { timeout: 15_000 }).toBe(true);
    const events = await stored();
    const m = computeMetrics(events);
    // Every batch arrived twice; the store kept one copy of each event.
    expect(g.posts).toBeGreaterThanOrEqual(2);
    expect(events.map((e) => e.event_id).sort()).toEqual([...g.sent].sort());
    expect(m.duplicatesDropped).toBe(0);
    expect(m.sessions).toBe(1);
    expect(m.dishViews).toBe(1);
    await g.context.close();
  });

  it("searches settle on the last query and failures say why", async () => {
    const g = await newGuest();
    const page = await g.visit();
    const q = page.locator("#q");
    const pause = () => page.waitForTimeout(900);
    await q.pressSequentially("ko");
    await pause();
    await q.pressSequentially("fta");
    await pause();
    await q.fill("");
    await pause();
    await q.fill("sushi");
    await pause();
    await q.fill("");
    await pause();
    await q.fill(hiddenQuery);
    await pause();
    expect(await page.locator("#empty").textContent()).toBe("This dish isn't available right now.");
    await q.fill("");
    await pause();
    await q.fill("rice");
    await pause();
    const hit = await page.locator(".dish:not([hidden])").first().getAttribute("data-placement-id");
    await openDish(page, hit!, 1500);
    await flush(page);
    const m = computeMetrics(await stored());
    expect(m.search).toEqual({ searches: 4, refinements: 1, successful: 1, noPick: 1, failedNoMatch: 1, failedUnavailable: 1 });
    await g.context.close();
  }, 30_000);

  it("three visits on three days plus one private tab are two unique browsers", async () => {
    const regular = await newGuest({ clock: new Date("2026-10-05T13:00:00") });
    for (const day of ["2026-10-05T13:00:00", "2026-10-06T13:00:00", "2026-10-07T13:00:00"]) {
      await regular.context.clock.setSystemTime(new Date(day));
      const page = await regular.visit();
      await flush(page);
      await page.close();
    }
    const privateTab = await newGuest({ clock: new Date("2026-10-08T13:00:00") });
    await flush(await privateTab.visit());
    const m = computeMetrics(await stored());
    expect(m.sessions).toBe(4);
    expect(m.uniqueBrowsers).toBe(2);
    await regular.context.close();
    await privateTab.context.close();
  });

  it("a staff phone appears in no guest metric", async () => {
    const g = await newGuest({ storage: { menu_staff: "1" } });
    const page = await g.visit();
    const placement = await page.locator(".dish").first().getAttribute("data-placement-id");
    await openDish(page, placement!, 1500);
    await flush(page);
    const m = computeMetrics(await stored());
    expect(m.internalExcluded).toBeGreaterThan(0);
    expect(m.sessions).toBe(0);
    expect(m.dishViews).toBe(0);
    await g.context.close();
  });

  it("a browser that switched measurement off sends nothing and the menu still works", async () => {
    const g = await newGuest({ storage: { menu_measure: "off" } });
    const page = await g.visit();
    const placement = await page.locator(".dish").first().getAttribute("data-placement-id");
    await openDish(page, placement!, 1500);
    await flush(page);
    await page.waitForTimeout(500);
    expect(g.posts).toBe(0);
    expect(await stored()).toHaveLength(0);
    expect(await page.locator(".dish").first().isVisible()).toBe(true);
    await g.context.close();
  });

  it("the privacy notice shows the browser id to quote in a request, and switching off forgets it", async () => {
    // Straight to the notice: a menu page left behind would send its last batch into the next test.
    const vid = "3f1c2b7e-0d4a-4c55-9e61-1a2b3c4d5e6f";
    const g = await newGuest({ storage: { menu_vid: vid } });
    const page = await g.context.newPage();
    await page.goto(menuUrl.replace("?lang=en", "/privacy?lang=en"));
    expect(await page.locator("#vid").textContent()).toBe(vid);
    // Not decided yet, so the notice says so rather than naming anyone.
    expect(await page.locator("body").textContent()).toContain("[COMPANY NAME — to be confirmed]");
    await page.locator("#measure").uncheck();
    expect(await page.locator("#vid").textContent()).toBe("none on this phone");
    expect(await page.evaluate(() => localStorage.getItem("menu_measure"))).toBe("off");
    await g.context.close();
  });

  it("the dashboard figures after the daily rollup match the rules", async () => {
    const g = await newGuest();
    const page = await g.visit();
    const placement = await page.locator(".dish").first().getAttribute("data-placement-id");
    await openDish(page, placement!, 1500);
    await page.locator("#q").fill("sushi");
    await page.waitForTimeout(900);
    await flush(page);
    const m = computeMetrics(await stored());

    const auth = { authorization: `Bearer ${INGEST_TOKEN}` };
    const rollup = await analytics.request("/internal/rollup", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: "{}" });
    expect(rollup.status).toBe(200);
    const today = localDay(Date.now());
    const get = async (path: string) => {
      const res = await analytics.request(`/analytics${path}?from=${today}&to=${today}`);
      expect(res.status).toBe(200);
      return res.json() as Promise<Record<string, any>>;
    };
    const summary = await get(`/branches/${branchId}/summary`);
    expect(summary.sessions).toBe(m.sessions);
    expect(summary.dishViews).toBe(m.dishViews);
    expect(summary.dishSeen).toBe(m.dishSeen);
    expect(summary.uniqueBrowsers.count).toBe(1);
    expect(summary.searches.failedNotOnMenu).toBe(1);
    // Under 30 sessions, rates are hidden rather than shown as 100%.
    expect(summary.engagedRate).toBeNull();
    const dishes = (await get(`/branches/${branchId}/dishes`)) as unknown as { productId: string; views: number }[];
    expect(dishes.find((d) => d.views === 1)?.productId).toBe(Object.keys(m.dishViewsByProduct)[0]);
    // Searched by one session only, so the text stays hidden under "other".
    const searches = await get(`/branches/${branchId}/searches`);
    expect(searches.queries).toEqual([]);
    expect(searches.other.failedNotOnMenu).toBe(1);
    const platform = await get(`/platform/summary`);
    expect(platform.sessions).toBe(m.sessions);
    await g.context.close();
  });
});
