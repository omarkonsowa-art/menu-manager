import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { dayRange, ensureAnalyticsSchema, localDay } from "@menu/analytics-server";
import { ANNUAL_VISITS, availability, databaseCost, databaseUsage, DEFAULT_PRICES, estimateCosts, loadPlan, MAX_PUBLISH_LAG_MS, normalizePrices, plannedAwakeHours, upgradeStoredPrices, STRESS, type AiJob, type BranchUsage, type PriceList, type UptimeCheck, type UptimeTarget } from "@menu/ops";
import { neonPeriod, servedMenus } from "../ops-usage";
import { UPTIME_EVERY_MINUTES } from "../uptime";
import { audit } from "../audit";
import { actorOf, platform, type ApiDeps, type AppEnv, type Ctx } from "../env";

const { brands, branches, qrCodes, publications } = schema;

/** Operations tables, created on first use like the analytics ones (kept out of the catalog migrations). */
const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS ops_uptime_check (
    id bigserial PRIMARY KEY,
    checked_at timestamptz NOT NULL,
    branch_id text NOT NULL,
    url text NOT NULL,
    ok boolean NOT NULL,
    status integer NOT NULL,
    latency_ms integer NOT NULL,
    served_publication_id text,
    live_publication_id text,
    error text,
    checker text NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX IF NOT EXISTS ops_uptime_check_time ON ops_uptime_check (checked_at, branch_id)`,
  `CREATE TABLE IF NOT EXISTS ops_settings (
    key text PRIMARY KEY,
    value jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by text
  )`,
];

const rows = <T>(r: unknown) => (Array.isArray(r) ? r : (r as { rows: T[] }).rows) as T[];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;

function rangeOf(c: Ctx) {
  const to = c.req.query("to") ?? localDay(Date.now());
  const from = c.req.query("from") ?? new Date(Date.parse(`${to}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
  if (!DAY.test(from) || !DAY.test(to) || from > to) throw new HTTPException(400, { message: "from and to must be YYYY-MM-DD, from <= to" });
  return { from, to, start: dayRange(from).start, end: dayRange(to).end, days: Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1 };
}

/** The operations tables (and the analytics ones the cost report reads). Safe to repeat. */
export async function ensureOpsTables(db: Db): Promise<void> {
  await ensureAnalyticsSchema(db);
  for (const s of STATEMENTS) await db.execute(sql.raw(s));
}

/** What the checker should load: one active QR link of every live branch. */
export async function uptimeTargets(db: Db, guestBaseUrl: string): Promise<UptimeTarget[]> {
  const list = await db
    .select({ branchId: branches.id, token: qrCodes.token, livePublicationId: branches.livePublicationId })
    .from(qrCodes)
    .innerJoin(branches, eq(branches.id, qrCodes.branchId))
    .where(eq(qrCodes.active, true));
  const seen = new Set<string>();
  const targets = list.filter((t) => t.livePublicationId && !seen.has(t.branchId) && seen.add(t.branchId));
  return targets.map((t) => ({ branchId: t.branchId, url: `${guestBaseUrl}/m/${t.token}`, livePublicationId: t.livePublicationId }));
}

/** Store a checker's results (anything malformed is skipped). Returns how many were stored. */
export async function storeUptimeResults(db: Db, checker: string | null, results: unknown[]): Promise<number> {
  let stored = 0;
  for (const raw of results.slice(0, 500) as Record<string, unknown>[]) {
    const at = Date.parse(String(raw?.checkedAt));
    if (!Number.isFinite(at) || typeof raw.branchId !== "string" || typeof raw.url !== "string") continue;
    const str = (v: unknown, n = 120) => (typeof v === "string" ? v.slice(0, n) : null);
    await db.execute(sql`INSERT INTO ops_uptime_check (checked_at, branch_id, url, ok, status, latency_ms, served_publication_id, live_publication_id, error, checker)
      VALUES (${new Date(at).toISOString()}, ${raw.branchId.slice(0, 80)}, ${raw.url.slice(0, 300)}, ${raw.ok === true}, ${Number(raw.status) || 0},
        ${Math.max(0, Math.round(Number(raw.latencyMs) || 0))}, ${str(raw.servedPublicationId)}, ${str(raw.livePublicationId)}, ${str(raw.error, 300)}, ${str(checker, 80) ?? ""})`);
    stored++;
  }
  return stored;
}

async function hasColumn(db: Db, table: string, column: string) {
  return rows<{ n: number }>(await db.execute(sql`SELECT count(*)::int n FROM information_schema.columns WHERE table_name = ${table} AND column_name = ${column}`))[0]!.n > 0;
}

