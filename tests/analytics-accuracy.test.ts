import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { createLocalDb } from "@menu/db/local";
import { computeMetrics, type AnalyticsEvent, type Batch } from "@menu/analytics";
import { createApi } from "../apps/api/src/app";
import { startGuest } from "../scripts/local-env";
import { seedSeekhMashwy } from "../scripts/seed";

/**
 * Analytics accuracy: scripted guests whose correct result is known in advance browse the real
 * Seekh Mashwy test menu (Workers runtime, Chromium phone viewport) with the collector loaded.
 * Every batch the collector sends is captured, run through the reporting rules, and compared
 * with the expected ledger from the analytics spec. Pass = exact counts, engaged time within 2%.
 *
 * The guest menu does not load the collector or have a dish detail view yet, so both are
 * injected here: the collector bundle, and a minimal detail dialog that calls the collector's
 * detailOpened/detailClosed hooks the way the real detail view will.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let guest: Awaited<ReturnType<typeof startGuest>>;
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let browser: Browser;
let collectorJs: string;
let menuUrl: string;
/** A dish hidden in the branch, and a query that matches only it. */
let hiddenQuery: string;

const VISIBILITY_SHIM = `(() => {
  Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: () => window.__vis ?? "visible" });
  Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: () => (window.__vis ?? "visible") !== "visible" });
})();`;

const DETAIL_FIXTURE = `addEventListener("DOMContentLoaded", () => {
  const d = document.createElement("dialog");
  d.id = "detail";
  d.innerHTML = '<button id="close">Close</button>';
  document.body.append(d);
  document.addEventListener("click", (e) => {
    const card = e.target.closest?.(".dish");
    if (card && !d.open) {
      d.showModal();
      window.__menuAnalytics?.detailOpened(card.dataset.productId, card.dataset.placementId);
    }
  });
  d.querySelector("#close").addEventListener("click", () => {
    d.close();
    window.__menuAnalytics?.detailClosed();
  });
});`;

function chromiumPath(): string | undefined {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  return existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined;
}

interface Guest {
  context: BrowserContext;
  /** Every event the server received, resent copies included. */
  received: AnalyticsEvent[];
  visit(): Promise<Page>;
}

async function newGuest(opts: { failFirst?: number; resendEachBatch?: boolean; storage?: Record<string, string>; clock?: Date } = {}): Promise<Guest> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-GB", deviceScaleFactor: 2 });
  if (opts.clock) await context.clock.install({ time: opts.clock });
  const received: AnalyticsEvent[] = [];
  let failures = opts.failFirst ?? 0;
  await context.route("**/a/events", async (route) => {
    if (failures > 0) {
      failures--;
      return route.abort("failed");
    }
    const batch = JSON.parse(route.request().postData() ?? "{}") as Batch;
    received.push(...batch.events);
    if (opts.resendEachBatch) received.push(...batch.events);
    return route.fulfill({ status: 204 });
  });
  if (opts.storage) {
    await context.addInitScript((kv) => {
      for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v);
    }, opts.storage);
  }
  await context.addInitScript(VISIBILITY_SHIM);
  await context.addInitScript(collectorJs);
  await context.addInitScript(DETAIL_FIXTURE);
  return {
    context,
    received,
    async visit() {
      const page = await context.newPage();
      await page.goto(menuUrl);
      await page.waitForFunction(() => !!window.__menuAnalytics);
      return page;
    },
  };
}

const flush = (page: Page) => page.evaluate(() => window.__menuAnalytics!.flush());
const setVisible = (page: Page, visible: boolean) =>
  page.evaluate((v) => {
    (window as unknown as { __vis: string }).__vis = v ? "visible" : "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);
const openDish = async (page: Page, placementId: string, holdMs: number) => {
  await page.locator(`.dish[data-placement-id="${placementId}"]`).click();
  await page.waitForTimeout(holdMs);
  await page.click("#close");
};
const engagedMs = (events: AnalyticsEvent[]) => Object.values(computeMetrics(events).engagedMsBySession).reduce((a, b) => a + b, 0);

beforeAll(async () => {
  guest = await startGuest();
  dbHandle = await createLocalDb();
  const api = createApi({ db: dbHandle.db, store: guest.store, guestBaseUrl: "http://menu.local" });
  const seed = await seedSeekhMashwy(api, xlsx);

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
  await seed.call("POST", `/branches/${seed.branchA.id}/publish`);

  menuUrl = `${guest.url}/m/${seed.branchA.qrToken}?lang=en`;
  const out = await build({
    entryPoints: [fileURLToPath(new URL("../packages/analytics/src/browser.ts", import.meta.url))],
    bundle: true,
    format: "iife",
    target: "es2022",
    write: false,
  });
  collectorJs = out.outputFiles[0]!.text;
  browser = await chromium.launch({ executablePath: chromiumPath() });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await guest?.mf.dispose();
  await dbHandle?.close().catch(() => {});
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
    const m = computeMetrics(g.received);
    expect(m.sessions).toBe(1);
    expect(m.dishViews).toBe(0);
    expect(m.categoryViews).toBe(0);
    expect(m.dishSeen).toBe(0);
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
    const m = computeMetrics(g.received);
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
    const m = computeMetrics(g.received);
    expect(m.quickCloses).toBe(1);
    expect(m.dishViews).toBe(0);
    await g.context.close();
  });

  it("a detail opened by script, not by the guest, is ignored", async () => {
    const g = await newGuest();
    const page = await g.visit();
    const accepted = await page.evaluate(() => window.__menuAnalytics!.detailOpened("p", "c:p"));
    expect(accepted).toBe(false);
    await flush(page);
    expect(computeMetrics(g.received).dishViews).toBe(0);
    await g.context.close();
  });

  it("five minutes with the phone locked add no engaged time", async () => {
    const g = await newGuest({ clock: new Date("2026-10-05T13:00:00") });
    const page = await g.visit();
    // Count only time from here on: page load time is not part of this script.
    await flush(page);
    const from = g.received.length;
    // One input with no after-effects (a wheel keeps firing scroll events while the fake clock jumps).
    await page.keyboard.press("Shift");
    await page.clock.runFor(5_000);
    await setVisible(page, false);
    await page.clock.runFor(5 * 60_000);
    await setVisible(page, true);
    await flush(page);
    const ms = engagedMs(g.received.slice(from));
    expect(ms).toBeGreaterThanOrEqual(5_000);
    expect(ms).toBeLessThanOrEqual(5_000 * 1.02);
    await g.context.close();
  });

  it("three idle minutes with the menu open add at most 30 engaged seconds", async () => {
    const g = await newGuest({ clock: new Date("2026-10-05T13:00:00") });
    const page = await g.visit();
    await flush(page);
    const from = g.received.length;
    // One input with no after-effects (a wheel keeps firing scroll events while the fake clock jumps).
    await page.keyboard.press("Shift");
    await page.clock.runFor(3 * 60_000);
    await flush(page);
    const ms = engagedMs(g.received.slice(from));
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
    const m = computeMetrics(g.received);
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
    await expect.poll(() => g.received.some((e) => e.name === "item_close"), { timeout: 10_000 }).toBe(true);
    const m = computeMetrics(g.received);
    expect(m.duplicatesDropped).toBe(m.events);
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
    const m = computeMetrics(g.received);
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
    const m = computeMetrics([...regular.received, ...privateTab.received]);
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
    const m = computeMetrics(g.received);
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
    expect(g.received).toHaveLength(0);
    expect(await page.locator(".dish").first().isVisible()).toBe(true);
    await g.context.close();
  });
});
