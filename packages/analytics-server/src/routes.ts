import { Hono, type Context } from "hono";
import type { Db } from "@menu/db";
import * as q from "./queries";
import { ingest, purgeOldIps, type IngestMessage } from "./ingest";
import { ensureAnalyticsSchema } from "./schema";
import { daysMissingOrderList, rollupDay } from "./rollup";
import { applyRetention, retentionCutoff } from "./retention";
import { purgeDeletedOrganizations } from "./org-purge";
import { localDay } from "./time";

/** Today's figures older than this are rebuilt when someone opens the dashboard. */
export const REFRESH_AFTER_MS = 2 * 60_000;

/**
 * Decides whether the caller may read a scope's analytics (`analytics.view` on that branch or
 * brand; super admin for `all`). Return false to answer 404.
 */
export type Authorize = (c: Context, scope: q.Scope) => boolean | Promise<boolean>;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Longest range one request may ask for. */
const MAX_RANGE_DAYS = 400;

const validRange = (from: string, to: string) =>
  DAY.test(from) && DAY.test(to) && from <= to && Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) <= MAX_RANGE_DAYS * 86_400_000;

function rangeOf(c: Context): q.Range | null {
  const today = localDay(Date.now());
  const to = c.req.query("to") ?? today;
  const from = c.req.query("from") ?? new Date(Date.parse(`${to}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10);
  return validRange(from, to) ? { from, to } : null;
}

/** Optional period to compare with (`cmpFrom`/`cmpTo`, both or neither); undefined means the days just before. */
function compareOf(c: Context): q.Range | undefined | null {
  const from = c.req.query("cmpFrom");
  const to = c.req.query("cmpTo");
  if (from == null && to == null) return undefined;
  return from != null && to != null && validRange(from, to) ? { from, to } : null;
}

/**
 * Read API for the analytics dashboards. Mount under the management API (e.g. at /api/analytics)
 * with an `authorize` that checks the person's grants.
 *
 *   GET /branches/:branchId/{summary,insights,distribution,daily,dishes,categories,searches,promotions,orderlist}?from=&to=
 *   GET /brands/:brandId/{summary,insights,distribution,daily,branches,dishes,categories,searches,promotions,orderlist}?from=&to=
 *   GET /platform/{summary,insights,distribution,daily,brands,branches,dishes,searches,orderlist}?from=&to=   (super admin, all restaurants)
 *
 * Dates are local days (YYYY-MM-DD, Africa/Cairo), default the last 7 days. summary and insights
 * compare with the same number of days just before, or with `cmpFrom`/`cmpTo` when given.
 */
export function analyticsReadRoutes(db: Db, authorize: Authorize) {
  const app = new Hono();
  const views = {
    summary: (d: Db, s: q.Scope, r: q.Range, o: q.CompareOptions) => q.summary(d, s, r, o),
    insights: (d: Db, s: q.Scope, r: q.Range, o: q.CompareOptions) => q.insights(d, s, r, o),
    distribution: q.distribution,
    branches: q.branches,
    dishes: (d: Db, s: q.Scope, r: q.Range) => q.dishes(d, s, r),
    categories: q.categories,
    searches: (d: Db, s: q.Scope, r: q.Range) => q.searches(d, s, r),
    promotions: q.promotions,
    orderlist: q.orderList,
    daily: q.daily,
    brands: q.brands,
  } as const;
  const handle = (scopeOf: (c: Context) => q.Scope, allowed: (keyof typeof views)[]) => async (c: Context) => {
    const view = c.req.param("view") as keyof typeof views;
    if (!allowed.includes(view)) return c.json({ error: "not found" }, 404);
    const range = rangeOf(c);
    const compare = compareOf(c);
    if (!range || compare === null) return c.json({ error: "from and to (and cmpFrom and cmpTo) must be YYYY-MM-DD, from <= to, at most 400 days apart" }, 400);
    const scope = scopeOf(c);
    if (!(await authorize(c, scope))) return c.json({ error: "not found" }, 404);
    return c.json(await views[view](db, scope, range, { compare }));
  };
  app.get("/branches/:branchId/:view", handle((c) => ({ branchId: c.req.param("branchId")! }), ["summary", "insights", "distribution", "daily", "dishes", "categories", "searches", "promotions", "orderlist"]));
  app.get("/brands/:brandId/:view", handle((c) => ({ brandId: c.req.param("brandId")! }), ["summary", "insights", "distribution", "daily", "branches", "dishes", "categories", "searches", "promotions", "orderlist"]));
  app.get("/platform/:view", handle(() => ({ all: true }), ["summary", "insights", "distribution", "daily", "brands", "branches", "dishes", "searches", "orderlist"]));
  return app;
}

/**
 * Internal endpoints, called only by the guest worker's queue consumer and the scheduler,
 * authenticated with a shared token:
 *   POST /ingest   body: IngestMessage[]
 *   POST /rollup   body: { day?: "YYYY-MM-DD" }  (default today and yesterday), then the retention clean-up
 */
export function analyticsInternalRoutes(db: Db, token: string) {
  const app = new Hono();
  app.use(async (c, next) => {
    if (!token || c.req.header("authorization") !== `Bearer ${token}`) return c.json({ error: "unauthorized" }, 401);
    await next();
  });
  app.post("/ingest", async (c) => {
    const messages = await c.req.json<IngestMessage[]>();
    let stored = 0;
    let quarantined = 0;
    for (const m of Array.isArray(messages) ? messages : []) {
      const r = await ingest(db, m);
      stored += r.stored;
      quarantined += r.quarantined;
    }
    return c.json({ stored, quarantined });
  });
  app.post("/rollup", async (c) => {
    const body = await c.req.json<{ day?: string }>().catch(() => ({}) as { day?: string });
    const day = body.day && DAY.test(body.day) ? body.day : undefined;
    // Raw events before the cutoff may be gone, and rebuilding from them would shrink the rollup.
    if (day && day < retentionCutoff()) return c.json({ error: "that day is past raw-event retention; its rollup is final" }, 400);
    return c.json(await runRollup(db, { day }));
  });
  return app;
}

/**
 * The scheduled job (hourly): rebuild today's and yesterday's rollups (or one given day),
 * then drop IP addresses past 30 days and raw events past 24 months.
 */
export async function runRollup(db: Db, { day, now = Date.now() }: { day?: string; now?: number } = {}) {
  // New rollup tables appear here too, not only when someone opens the dashboard.
  await ensureAnalyticsSchema(db);
  // Deleted organizations first, so the rollup doesn't count their events again.
  const deletedOrganizations = await purgeDeletedOrganizations(db);
  // Yesterday by the calendar, not 24 hours ago: on the night clocks go back, 24 hours ago is still today.
  const today = localDay(now);
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const days = day ? [day] : [yesterday, today];
  for (const d of days) await rollupDay(db, d);
  // Fill in the Order list figures for days rolled up before they existed, a few per run.
  const backfilled = day ? [] : (await daysMissingOrderList(db, retentionCutoff(now))).filter((d) => !days.includes(d));
  for (const d of backfilled) await rollupDay(db, d);
  await purgeOldIps(db, now);
  const retention = await applyRetention(db, now);
  return { days, backfilled, retention, deletedOrganizations };
}

/**
 * Called when someone opens the analytics dashboard: rebuild today's rollup if it is older than
 * REFRESH_AFTER_MS, so a dish opened a few minutes ago shows without waiting for the hourly job.
 * Nothing runs while nobody looks, so the database can still sleep.
 */
export async function refreshToday(db: Db, now = Date.now()): Promise<{ refreshed: boolean; updatedAt: string | null }> {
  const last = await q.lastRollup(db);
  if (last && now - Date.parse(last) < REFRESH_AFTER_MS) return { refreshed: false, updatedAt: last };
  await purgeDeletedOrganizations(db);
  await rollupDay(db, localDay(now));
  return { refreshed: true, updatedAt: await q.lastRollup(db) };
}