export async function loadPrices(db: Db): Promise<PriceList> {
  const [r] = rows<{ value: unknown }>(await db.execute(sql`SELECT value FROM ops_settings WHERE key = 'prices'`));
  return r ? normalizePrices(upgradeStoredPrices(typeof r.value === "string" ? JSON.parse(r.value) : r.value)) : DEFAULT_PRICES;
}

/**
 * Running cost and reliability for the super admin (PRD sections 15, 17 and 20), plus the endpoint the
 * synthetic uptime checker reports to. Costs are estimates from usage the platform records, made exact where
 * the optional read-only Cloudflare and Neon settings are present (ops-usage.ts): menus served per branch
 * and the database's own compute and storage. Uptime results come from the API's own timer.
 *
 *   GET  /platform/ops/costs?from=&to=        estimated cost per branch, per 1,000 visits and per AI job
 *   GET  /platform/ops/prices, PUT (super admin)   the price list behind the estimate
 *   GET  /platform/ops/capacity                 the 1.5 million visits a year plan and its monthly cost
 *   GET  /platform/ops/reliability?month=YYYY-MM   availability and publish health per branch
 *   GET  /ops/uptime/targets, POST /ops/uptime  for the checker, with the OPS_TOKEN bearer token
 */
export function registerOpsRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;
  let ready: Promise<void> | null = null;
  const ensure = () =>
    (ready ??= ensureOpsTables(db).catch((e) => {
      ready = null;
      throw e;
    }));
  app.use("/platform/ops/*", async (c, next) => {
    platform(c, true);
    await ensure();
    await next();
  });
  app.use("/ops/*", async (c, next) => {
    // The checker's token. Without OPS_TOKEN configured the endpoints don't exist.
    const token = c.req.header("authorization")?.match(/^Bearer (.+)$/i)?.[1];
    if (!deps.opsToken) throw new HTTPException(404, { message: "Not found" });
    if (token !== deps.opsToken) throw new HTTPException(401, { message: "Bad token" });
    await ensure();
    await next();
  });

  const branchList = () =>
    db.select({ id: branches.id, brandId: branches.brandId, nameEn: branches.nameEn, brandNameEn: brands.nameEn, livePublicationId: branches.livePublicationId }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).orderBy(asc(brands.createdAt), asc(branches.createdAt));

  /**
   * Usage per branch: visits from guest analytics, or, with analytics off, menus served as Cloudflare
   * counted them (a reload counts again, so this runs a little high); events and publishes as recorded.
   */
  async function usageFor(start: number, end: number, from: string, to: string) {
    const list = await branchList();
    const visits = rows<{ branch_id: string; n: number }>(
      await db.execute(sql`SELECT branch_id, sum(sessions)::int n FROM analytics_daily_branch WHERE day BETWEEN ${from} AND ${to} GROUP BY branch_id`),
    );
    const events = rows<{ branch_id: string; n: number }>(
      await db.execute(sql`SELECT branch_id, count(*)::int n FROM analytics_event WHERE occurred_at >= ${new Date(start).toISOString()} AND occurred_at < ${new Date(end).toISOString()} GROUP BY branch_id`),
    );
    const pubs = await db
      .select({ branchId: publications.branchId, n: sql<number>`count(*)::int` })
      .from(publications)
      .where(and(gte(publications.createdAt, new Date(start)), lt(publications.createdAt, new Date(end))))
      .groupBy(publications.branchId);
    const get = (r: { branch_id: string; n: number }[], id: string) => Number(r.find((x) => x.branch_id === id)?.n ?? 0);
    const served = visits.length ? null : await servedMenus(deps.usage ?? {}, start, end);
    const visitsSource: "analytics" | "served" | "none" = visits.length ? "analytics" : served && !served.error ? "served" : "none";
    return {
      visitsMeasured: visitsSource !== "none",
      visitsSource,
      servedError: served?.error ?? null,
      usage: list.map((b): BranchUsage => ({
        branchId: b.id,
        brandId: b.brandId,
        visits: visitsSource === "served" ? (served!.counts.get(b.id) ?? 0) : get(visits, b.id),
        events: get(events, b.id),
        publishes: Number(pubs.find((p) => p.branchId === b.id)?.n ?? 0),
      })),
    };
  }

  /**
   * Moments something made the database work in the period, to the minute: analytics batches arriving,
   * saves (the audit log), sign-ins, imports, publishes and uptime checks. Pages that only read leave no
   * trace; the price list's unseen allowance covers them and the nightly backup.
   */
  async function activityMinutes(start: number, end: number): Promise<number[]> {
    const s = new Date(start).toISOString();
    const e = new Date(end).toISOString();
    const r = rows<{ m: number | string }>(
      await db.execute(sql`SELECT DISTINCT (floor(extract(epoch from t) / 60))::bigint m FROM (
        SELECT received_at t FROM analytics_event WHERE received_at >= ${s} AND received_at < ${e}
        UNION ALL SELECT created_at FROM core.audit_log WHERE created_at >= ${s} AND created_at < ${e}
        UNION ALL SELECT created_at FROM core.sessions WHERE created_at >= ${s} AND created_at < ${e}
        UNION ALL SELECT created_at FROM import_jobs WHERE created_at >= ${s} AND created_at < ${e}
        UNION ALL SELECT created_at FROM publications WHERE created_at >= ${s} AND created_at < ${e}
        UNION ALL SELECT checked_at FROM ops_uptime_check WHERE checked_at >= ${s} AND checked_at < ${e}
      ) a`),
    );
    return r.map((x) => Number(x.m) * 60_000);
  }

  async function databaseBytes(): Promise<number> {
    try {
      return Number(rows<{ n: number | string }>(await db.execute(sql`SELECT pg_database_size(current_database())::bigint n`))[0]?.n ?? 0);
    } catch {
      return 0;
    }
  }

  /** AI import jobs and what each cost. The cost columns arrive with the AI import (PR #6); before that, none. */
  async function aiJobsFor(start: number, end: number): Promise<{ jobs: AiJob[]; recorded: boolean }> {
    if (!(await hasColumn(db, "import_jobs", "ai_cost_micro_usd"))) return { jobs: [], recorded: false };
    const r = rows<{ id: string; brand_id: string; created_at: string | Date; status: string; ai_model: string | null; ai_cost_micro_usd: number }>(
      await db.execute(sql`SELECT id, brand_id, created_at, status, ai_model, ai_cost_micro_usd FROM import_jobs
        WHERE created_at >= ${new Date(start).toISOString()} AND created_at < ${new Date(end).toISOString()} AND (ai_cost_micro_usd > 0 OR ai_model IS NOT NULL)
        ORDER BY created_at DESC`),
    );
    return {
      recorded: true,
      jobs: r.map((j) => ({ id: j.id, brandId: j.brand_id, createdAt: new Date(j.created_at).toISOString(), status: j.status, model: j.ai_model, costMicroUsd: Number(j.ai_cost_micro_usd) })),
    };
  }

  app.get("/platform/ops/costs", async (c) => {
    const r = rangeOf(c);
    const prices = await loadPrices(db);
    const { usage, visitsMeasured, visitsSource, servedError } = await usageFor(r.start, r.end, r.from, r.to);
    const ai = await aiJobsFor(r.start, r.end);
    const names = new Map((await branchList()).map((b) => [b.id, { branch: b.nameEn, brand: b.brandNameEn }]));
    const end = Math.min(r.end, Date.now());
    const database = databaseCost(databaseUsage(await activityMinutes(r.start, end), await databaseBytes(), prices, r.days), prices, r.days);
    const neon = await neonPeriod(deps.usage ?? {});
    const est = estimateCosts(usage, ai.jobs, prices, r.days, { database });
    return c.json({
      from: r.from,
      to: r.to,
      ...est,
      branches: est.branches.map((b) => ({ ...b, name: names.get(b.branchId)?.branch ?? b.branchId, brandName: names.get(b.branchId)?.brand ?? "" })),
      visitsMeasured,
      visitsSource,
      servedError,
      database,
      neon: neon && { ...neon, ...(neon.error ? {} : { bill: databaseCost({ awakeHours: neon.activeHours, computeHours: neon.computeHours, storageGb: neon.storageGb, measured: true }, prices, 30) }) },
      sources: { cloudflare: !!deps.usage?.cloudflare, neon: !!deps.usage?.neon },
      aiCostRecorded: ai.recorded,
    });
  });

  app.get("/platform/ops/prices", async (c) => c.json({ prices: await loadPrices(db), defaults: DEFAULT_PRICES }));

  app.put("/platform/ops/prices", async (c) => {
    const p = platform(c, true);
    let prices: PriceList;
    try {
      prices = normalizePrices(await c.req.json());
    } catch (e) {
      throw new HTTPException(400, { message: e instanceof Error ? e.message : String(e) });
    }
    const before = await loadPrices(db);
    await db.execute(sql`INSERT INTO ops_settings (key, value, updated_at, updated_by) VALUES ('prices', ${JSON.stringify(prices)}::jsonb, now(), ${p.user.id})
      ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`);
    await audit(db, { ...actorOf(p), action: "update", entity: "ops_prices", entityId: "prices", before, after: prices });
    return c.json({ prices });
  });

  app.get("/platform/ops/capacity", async (c) => {
    const prices = await loadPrices(db);
    const branchCount = Math.max(1, (await branchList()).length);
    // The database grows by about 500 bytes an analytics event kept, for the 24 months events are kept.
    const storageGbAfterAYear = (analytics: boolean, monthVisits: number) => (analytics ? (monthVisits * prices.perVisit.analyticsRows * 500 * 12) / 1e9 : 0.05);
    const monthCost = (monthVisits: number, analytics: boolean) => {
      // One month at this adoption, spread evenly over today's branches; 25 events a visit (PRD 17) when on.
      const usage = Array.from({ length: branchCount }, (_, i) => ({ branchId: `b${i}`, brandId: "all", visits: monthVisits / branchCount, events: analytics ? (monthVisits * prices.perVisit.analyticsRows) / branchCount : 0, publishes: 30 }));
      const awakeHours = plannedAwakeHours(monthVisits / 30, analytics, prices, UPTIME_EVERY_MINUTES);
      // Analytics outgrows the Free plan's storage within weeks, so plan it on Launch.
      const plan = analytics ? { ...prices, database: { ...prices.database, plan: 1 } } : prices;
      const database = databaseCost({ awakeHours, computeHours: awakeHours * prices.database.computeUnits, storageGb: storageGbAfterAYear(analytics, monthVisits), measured: false }, plan, 30);
      const cost = estimateCosts(usage, [], plan, 30, { database, analytics });
      return { monthCostMicroUsd: cost.total.total, per1000VisitsMicroUsd: cost.per1000Visits, databaseMicroUsd: database.totalMicroUsd, databaseAwakeHours: Math.round(awakeHours) };
    };
    const scenarios = [0.25, 0.5, 1].map((adoption) => {
      const plan = loadPlan({ adoption });
      const monthVisits = Math.round((ANNUAL_VISITS * adoption) / 12);
      const off = monthCost(monthVisits, false);
      const on = monthCost(monthVisits, true);
      return { ...plan, monthVisits, ...off, analyticsOn: on };
    });
    return c.json({ branches: branchCount, stressTargets: STRESS, scenarios, note: prices.note, egpPerUsd: prices.egpPerUsd });
  });

  app.get("/platform/ops/reliability", async (c) => {
    const month = c.req.query("month") ?? localDay(Date.now()).slice(0, 7);
    if (!MONTH.test(month)) throw new HTTPException(400, { message: "month must be YYYY-MM" });
    const [y, m] = month.split("-").map(Number) as [number, number];
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
    const start = dayRange(`${month}-01`).start;
    const end = Math.min(Date.now(), dayRange(`${next}-01`).start);
    const checks = rows<Record<string, unknown>>(
      await db.execute(sql`SELECT checked_at, branch_id, ok, status, latency_ms, served_publication_id, live_publication_id, error
        FROM ops_uptime_check WHERE checked_at >= ${new Date(start).toISOString()} AND checked_at < ${new Date(end).toISOString()} ORDER BY checked_at`),
    ).map(
      (r): UptimeCheck => ({
        checkedAt: new Date(String(r.checked_at)).getTime(),
        branchId: String(r.branch_id),
        ok: !!r.ok,
        status: Number(r.status),
        latencyMs: Number(r.latency_ms),
        servedPublicationId: (r.served_publication_id as string | null) ?? null,
        livePublicationId: (r.live_publication_id as string | null) ?? null,
        error: (r.error as string | null) ?? null,
      }),
    );
    const perBranch = new Map(availability(checks, start, end).map((a) => [a.branchId, a]));
    const list = await branchList();
    const pubs = await db
      .select({ branchId: publications.branchId, n: sql<number>`count(*)::int`, last: sql<string>`max(${publications.createdAt})` })
      .from(publications)
      .where(and(gte(publications.createdAt, new Date(start)), lt(publications.createdAt, new Date(end))))
      .groupBy(publications.branchId);
    const [lastCheck] = rows<{ t: string | null }>(await db.execute(sql`SELECT max(checked_at) t FROM ops_uptime_check`));
    return c.json({
      month,
      target: 0.999,
      maxPublishLagSeconds: MAX_PUBLISH_LAG_MS / 1000,
      lastCheckAt: lastCheck?.t ? new Date(lastCheck.t).toISOString() : null,
      branches: list.map((b) => {
        const p = pubs.find((x) => x.branchId === b.id);
        return {
          branchId: b.id,
          name: b.nameEn,
          brandName: b.brandNameEn,
          live: !!b.livePublicationId,
          publishes: Number(p?.n ?? 0),
          lastPublishedAt: p?.last ? new Date(p.last).toISOString() : null,
          availability: perBranch.get(b.id) ?? null,
        };
      }),
    });
  });

  app.get("/ops/uptime/targets", async (c) => c.json(await uptimeTargets(db, deps.guestBaseUrl)));

  app.post("/ops/uptime", async (c) => {
    const body = await c.req.json<{ checker?: string; results?: unknown }>();
    const stored = await storeUptimeResults(db, typeof body.checker === "string" ? body.checker : null, Array.isArray(body.results) ? body.results : []);
    return c.json({ stored });
  });
}
