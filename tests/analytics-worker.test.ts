import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import type { Db } from "@menu/db";
import { uuidv7, type AnalyticsEvent } from "@menu/analytics";
import { ensureAnalyticsSchema, localDay } from "@menu/analytics-server";
import { rowsOf } from "../packages/analytics-server/src/schema";

/**
 * The analytics Worker as `wrangler deploy` bundles it, in workerd, talking to Postgres over a real
 * socket through a Hyperdrive binding: ingest through /internal, the cron's rollup and retention,
 * and no read API.
 */
const TOKEN = "test-ingest-token";
/** The local workerd lags production; behaviour the code relies on is older than both dates. */
const COMPAT = "2026-07-01";
let pglite: PGlite;
let db: Db;
let socket: PGLiteSocketServer;
let mf: Miniflare;
let outDir: string;

beforeAll(async () => {
  pglite = new PGlite();
  db = drizzle(pglite) as unknown as Db;
  await ensureAnalyticsSchema(db);
  socket = new PGLiteSocketServer({ db: pglite, port: 0, host: "127.0.0.1", maxConnections: 20 });
  await socket.start();
  const url = `postgres://postgres:postgres@${socket.getServerConn()}/postgres`;

  outDir = mkdtempSync(join(tmpdir(), "menu-analytics-"));
  execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", outDir, "-c", "apps/analytics/wrangler.toml", "--env", "production"], { stdio: "pipe" });
  mf = new Miniflare({
    modules: true,
    scriptPath: join(outDir, "worker.js"),
    modulesRoot: outDir,
    compatibilityDate: COMPAT,
    compatibilityFlags: ["nodejs_compat"],
    hyperdrives: { HYPERDRIVE: url },
    bindings: { INGEST_TOKEN: TOKEN },
  });
  await mf.ready;
}, 120_000);

afterAll(async () => {
  await mf?.dispose();
  await socket?.stop();
  await pglite?.close();
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});

const count = async (table: string) => rowsOf<{ n: number }>(await db.execute(sql.raw(`SELECT count(*)::int n FROM ${table}`)))[0]!.n;
const ev = (occurred_at: number): AnalyticsEvent => ({
  event_id: uuidv7(),
  name: "menu_open",
  schema_version: 1,
  rule_version: 1,
  occurred_at,
  page_instance_id: "pg1",
  session_id: "s1",
  visitor_id: "v1",
  storage_mode: "persistent",
  publication_id: "pub1",
  branch_id: "b1",
  brand_id: "seekh",
  qr_id: null,
  locale: "en",
});

describe("the analytics Worker as deployed", () => {
  it("ingests with the token and serves nothing else", async () => {
    const now = Date.now();
    const body = JSON.stringify([{ batch: { sent_at: now, events: [ev(now)] }, received_at: now }]);
    const ingest = (authorization?: string) =>
      mf.dispatchFetch("https://ingest/internal/ingest", { method: "POST", body, headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) } });
    expect((await ingest()).status).toBe(401);
    const res = await ingest(`Bearer ${TOKEN}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stored: 1, quarantined: 0 });
    expect((await mf.dispatchFetch("https://ingest/analytics/platform/summary")).status).toBe(404);
  });

  it("the cron builds today's rollup and deletes raw events past 24 months", async () => {
    const old = Date.parse("2024-01-15T10:00:00Z");
    await db.execute(sql`CREATE TABLE IF NOT EXISTS analytics_event_2024_01 PARTITION OF analytics_event FOR VALUES FROM ('2024-01-01') TO ('2024-02-01')`);
    await db.execute(sql`INSERT INTO analytics_event (occurred_on, event_id, name, rule_version, occurred_at, received_at, session_id, brand_id, branch_id, publication_id, event)
      VALUES ('2024-01-15', ${uuidv7()}, 'menu_open', 1, ${new Date(old).toISOString()}, ${new Date(old).toISOString()}, 's0', 'seekh', 'b1', 'pub1', ${JSON.stringify(ev(old))}::jsonb)`);
    await db.execute(sql`INSERT INTO analytics_daily_branch VALUES ('2024-01-15', 'b1', 'seekh', 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, now())`);
    expect(await count("analytics_event")).toBe(2);

    const worker = await mf.getWorker();
    const result = await worker.scheduled({ cron: "0 * * * *", scheduledTime: new Date() });
    expect(result.outcome).toBe("ok");
    expect(await count("analytics_event")).toBe(1);
    const [today] = rowsOf<{ sessions: number }>(await db.execute(sql`SELECT sessions FROM analytics_daily_branch WHERE day = ${localDay(Date.now())}`));
    expect(today?.sessions).toBe(1);
    expect(await count("analytics_daily_branch")).toBe(2);
  });

  it("the cron runs where the guest menu has analytics switched on (staging and production)", () => {
    const toml = readFileSync("apps/analytics/wrangler.toml", "utf8");
    const guest = readFileSync("apps/guest/wrangler.toml", "utf8");
    const section = (text: string, name: string) => text.split(`[${name}]`)[1]?.split(/^\[/m)[0] ?? "";
    expect(section(toml, "env.staging.triggers")).toContain('crons = ["0 * * * *"]');
    expect(section(toml, "env.production.triggers")).toContain('crons = ["0 * * * *"]');
    expect(section(guest, "env.staging.vars")).toContain('ANALYTICS = "on"');
    expect(section(guest, "env.production.vars")).toContain('ANALYTICS = "on"');
    // The guest menu can only send what it collects when its queue and the analytics service are bound.
    for (const env of ["staging", "production"]) {
      expect(section(guest, `env.${env}.queues.producers`)).toContain("ANALYTICS_QUEUE");
      expect(section(guest, `env.${env}.queues.consumers`)).toContain("menu-analytics");
    }
  });
});
