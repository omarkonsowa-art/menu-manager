import { serve } from "@hono/node-server";
import { createLocalDb } from "@menu/db/local";
import { uuidv7, type AnalyticsEvent } from "@menu/analytics";
import { ensureAnalyticsSchema, ingest, localDay, rollupDay } from "@menu/analytics-server";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { memoryStore } from "../tests/helpers";
import { seedAccounts, seedSeekhMashwy } from "./seed";

/**
 * Throwaway demo for the analytics screens: an in-memory API on :8788 with the test menu, a second
 * brand, and 30 days of made-up guest visits. Run `npx tsx scripts/demo-analytics.ts`, then
 * `npm run dashboard` and sign in as owner1@local.test or admin@local.test (password "local-test-password").
 * Nothing here is real guest data or real uptime.
 */
const { db } = await createLocalDb();
const mailer = new MemoryMailer();
const api = createApi({ db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://localhost:5173", opsToken: "demo" });
const accounts = await seedAccounts(api, db, mailer);
const seed = await seedSeekhMashwy(accounts.owner, "tests/seekh-mashwy-test-prices.xlsx");
const mabroom = await accounts.owner<{ id: string }>("POST", "/brands", { slug: "mabroom", nameEn: "Mabroom", nameAr: "مبروم" });
const mabroomBranch = await accounts.owner<{ id: string }>("POST", `/brands/${mabroom.id}/branches`, { slug: "zayed", nameEn: "Sheikh Zayed", nameAr: "الشيخ زايد" });
const products = (await accounts.owner<{ id: string }[]>("GET", `/branches/${seed.branchA.id}/products`)).map((p) => p.id);
const catalog = await accounts.owner<{ categories: { id: string }[] }>("GET", `/brands/${seed.brandId}/catalog`);
const categories = catalog.categories.map((c) => c.id);
await ensureAnalyticsSchema(db);

let seedN = 7;
const rnd = () => ((seedN = (seedN * 16807) % 2147483647) / 2147483647);
const pick = <T,>(xs: T[], skew = 2) => xs[Math.floor(Math.pow(rnd(), skew) * xs.length)]!;
const QUERIES = ["kofta", "rice", "salad", "sushi", "pizza", "grill", "kebab", "soup"];

const branchesToFill = [
  { branchId: seed.branchA.id, brandId: seed.brandId, perDay: 70 },
  { branchId: seed.branchB.id, brandId: seed.brandId, perDay: 40 },
  { branchId: mabroomBranch.id, brandId: mabroom.id, perDay: 25 },
];
const today = Date.parse(`${localDay(Date.now())}T10:00:00Z`);
let visitor = 0;
for (let d = 29; d >= 0; d--) {
  for (const b of branchesToFill) {
    const visits = Math.round(b.perDay * (0.7 + rnd() * 0.6) * ([4, 5].includes(new Date(today - d * 864e5).getUTCDay()) ? 1.4 : 1));
    const events: AnalyticsEvent[] = [];
    for (let v = 0; v < visits; v++) {
      let t = today - d * 864e5 + Math.floor(rnd() * 10 * 3600e3);
      const vid = `v${(visitor = (visitor + 1) % 900)}`;
      const base = { schema_version: 1 as const, rule_version: 1, page_instance_id: `p${d}-${v}`, session_id: `s${b.branchId}-${d}-${v}`, visitor_id: vid, storage_mode: "persistent" as const, publication_id: "pub", branch_id: b.branchId, brand_id: b.brandId, qr_id: null, locale: rnd() < 0.6 ? "ar" : "en" };
      const e = (x: Partial<AnalyticsEvent>) => events.push({ ...base, event_id: uuidv7(), name: "menu_open", occurred_at: (t += 1500 + Math.floor(rnd() * 4000)), ...x } as AnalyticsEvent);
      e({});
      for (let i = 0; i < 6 + rnd() * 10; i++) e({ name: "item_impression", product_id: pick(products, 1.5) });
      if (b.brandId === seed.brandId) for (let i = 0; i < rnd() * 3; i++) e({ name: "category_view", category_id: pick(categories) });
      if (rnd() < 0.55) {
        const p = pick(products, 2.5);
        const open = `o${d}-${v}`;
        e({ name: "item_open", product_id: p, placement_id: `c:${p}`, open_id: open });
        e({ name: "item_close", open_id: open, quick_close: rnd() < 0.1, duration_ms: 4000 });
        if (rnd() < 0.3) e({ name: "list_add", product_id: p, quantity_delta: 1 });
      }
      if (rnd() < 0.25) {
        const q = pick(QUERIES);
        const failed = q === "sushi" || q === "pizza";
        e({ name: "search_query", episode_id: `e${d}-${v}`, query_norm: q, result_count: failed ? 0 : 3, ...(failed ? { reason: "no_match" as const } : {}) });
      }
      e({ name: "active_time", active_ms: 5000 + Math.floor(rnd() * 15000) });
    }
    for (let i = 0; i < events.length; i += 100) {
      const chunk = events.slice(i, i + 100);
      const at = Math.max(...chunk.map((x) => x.occurred_at)) + 1000;
      await ingest(db, { batch: { sent_at: at, events: chunk }, received_at: at });
    }
  }
  await rollupDay(db, localDay(today - d * 864e5));
}
// Made-up uptime checks every 5 minutes for 30 days: one 40-minute outage at branch B.
for (const b of branchesToFill) {
  const results = [];
  for (let t = today - 30 * 864e5; t < Date.now(); t += 300_000) {
    const down = b.branchId === seed.branchB.id && t > today - 12 * 864e5 && t < today - 12 * 864e5 + 40 * 60_000;
    results.push({ checkedAt: new Date(t).toISOString(), branchId: b.branchId, url: "demo", ok: !down, status: down ? 503 : 200, latencyMs: 180 + Math.floor(rnd() * 250), servedPublicationId: "p", livePublicationId: "p", error: down ? "HTTP 503" : null });
  }
  for (let i = 0; i < results.length; i += 500) {
    await api.request("/api/ops/uptime", { method: "POST", headers: { authorization: "Bearer demo", "content-type": "application/json" }, body: JSON.stringify({ checker: "demo", results: results.slice(i, i + 500) }) });
  }
}
serve({ fetch: api.fetch, port: 8788 });
console.log("Demo API on :8788 with 30 days of made-up visits. Sign in as owner1@local.test or admin@local.test.");
