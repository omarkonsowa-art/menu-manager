import { sql, type SQL } from "drizzle-orm";
import type { Db } from "@menu/db";
import { EVENT_NAMES, type AnalyticsEvent, type Batch } from "@menu/analytics";
import { ensurePartition } from "./schema";

/** What the guest worker puts on the queue: the batch as sent, plus what only the edge knows. */
export interface IngestMessage {
  batch: Batch;
  received_at: number;
  /** Stored only in the restricted IP table, never on events. */
  ip?: string;
  country?: string;
  city?: string;
  device_class?: "phone" | "tablet" | "desktop";
}

export const MAX_BATCH_EVENTS = 100;
/** Device clocks off by more than this are corrected using the batch's sent time. */
const SKEW_CORRECTION_MS = 5 * 60_000;
/** Same-day offline replay only: events older than this, or from the future, are quarantined. */
const MAX_AGE_MS = 26 * 3_600_000;
const MAX_FUTURE_MS = 5 * 60_000;

const ID = /^[\w:-]{1,80}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Checked = { ok: true; event: AnalyticsEvent; occurredAt: number } | { ok: false; reason: string };

function check(e: Partial<AnalyticsEvent> | null, offset: number, receivedAt: number): Checked {
  if (!e || typeof e !== "object") return { ok: false, reason: "not_an_object" };
  if (!UUID.test(String(e.event_id))) return { ok: false, reason: "bad_event_id" };
  if (!EVENT_NAMES.includes(e.name as AnalyticsEvent["name"])) return { ok: false, reason: "unknown_name" };
  for (const k of ["session_id", "page_instance_id", "branch_id", "brand_id", "publication_id"] as const) {
    if (!ID.test(String(e[k]))) return { ok: false, reason: `bad_${k}` };
  }
  if (e.visitor_id != null && !ID.test(String(e.visitor_id))) return { ok: false, reason: "bad_visitor_id" };
  if (typeof e.occurred_at !== "number" || !Number.isFinite(e.occurred_at)) return { ok: false, reason: "bad_time" };
  const occurredAt = Math.abs(offset) > SKEW_CORRECTION_MS ? e.occurred_at + offset : e.occurred_at;
  if (occurredAt > receivedAt + MAX_FUTURE_MS || occurredAt < receivedAt - MAX_AGE_MS) return { ok: false, reason: "out_of_range_time" };
  if (e.active_ms != null && (typeof e.active_ms !== "number" || e.active_ms < 0)) return { ok: false, reason: "bad_active_ms" };
  if (e.query_norm != null && (typeof e.query_norm !== "string" || e.query_norm.length > 60)) return { ok: false, reason: "bad_query" };
  return { ok: true, event: e as AnalyticsEvent, occurredAt };
}

const day = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * Store one received batch. Valid events go to the partitioned event table, where a resent copy of
 * an event (same id) is ignored; invalid ones go to quarantine with the reason. Returns the counts.
 */
export async function ingest(db: Db, msg: IngestMessage): Promise<{ stored: number; quarantined: number }> {
  const events = Array.isArray(msg.batch?.events) ? msg.batch.events : [];
  if (!events.length || events.length > MAX_BATCH_EVENTS || typeof msg.batch.sent_at !== "number") {
    await db.execute(sql`INSERT INTO analytics_quarantine (reason, payload) VALUES ('bad_batch', ${JSON.stringify(msg.batch ?? null)}::jsonb)`);
    return { stored: 0, quarantined: 1 };
  }
  const offset = msg.received_at - msg.batch.sent_at;
  const receivedAt = new Date(msg.received_at).toISOString();
  // One INSERT per table per batch, not one per event: every query goes through Hyperdrive, whose
  // daily allowance is shared by the whole Cloudflare account, so a burst of guest events must not
  // use it up and lock staff out of the dashboard.
  const bad: SQL[] = [];
  const rows: SQL[] = [];
  for (const raw of events) {
    const c = check(raw, offset, msg.received_at);
    if (!c.ok) {
      bad.push(sql`(${c.reason}, ${JSON.stringify(raw)}::jsonb)`);
      continue;
    }
    const e = c.event;
    // The partition key is the stored time's day, so reports filtering on it find the event. A resent copy
    // gets the same key unless its device clock was corrected and the correction moved it across midnight.
    const on = day(c.occurredAt);
    await ensurePartition(db, on);
    rows.push(sql`(${on}, ${e.event_id}, ${e.name}, ${e.rule_version ?? 1}, ${new Date(c.occurredAt).toISOString()}, ${receivedAt},
        ${e.session_id}, ${e.visitor_id ?? null}, ${e.brand_id}, ${e.branch_id}, ${e.publication_id}, ${!!e.internal},
        ${msg.device_class ?? null}, ${msg.country ?? null}, ${msg.city ?? null}, ${JSON.stringify(e)}::jsonb)`);
  }
  if (bad.length) await db.execute(sql`INSERT INTO analytics_quarantine (reason, payload) VALUES ${sql.join(bad, sql`, `)}`);
  let stored = 0;
  if (rows.length) {
    const result = await db.execute(sql`
      INSERT INTO analytics_event (occurred_on, event_id, name, rule_version, occurred_at, received_at, session_id, visitor_id,
        brand_id, branch_id, publication_id, internal, device_class, country, city, event)
      VALUES ${sql.join(rows, sql`, `)}
      ON CONFLICT DO NOTHING`);
    stored = (result as { affectedRows?: number; rowCount?: number }).affectedRows ?? (result as { rowCount?: number }).rowCount ?? 0;
  }
  const quarantined = bad.length;
  if (msg.ip && events[0]?.branch_id) {
    await db.execute(sql`INSERT INTO analytics_ip (received_at, branch_id, ip, events) VALUES (${new Date(msg.received_at).toISOString()}, ${String(events[0].branch_id)}, ${msg.ip}, ${events.length})`);
  }
  return { stored, quarantined };
}

/** IP addresses are kept 30 days (PRD section 16). */
export async function purgeOldIps(db: Db, now = Date.now()): Promise<void> {
  await db.execute(sql`DELETE FROM analytics_ip WHERE received_at < ${new Date(now - 30 * 86_400_000).toISOString()}`);
}
