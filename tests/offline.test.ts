import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { formatMoney, localToInstant, type BranchMenu, type MenuSnapshot, type Schedule } from "@menu/core";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { menuExpiry, nextLocalMidnight } from "../apps/guest/src/freshness";
import { startGuest } from "../scripts/local-env";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";

/**
 * Reliability of the guest menu (PRD section 15): a saved copy is only shown offline on the same
 * branch-local day and before the next scheduled switch, it says so in the footer, and an open menu
 * picks up a new publication without losing the guest's place or their Order.
 */
const CAIRO = "Africa/Cairo";
const at = (local: string) => localToInstant(local, CAIRO);
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

/** Just enough of a snapshot for the schedule engine. */
const snapshot = (parts: { menus?: BranchMenu[]; offerSchedules?: Schedule[] } = {}) =>
  ({
    branch: { timezone: CAIRO },
    menus: parts.menus ?? [],
    categories: [],
    unavailable: [],
    products: { p1: { offers: (parts.offerSchedules ?? []).map((schedule) => ({ schedule })) } },
  }) as unknown as MenuSnapshot;
const menu = (id: string, schedule: Schedule | null, fallback = false): BranchMenu => ({ id, name: { en: id, ar: id }, priority: 0, fallback, schedule, categoryIds: [] });

describe("menu expiry", () => {
  it("is the branch's next midnight when nothing is scheduled", () => {
    expect(menuExpiry(snapshot(), at("2026-01-10T15:00")).toISOString()).toBe("2026-01-10T22:00:00.000Z");
    // 01:00 in Cairo is still the previous day in UTC; the day that ends is Cairo's.
    expect(menuExpiry(snapshot(), at("2026-01-11T01:00")).toISOString()).toBe("2026-01-11T22:00:00.000Z");
    // Summer time: Cairo is UTC+3.
    expect(nextLocalMidnight(at("2026-07-01T12:00"), CAIRO).toISOString()).toBe("2026-07-01T21:00:00.000Z");
  });

  it("is the next menu switch when that comes before midnight", () => {
    const snap = snapshot({ menus: [menu("breakfast", { weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "06:00", end: "11:00" }] }), menu("all-day", null, true)] });
    expect(menuExpiry(snap, at("2026-01-10T09:00")).toISOString()).toBe(at("2026-01-10T11:00").toISOString());
    // After breakfast the next switch is tomorrow at 06:00, so midnight comes first.
    expect(menuExpiry(snap, at("2026-01-10T12:00")).toISOString()).toBe(at("2026-01-11T00:00").toISOString());
  });

  it("is the next offer switch when that comes before midnight", () => {
    const snap = snapshot({ offerSchedules: [{ weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "17:00", end: "19:00" }] }] });
    expect(menuExpiry(snap, at("2026-01-10T15:00")).toISOString()).toBe(at("2026-01-10T17:00").toISOString());
    expect(menuExpiry(snap, at("2026-01-10T18:30")).toISOString()).toBe(at("2026-01-10T19:00").toISOString());
    expect(menuExpiry(snap, at("2026-01-10T20:00")).toISOString()).toBe(at("2026-01-11T00:00").toISOString());
  });

  it("is an offer ending at a fixed time later today", () => {
    const snap = snapshot({ offerSchedules: [{ until: "2026-01-10T23:30" }] });
    expect(menuExpiry(snap, at("2026-01-10T23:00")).toISOString()).toBe(at("2026-01-10T23:30").toISOString());
  });
});

let guest: Awaited<ReturnType<typeof startGuest>>;
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let browser: Browser;

function chromiumPath(): string | undefined {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  return existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined;
}

