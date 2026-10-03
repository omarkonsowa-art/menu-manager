import { Client } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { schema, type Db } from "@menu/db";
import { runRollup } from "@menu/analytics-server";
import { createAnalyticsService } from "./app";

/**
 * Cloudflare Workers entry for the analytics service (apps/analytics/wrangler.toml). No public
 * route: the guest Worker's queue consumer reaches /internal/ingest through a service binding.
 * The read API is not served here; the dashboard reads analytics through the management API.
 * The cron trigger runs the rollup and the retention clean-up (raw events 24 months, IPs 30 days).
 * Postgres is Neon through Hyperdrive; INGEST_TOKEN is set with `wrangler secret put`.
 */
export interface Env {
  HYPERDRIVE: Hyperdrive;
  INGEST_TOKEN?: string;
}

async function withDb<T>(env: Env, ctx: ExecutionContext, run: (db: Db) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  await client.connect();
  try {
    return await run(drizzle(client, { schema }) as unknown as Db);
  } finally {
    ctx.waitUntil(client.end());
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (!new URL(request.url).pathname.startsWith("/internal/")) return new Response("not found", { status: 404 });
    return withDb(env, ctx, (db) => Promise.resolve(createAnalyticsService({ db, ingestToken: env.INGEST_TOKEN ?? "" }).fetch(request)));
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const result = await withDb(env, ctx, (db) => runRollup(db, { now: controller.scheduledTime }));
    console.log("analytics rollup", JSON.stringify(result));
  },
};
