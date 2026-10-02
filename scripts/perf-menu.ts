import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";

/**
 * Menu load time on a throttled phone (PRD section 15): first meaningful names and prices within 2 s
 * typical and 3 s at p95, on a mid-range Android over 4 Mbps down, 1 Mbps up, 150 ms round trips,
 * with a cold cache. Each run is a fresh browser context with the cache off, a 4x slower CPU and that
 * network, and measures from navigation start until the first dish card with its name and price is
 * on screen and painted.
 *
 *   npx tsx scripts/perf-menu.ts <menu url> [runs]
 */
export const PHONE_PROFILE = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2.75,
  userAgent: "Mozilla/5.0 (Linux; Android 13; SM-A346E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36",
  cpuSlowdown: 4,
  network: { latency: 150, downloadThroughput: (4 * 1024 * 1024) / 8, uploadThroughput: (1 * 1024 * 1024) / 8 },
};
export const TARGETS = { typicalMs: 2000, p95Ms: 3000 };

/** Recorded in the page: when the first dish card's name and price were painted. */
const FIRST_DISH = `(() => {
  const done = () => {
    const card = document.querySelector("[data-product-id]");
    if (!card) return false;
    const r = card.getBoundingClientRect();
    if (!r.height || r.top >= innerHeight || !card.textContent.trim()) return false;
    requestAnimationFrame(() => requestAnimationFrame(() => (window.__firstDishMs ??= performance.now())));
    return true;
  };
  const watch = () => { if (!done()) requestAnimationFrame(watch); };
  watch();
})();`;

export function chromiumPath(): string | undefined {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  return existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined;
}

export interface LoadRun {
  firstDishMs: number;
  htmlBytes: number;
  requests: number;
}

export async function measureMenuLoad(url: string, runs = 10, browser?: Browser): Promise<{ runs: LoadRun[]; medianMs: number; p95Ms: number }> {
  const b = browser ?? (await chromium.launch({ executablePath: chromiumPath() }));
  const out: LoadRun[] = [];
  try {
    for (let i = 0; i < runs; i++) {
      const ctx = await b.newContext({ viewport: PHONE_PROFILE.viewport, deviceScaleFactor: PHONE_PROFILE.deviceScaleFactor, userAgent: PHONE_PROFILE.userAgent, isMobile: true, hasTouch: true, locale: "ar-EG" });
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      await cdp.send("Network.emulateNetworkConditions", { offline: false, ...PHONE_PROFILE.network });
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: PHONE_PROFILE.cpuSlowdown });
      await page.addInitScript(FIRST_DISH);
      let htmlBytes = 0;
      let requests = 0;
      page.on("response", async (r) => {
        requests++;
        if (r.url() === url) htmlBytes = (await r.body().catch(() => Buffer.alloc(0))).length;
      });
      await page.goto(url, { waitUntil: "commit" });
      const ms = await page.waitForFunction(() => (window as unknown as { __firstDishMs?: number }).__firstDishMs, null, { timeout: 30_000 });
      out.push({ firstDishMs: Math.round(Number(await ms.jsonValue())), htmlBytes, requests });
      await ctx.close();
    }
  } finally {
    if (!browser) await b.close();
  }
  const sorted = out.map((r) => r.firstDishMs).sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]!;
  return { runs: out, medianMs: at(0.5), p95Ms: at(0.95) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [url, runs] = process.argv.slice(2);
  if (!url) {
    console.error("Usage: npx tsx scripts/perf-menu.ts <menu url> [runs]");
    process.exit(2);
  }
  const r = await measureMenuLoad(url, Number(runs ?? 20));
  console.log(`First dish names and prices on a throttled phone, ${r.runs.length} cold loads:`);
  console.log(`  median ${r.medianMs} ms (target ${TARGETS.typicalMs}), p95 ${r.p95Ms} ms (target ${TARGETS.p95Ms}); page ${r.runs[0]?.htmlBytes} bytes, ${r.runs[0]?.requests} requests`);
  process.exit(r.medianMs <= TARGETS.typicalMs && r.p95Ms <= TARGETS.p95Ms ? 0 : 1);
}