type BranchProduct = { id: string; price: number | null; optionGroups: { kind: string }[] };
/** Moves one single-price dish's branch price and publishes; returns the dish and its new price. */
async function republishWithNewPrice(dishId?: string) {
  const products = await seed.call<BranchProduct[]>("GET", `/branches/${seed.branchA.id}/products`);
  const dish = products.find((p) => (dishId ? p.id === dishId : p.price != null && p.price >= 10000 && !p.optionGroups.length))!;
  const price = dish.price! + 1700 + Math.floor(Math.random() * 100) * 100;
  await seed.call("PUT", `/branches/${seed.branchA.id}/products/${dish.id}`, { priceOverride: price });
  await seed.call("POST", `/branches/${seed.branchA.id}/publish`);
  return { id: dish.id, price };
}

beforeAll(async () => {
  guest = await startGuest();
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: guest.store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  browser = await chromium.launch({ executablePath: chromiumPath() });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await guest?.mf.dispose();
  await dbHandle?.close().catch(() => {});
});

describe("guest worker", () => {
  it("sends each page with when it stops being today's menu", async () => {
    const before = Date.now();
    const res = await guest.mf.dispatchFetch(`http://menu.local/m/${seed.branchA.qrToken}?lang=en`);
    expect(res.status).toBe(200);
    // Kept out of search engines (PRD 12), on menus and error pages alike.
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect((await guest.mf.dispatchFetch("http://menu.local/m/doesnotexist")).headers.get("x-robots-tag")).toBe("noindex");
    const expires = Date.parse(res.headers.get("x-menu-expires")!);
    expect(expires).toBeGreaterThan(before);
    expect(expires).toBeLessThanOrEqual(nextLocalMidnight(new Date(), CAIRO).getTime());
    const html = await res.text();
    const schedule = JSON.parse(html.match(/<script type="application\/json" id="menu-schedule">(.*?)<\/script>/)![1]!);
    expect(schedule.expires).toBe(res.headers.get("x-menu-expires"));
  });

  it("says which publication is live, uncached, from KV", async () => {
    const page = await guest.mf.dispatchFetch(`http://menu.local/m/${seed.branchA.qrToken}`);
    const res = await guest.mf.dispatchFetch(`http://menu.local/m/${seed.branchA.qrToken}/live`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ publicationId: page.headers.get("x-menu-publication") });
    expect((await guest.mf.dispatchFetch("http://menu.local/m/doesnotexist/live")).status).toBe(404);

    await republishWithNewPrice();
    const after = (await (await guest.mf.dispatchFetch(`http://menu.local/m/${seed.branchA.qrToken}/live`)).json()) as { publicationId: string };
    expect(after.publicationId).not.toBe(page.headers.get("x-menu-publication"));
    expect(after.publicationId).toBe((await guest.mf.dispatchFetch(`http://menu.local/m/${seed.branchA.qrToken}`)).headers.get("x-menu-publication"));
  });
});

