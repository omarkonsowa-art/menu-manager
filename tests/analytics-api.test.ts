import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { uuidv7, type AnalyticsEvent } from "@menu/analytics";
import { sql } from "drizzle-orm";
import { dayRange, ensureAnalyticsSchema, ingest, localDay, rollupDay, runRollup } from "@menu/analytics-server";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Analytics in the management API: who may read which figures, and the names the screens need.
 * Restaurant people need `analytics.view` on the branch or brand; the super admin reads every
 * restaurant; platform admins and other organizations see nothing.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
const tokens: Record<string, string> = {};
const today = localDay(Date.now());

const post = async (token: string | null, path: string) => {
  const res = await api.request(`/api/analytics${path}`, { method: "POST", headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const get = async (token: string | null, path: string) => {
  const res = await api.request(`/api/analytics${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

/** One guest session at a branch that opens one dish. */
function visit(branchId: string, brandId: string, productId: string, n: number): AnalyticsEvent[] {
  const base = {
    schema_version: 1 as const,
    rule_version: 1,
    page_instance_id: `pg${n}`,
    session_id: `s-${branchId}-${n}`,
    visitor_id: `v${n}`,
    storage_mode: "persistent" as const,
    publication_id: "pub",
    branch_id: branchId,
    brand_id: brandId,
    qr_id: null,
    locale: "en",
  };
  const t = Date.now() - 60_000;
  return [
    { ...base, event_id: uuidv7(), name: "menu_open", occurred_at: t },
    { ...base, event_id: uuidv7(), name: "item_impression", product_id: productId, occurred_at: t + 2000 },
    { ...base, event_id: uuidv7(), name: "item_open", product_id: productId, placement_id: `c:${productId}`, open_id: `o${n}`, occurred_at: t + 4000 },
  ];
}

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  tokens.owner = accounts.owners[0]!.token;
  tokens.superAdmin = accounts.adminToken;

  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  const roleId = (key: string) => roles.find((r) => r.starterKey === key)!.id;
  const invite = async (email: string, role: string, scopeType: string, scopeId: string) => {
    await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roleId(role), scopeType, scopeId }] });
    return acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD);
  };
  tokens.branchManager = await invite("bm@local.test", "branch_manager", "branch", seed.branchA.id);
  tokens.staff = await invite("staff@local.test", "staff", "branch", seed.branchA.id);
  await accounts.admin("POST", "/platform/admins", { email: "padmin@local.test", name: "Platform Admin", platformRole: "platform_admin" });
  tokens.platformAdmin = await acceptInvite(api, tokenFromEmail(mailer, "padmin@local.test", "invite"), LOCAL_PASSWORD);

  // Two visits at branch A, one at branch B, rolled up the way the scheduler does it.
  const products = await accounts.owner<{ id: string }[]>("GET", `/branches/${seed.branchA.id}/products`);
  await ensureAnalyticsSchema(dbHandle.db);
  const events = [
    ...visit(seed.branchA.id, seed.brandId, products[0]!.id, 1),
    ...visit(seed.branchA.id, seed.brandId, products[0]!.id, 2),
    ...visit(seed.branchB.id, seed.brandId, products[1]!.id, 3),
  ];
  // The visit at branch B also puts two of its dish on the Order list, then opens the list.
  const b = events.at(-1)!;
  events.push(
    { ...b, event_id: uuidv7(), name: "list_add", quantity_delta: 2, occurred_at: b.occurred_at + 1000 },
    { ...b, event_id: uuidv7(), name: "list_open", product_id: undefined, open_id: undefined, placement_id: undefined, occurred_at: b.occurred_at + 2000 },
  );
  await ingest(dbHandle.db, { batch: { sent_at: Date.now(), events }, received_at: Date.now() });
  await rollupDay(dbHandle.db, today);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("analytics read access", () => {
  it("an Owner sees branch and brand figures, with branches side by side and a daily trend", async () => {
    const a = await get(tokens.owner!, `/branches/${seed.branchA.id}/summary?from=${today}&to=${today}`);
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ sessions: 2, dishViews: 2 });
    const branches = await get(tokens.owner!, `/brands/${seed.brandId}/branches?from=${today}&to=${today}`);
    expect(branches.body.map((b: { branchId: string; sessions: number }) => [b.branchId, b.sessions])).toEqual([
      [seed.branchA.id, 2],
      [seed.branchB.id, 1],
    ]);
    const daily = await get(tokens.owner!, `/brands/${seed.brandId}/daily`);
    expect(daily.body).toHaveLength(7);
    expect(daily.body.at(-1)).toMatchObject({ day: today, sessions: 3 });
  });

  it("Order list use reads in visits, for each scope a person may see", async () => {
    const o = await get(tokens.owner!, `/brands/${seed.brandId}/orderlist?from=${today}&to=${today}`);
    expect(o.status).toBe(200);
    expect(o.body).toMatchObject({ sessions: 3, addSessions: 1, openSessions: 1, addThenOpenSessions: 1, dishesAdded: 2, dishesPerAddingVisit: 2, addRate: null });
    expect((await get(tokens.branchManager!, `/branches/${seed.branchB.id}/orderlist`)).status).toBe(404);
    expect((await get(tokens.superAdmin!, `/platform/orderlist?from=${today}&to=${today}`)).body).toMatchObject({ addSessions: 1 });

    // Days rolled up before these figures existed are filled in by the hourly job.
    await dbHandle.db.execute(sql`DELETE FROM analytics_daily_order_list`);
    // Midday two calendar days on, so the job's own today and yesterday never include `today`
    // (48 hours on is only one day on when Cairo's clocks go back, as on 2026-10-29).
    const later = new Date(Date.parse(`${today}T00:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10);
    const run = await runRollup(dbHandle.db, { now: dayRange(later).start + 12 * 3_600_000 });
    expect(run.backfilled).toContain(today);
    expect((await get(tokens.owner!, `/brands/${seed.brandId}/orderlist?from=${today}&to=${today}`)).body).toMatchObject({ addSessions: 1, dishesAdded: 2 });
  });

  it("a branch manager sees only their branch", async () => {
    expect((await get(tokens.branchManager!, `/branches/${seed.branchA.id}/summary`)).status).toBe(200);
    expect((await get(tokens.branchManager!, `/branches/${seed.branchB.id}/summary`)).status).toBe(404);
    expect((await get(tokens.branchManager!, `/brands/${seed.brandId}/summary`)).status).toBe(404);
    const places = await get(tokens.branchManager!, "/places");
    expect(places.body.brands).toEqual([expect.objectContaining({ id: seed.brandId, wholeBrand: false, branches: [expect.objectContaining({ id: seed.branchA.id })] })]);
    expect(places.body.canExport).toBe(false);
  });

  it("comparisons, distributions and insights follow the same access rules", async () => {
    const s = await get(tokens.branchManager!, `/branches/${seed.branchA.id}/summary?from=${today}&to=${today}`);
    expect(s.body.comparison.sessions).toMatchObject({ current: 2, previous: 0, changePct: null });
    expect(s.body.updatedAt).toEqual(expect.any(String));
    const d = await get(tokens.branchManager!, `/branches/${seed.branchA.id}/distribution?from=${today}&to=${today}`);
    expect(d.body).toMatchObject({ timezone: "Africa/Cairo", languages: [{ value: "en", sessions: 2 }] });
    expect((await get(tokens.branchManager!, `/branches/${seed.branchA.id}/insights`)).status).toBe(200);
    for (const view of ["insights", "distribution"]) {
      expect((await get(tokens.branchManager!, `/branches/${seed.branchB.id}/${view}`)).status).toBe(404);
      expect((await get(tokens.branchManager!, `/brands/${seed.brandId}/${view}`)).status).toBe(404);
      expect((await get(tokens.staff!, `/branches/${seed.branchA.id}/${view}`)).status).toBe(404);
      expect((await get(tokens.owner!, `/platform/${view}`)).status).toBe(404);
      expect((await get(tokens.superAdmin!, `/platform/${view}`)).status).toBe(200);
    }
  });

  it("staff without analytics.view see nothing", async () => {
    expect((await get(tokens.staff!, `/branches/${seed.branchA.id}/summary`)).status).toBe(404);
    expect((await get(tokens.staff!, "/places")).body.brands).toEqual([]);
  });

  it("only the super admin sees every restaurant", async () => {
    const all = await get(tokens.superAdmin!, `/platform/summary?from=${today}&to=${today}`);
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ sessions: 3, dishViews: 3 });
    const ranking = await get(tokens.superAdmin!, `/platform/brands?from=${today}&to=${today}`);
    expect(ranking.body).toEqual([expect.objectContaining({ brandId: seed.brandId, branches: 2, sessions: 3 })]);
    expect((await get(tokens.superAdmin!, `/branches/${seed.branchB.id}/dishes`)).status).toBe(200);
    const places = await get(tokens.superAdmin!, "/places");
    expect(places.body).toMatchObject({ superAdmin: true, canExport: true });
    expect(places.body.brands[0]).toMatchObject({ organizationName: "TFG & Mabroom", wholeBrand: true });

    expect((await get(tokens.owner!, "/platform/summary")).status).toBe(404);
    expect((await get(tokens.platformAdmin!, "/platform/summary")).status).toBe(403);
    expect((await get(null, "/platform/summary")).status).toBe(401);
  });

  it("names for the figures come from the catalog", async () => {
    const labels = await get(tokens.branchManager!, `/labels?brandId=${seed.brandId}`);
    expect(labels.status).toBe(200);
    expect(labels.body.products.length).toBeGreaterThan(100);
    expect(labels.body.categories.length).toBe(32);
    expect((await get(tokens.staff!, `/labels?brandId=${seed.brandId}`)).status).toBe(404);
    // Promotions are named too, so their rows read "Lunch deal", not an id.
    const dish = labels.body.products[0] as { id: string };
    const promo = await seed.call<{ id: string }>("POST", `/brands/${seed.brandId}/promotions`, { nameEn: "Lunch deal", nameAr: "عرض الغداء", kind: "percent_off", value: 10, branchIds: [seed.branchA.id], productIds: [dish.id] });
    const after = await get(tokens.branchManager!, `/labels?brandId=${seed.brandId}`);
    expect(after.body.promotions).toEqual([{ id: promo.id, nameEn: "Lunch deal", nameAr: "عرض الغداء" }]);
  });

  it("opening the dashboard brings today's figures up to the last couple of minutes", async () => {
    const products = await accounts.owner<{ id: string }[]>("GET", `/branches/${seed.branchA.id}/products`);
    await ingest(dbHandle.db, { batch: { sent_at: Date.now(), events: visit(seed.branchA.id, seed.brandId, products[0]!.id, 4) }, received_at: Date.now() });
    const views = async () => (await get(tokens.branchManager!, `/branches/${seed.branchA.id}/summary?from=${today}&to=${today}`)).body.dishViews;

    // Rebuilt moments ago: nothing to do yet.
    expect((await post(tokens.branchManager!, "/refresh")).body).toMatchObject({ refreshed: false });
    expect(await views()).toBe(2);

    // Older than two minutes: rebuilt, even when two people open the page at once.
    await dbHandle.db.execute(sql`UPDATE analytics_rollup_run SET finished_at = now() - interval '5 minutes'`);
    const both = await Promise.all([post(tokens.branchManager!, "/refresh"), post(tokens.owner!, "/refresh")]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both.some((r) => r.body.refreshed)).toBe(true);
    expect(await views()).toBe(3);
    expect(Date.now() - Date.parse(both[0]!.body.updatedAt)).toBeLessThan(60_000);

    expect((await post(null, "/refresh")).status).toBe(401);
    expect((await post(tokens.platformAdmin!, "/refresh")).status).toBe(403);
  });
});
