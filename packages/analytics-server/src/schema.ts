import { sql } from "drizzle-orm";
import type { Db } from "@menu/db";

/**
 * Analytics tables, kept apart from the catalog migrations: raw events partitioned by month,
 * a quarantine for events that fail validation, the restricted IP table (30-day retention) and
 * the daily rollups the dashboards read. Every statement is idempotent, so this runs at startup.
 */
const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS analytics_event (
    occurred_on date NOT NULL,
    event_id uuid NOT NULL,
    name text NOT NULL,
    rule_version integer NOT NULL,
    occurred_at timestamptz NOT NULL,
    received_at timestamptz NOT NULL,
    session_id text NOT NULL,
    visitor_id text,
    brand_id text NOT NULL,
    branch_id text NOT NULL,
    publication_id text NOT NULL,
    internal boolean NOT NULL DEFAULT false,
    device_class text,
    country text,
    city text,
    event jsonb NOT NULL,
    PRIMARY KEY (occurred_on, event_id)
  ) PARTITION BY RANGE (occurred_on)`,
  `CREATE INDEX IF NOT EXISTS analytics_event_branch_time ON analytics_event (branch_id, occurred_at)`,
  `CREATE INDEX IF NOT EXISTS analytics_event_brand_visitor ON analytics_event (brand_id, occurred_on, visitor_id)`,
  `CREATE TABLE IF NOT EXISTS analytics_quarantine (
    id bigserial PRIMARY KEY,
    received_at timestamptz NOT NULL DEFAULT now(),
    reason text NOT NULL,
    payload jsonb NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS analytics_ip (
    id bigserial PRIMARY KEY,
    received_at timestamptz NOT NULL,
    branch_id text NOT NULL,
    ip text NOT NULL,
    events integer NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS analytics_ip_received ON analytics_ip (received_at)`,
  `CREATE TABLE IF NOT EXISTS analytics_daily_branch (
    day date NOT NULL,
    branch_id text NOT NULL,
    brand_id text NOT NULL,
    sessions integer NOT NULL,
    sessions_without_browser_id integer NOT NULL,
    dish_views integer NOT NULL,
    dish_seen integer NOT NULL,
    quick_closes integer NOT NULL,
    category_views integer NOT NULL,
    engaged_sessions integer NOT NULL,
    active_ms_total bigint NOT NULL,
    searches integer NOT NULL,
    search_successful integer NOT NULL,
    search_no_pick integer NOT NULL,
    failed_no_match integer NOT NULL,
    failed_unavailable integer NOT NULL,
    list_add_sessions integer NOT NULL,
    internal_excluded integer NOT NULL,
    suspect_sessions integer NOT NULL,
    quarantined integer NOT NULL,
    rule_version integer NOT NULL,
    built_at timestamptz NOT NULL,
    PRIMARY KEY (day, branch_id)
  )`,
  `CREATE TABLE IF NOT EXISTS analytics_daily_dish (
    day date NOT NULL,
    branch_id text NOT NULL,
    product_id text NOT NULL,
    views integer NOT NULL,
    seen integer NOT NULL,
    list_adds integer NOT NULL,
    PRIMARY KEY (day, branch_id, product_id)
  )`,
  `CREATE TABLE IF NOT EXISTS analytics_daily_category (
    day date NOT NULL,
    branch_id text NOT NULL,
    category_id text NOT NULL,
    views integer NOT NULL,
    PRIMARY KEY (day, branch_id, category_id)
  )`,
  `CREATE TABLE IF NOT EXISTS analytics_daily_search (
    day date NOT NULL,
    branch_id text NOT NULL,
    query_norm text NOT NULL,
    searches integer NOT NULL,
    sessions integer NOT NULL,
    failed_no_match integer NOT NULL,
    failed_unavailable integer NOT NULL,
    PRIMARY KEY (day, branch_id, query_norm)
  )`,
  `CREATE TABLE IF NOT EXISTS analytics_daily_promotion (
    day date NOT NULL,
    branch_id text NOT NULL,
    promotion_id text NOT NULL,
    exposed_sessions integer NOT NULL,
    engaged_sessions integer NOT NULL,
    clicks integer NOT NULL,
    PRIMARY KEY (day, branch_id, promotion_id)
  )`,
  // How guests use the Order list (طلبي), in visits; one row per branch with events that day.
  `CREATE TABLE IF NOT EXISTS analytics_daily_order_list (
    day date NOT NULL,
    branch_id text NOT NULL,
    add_sessions integer NOT NULL,
    open_sessions integer NOT NULL,
    add_then_open_sessions integer NOT NULL,
    remove_sessions integer NOT NULL,
    dishes_added integer NOT NULL,
    PRIMARY KEY (day, branch_id)
  )`,
  // Visits split by one property of the visit: local hour it started ('hour', '0'..'23'),
  // menu language at open ('language') or device class ('device').
  `CREATE TABLE IF NOT EXISTS analytics_daily_breakdown (
    day date NOT NULL,
    branch_id text NOT NULL,
    dimension text NOT NULL,
    value text NOT NULL,
    sessions integer NOT NULL,
    PRIMARY KEY (day, branch_id, dimension, value)
  )`,
  // Organizations deleted by the platform whose raw analytics have been removed (org-purge.ts).
  `CREATE TABLE IF NOT EXISTS analytics_purged_org (
    organization_id text PRIMARY KEY,
    purged_at timestamptz NOT NULL
  )`,
  // One row: when the rollup job last finished, shown as the figures' freshness.
  `CREATE TABLE IF NOT EXISTS analytics_rollup_run (
    id integer PRIMARY KEY,
    finished_at timestamptz NOT NULL,
    day date NOT NULL
  )`,
];

export async function ensureAnalyticsSchema(db: Db): Promise<void> {
  for (const s of STATEMENTS) await db.execute(sql.raw(s));
}

const ensured = new WeakMap<Db, Set<string>>();

/** Monthly partition holding `day` (YYYY-MM-DD), created on first use. */
export async function ensurePartition(db: Db, day: string): Promise<void> {
  const month = day.slice(0, 7);
  const done = ensured.get(db) ?? new Set<string>();
  ensured.set(db, done);
  if (done.has(month)) return;
  const [y, m] = month.split("-").map(Number) as [number, number];
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  const table = `analytics_event_${month.replace("-", "_")}`;
  await db.execute(sql.raw(`CREATE TABLE IF NOT EXISTS ${table} PARTITION OF analytics_event FOR VALUES FROM ('${month}-01') TO ('${next}-01')`));
  done.add(month);
}

/** After a partition is dropped (retention), so a later event for that month creates it again. */
export function forgetPartition(db: Db, month: string): void {
  ensured.get(db)?.delete(month);
}

/** Rows from db.execute, whichever driver is underneath. */
export function rowsOf<T>(result: unknown): T[] {
  return (Array.isArray(result) ? result : (result as { rows: T[] }).rows) as T[];
}