describe("guest menu in Chromium", () => {
  let context: BrowserContext;
  let page: Page;
  const menuUrl = () => `${guest.url}/m/${seed.branchA.qrToken}?lang=en`;
  const badge = () => page.locator("#orderbtn .badge").textContent();

  beforeAll(async () => {
    context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-GB" });
    await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
    page = await context.newPage();
  });
  afterAll(async () => {
    await context?.close();
  });

  it("swaps in a new publication in place, keeping the guest's place and Order", async () => {
    await page.goto(menuUrl());
    await page.locator("#main .dish .qadd").first().click();
    expect(await badge()).toBe("1");
    await page.evaluate(() => {
      document.querySelectorAll("#main .cat")[3]!.scrollIntoView({ block: "start" });
      (window as unknown as { __samePage: boolean }).__samePage = true;
    });
    const scrolled = await page.evaluate(() => scrollY);
    const anchor = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#main .cat")].find((c) => c.getBoundingClientRect().bottom > 120)!.id);
    const oldPub = await page.evaluate(() => JSON.parse(document.getElementById("menu-meta")!.textContent!).publicationId);

    const dish = await republishWithNewPrice();
    // Coming back to the tab checks right away (otherwise every 30 seconds). A check already in
    // flight from before the republish ignores the event, so each poll comes back to the tab again.
    // Fetching and drawing the new menu can take over expect.poll's default 1 s on a busy runner
    // (one deploy run on 2026-10-31 still missed 10 s; the next run at the same hour passed).
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            document.dispatchEvent(new Event("visibilitychange"));
            return JSON.parse(document.getElementById("menu-meta")!.textContent!).publicationId;
          }),
        { timeout: 30_000, interval: 250 },
      )
      .not.toBe(oldPub);
    const shown = await page.locator(`#main .dish[data-product-id="${dish.id}"] .price`).first().textContent();
    expect(shown).toContain(formatMoney(dish.price, "EGP", "en"));
    expect(await page.evaluate(() => (window as unknown as { __samePage?: boolean }).__samePage)).toBe(true);
    expect(await badge()).toBe("1");
    expect(Math.abs((await page.evaluate(() => scrollY)) - scrolled)).toBeLessThan(200);
    expect(await page.evaluate((id) => Math.abs(document.getElementById(id)!.getBoundingClientRect().top) < 400, anchor)).toBe(true);
    // The guest is told the menu changed under them (audit: open menus looked stale after a publish).
    expect(await page.locator(".fresh[role=status]").textContent()).toBe("The menu was just updated");
  });

  it("updates each open phone with its own branch's publish, including a tab restored from the back-forward cache", async () => {
    const other = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-GB" });
    await other.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort());
    const phoneB = await other.newPage();
    try {
      await page.goto(menuUrl());
      await phoneB.goto(`${guest.url}/m/${seed.branchB.qrToken}?lang=en`);
      const pubOf = (p: Page) => p.evaluate(() => JSON.parse(document.getElementById("menu-meta")!.textContent!).publicationId as string);
      const [a0, b0] = [await pubOf(page), await pubOf(phoneB)];
      const liveOf = async (token: string) => ((await (await guest.mf.dispatchFetch(`http://menu.local/m/${token}/live`)).json()) as { publicationId: string }).publicationId;

      // Branch A publishes: its phone updates, branch B's phone keeps its menu.
      await republishWithNewPrice();
      const nudge = (p: Page) => p.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect.poll(async () => (await nudge(page), pubOf(page)), { timeout: 30_000, interval: 250 }).toBe(await liveOf(seed.branchA.qrToken));
      expect(await pubOf(page)).not.toBe(a0);
      await nudge(phoneB);
      await phoneB.waitForTimeout(500);
      expect(await pubOf(phoneB)).toBe(b0);

      // Branch B publishes while its tab was in the back-forward cache: showing it again checks at once.
      const products = await seed.call<BranchProduct[]>("GET", `/branches/${seed.branchB.id}/products`);
      const dish = products.find((p) => p.price != null && !p.optionGroups.length)!;
      await seed.call("PUT", `/branches/${seed.branchB.id}/products/${dish.id}`, { priceOverride: dish.price! + 900 });
      await seed.call("POST", `/branches/${seed.branchB.id}/publish`);
      const restored = (p: Page) => p.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
      await expect.poll(async () => (await restored(phoneB), pubOf(phoneB)), { timeout: 30_000, interval: 250 }).toBe(await liveOf(seed.branchB.qrToken));
      expect(await phoneB.locator(".fresh").count()).toBe(1);
    } finally {
      await other.close();
    }
  });

  it("shows the saved copy offline with when it was saved, in both languages", async () => {
    await page.goto(menuUrl());
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    // The first visit installs the service worker; the next load goes through it and is saved.
    await page.reload();
    await expect
      .poll(() => page.evaluate(async () => !!(await (await caches.open("menu-pages-v2")).match(location.origin + location.pathname))))
      .toBe(true);
    await page.waitForFunction(() => !!document.querySelector("#main .dish"));

    await context.setOffline(true);
    await page.reload();
    expect(await page.locator("html").getAttribute("data-saved-at")).toMatch(/^\d+$/);
    const note = page.locator("#foot .offline");
    expect(await note.textContent()).toMatch(/^Offline — last updated at \d\d:\d\d; confirm prices and availability with staff$/);
    expect(await page.locator("#main [data-product-id]").count()).toBeGreaterThan(10);
    expect(await badge()).toBe("1");

    await page.locator("#lang").click();
    await page.waitForFunction(() => document.documentElement.lang === "ar" && !document.body.classList.contains("rolling"));
    expect(await note.textContent()).toMatch(/^غير متصل — آخر تحديث الساعة .+؛ يرجى تأكيد الأسعار والتوافر مع فريق المطعم$/);

    // Back online, a live check confirms the copy and the note goes away.
    await context.setOffline(false);
    await page.evaluate(() => dispatchEvent(new Event("online")));
    await expect.poll(() => note.count()).toBe(0);
  });

  it("asks to reconnect instead of showing a saved copy past its expiry", async () => {
    await context.setOffline(true);
    // Age the saved copy past its X-Menu-Expires, as if it were yesterday's.
    await page.evaluate(async () => {
      const cache = await caches.open("menu-pages-v2");
      const key = location.origin + location.pathname;
      const hit = (await cache.match(key))!;
      const headers = new Headers(hit.headers);
      headers.set("x-menu-expires", new Date(Date.now() - 1000).toISOString());
      await cache.put(key, new Response(await hit.text(), { headers }));
    });
    await page.reload();
    const text = await page.locator("#reconnect").textContent();
    expect(text).toContain("Reconnect to see today's menu and prices.");
    expect(text).toContain("أعد الاتصال بالإنترنت لعرض منيو اليوم وأسعاره.");
    expect(await page.locator("[data-product-id]").count()).toBe(0);
    // The Order is still on the phone for when the menu is back.
    expect(await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith("menu-order:") && JSON.parse(localStorage.getItem(k)!).lines.length === 1))).toBe(true);

    // Coming back online reloads the menu by itself.
    await context.setOffline(false);
    await page.locator("#main [data-product-id]").first().waitFor();
    expect(await page.locator("#main [data-product-id]").count()).toBeGreaterThan(10);
    expect(await badge()).toBe("1");
  });

  it("drops the Order at the branch's midnight", async () => {
    await page.goto(menuUrl());
    await page.locator("#main [data-product-id]").first().waitFor();
    expect(await badge()).toBe("1");
    // As if it were saved yesterday: its midnight has passed.
    await page.evaluate(() => {
      const k = Object.keys(localStorage).find((x) => x.startsWith("menu-order:"))!;
      localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k)!), until: Date.now() - 1000 }));
    });
    await page.reload();
    await page.locator("#main [data-product-id]").first().waitFor();
    await expect.poll(() => page.locator("#orderbtn .badge").count()).toBe(0);
    expect(await page.evaluate(() => Object.keys(localStorage).some((x) => x.startsWith("menu-order:")))).toBe(false);
  });

  it("finds Arabic dishes whatever alef, taa marbuta or tashkeel the guest types", async () => {
    await page.goto(menuUrl());
    await page.locator("#main [data-product-id]").first().waitFor();
    const { id, typed } = await page.evaluate(async () => {
      const d = (await (await fetch(document.getElementById("main")!.dataset.menu!)).json()) as { products: Record<string, { name: { ar: string } }> };
      const [id, p] = Object.entries(d.products).find(([, p]) => /[اةي]/.test(p.name.ar))!;
      const word = p.name.ar.split(" ").find((w) => /[اةي]/.test(w))!;
      // أ for ا, ه for ة, ى for ي, and a fatha after the first letter.
      return { id, typed: word.replace("ا", "أ").replace("ة", "ه").replace("ي", "ى").replace(/^(.)/, "$1\u064E") };
    });
    await page.locator("#q").fill(typed);
    await expect.poll(() => page.locator(`#main .dish[data-product-id="${id}"]:not([hidden])`).count()).toBeGreaterThan(0);
    await page.locator("#q").fill("");
  });
});
