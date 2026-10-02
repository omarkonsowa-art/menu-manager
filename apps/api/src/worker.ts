import { Client } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { schema, type Db } from "@menu/db";
import { createApi } from "./app";
import { mailerFromEnv } from "./email/mailer";
import { aiImportFromEnv } from "./ai-import";
import type { MenuStore } from "./store";

/**
 * Cloudflare Workers entry for the management API (apps/api/wrangler.toml).
 * Postgres is Neon in Frankfurt, reached through Hyperdrive, which keeps the connections warm,
 * so each request opens a cheap client and closes it when the response is done.
 * Secrets (RESEND_API_KEY, ANTHROPIC_API_KEY, OPS_TOKEN) are set with `wrangler secret put`, never in the file.
 */
export interface Env {
  HYPERDRIVE: Hyperdrive;
  MENU_KV: KVNamespace;
  SNAPSHOTS: R2Bucket;
  APP_BASE_URL: string;
  GUEST_BASE_URL: string;
  EMAIL_FROM?: string;
  RESEND_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  /** The uptime checker's bearer token; unset means /api/ops/* answers 404. */
  OPS_TOKEN?: string;
  [key: string]: unknown;
}

const strings = (env: Env) =>
  Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === "string"));

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
    await client.connect();
    try {
      const db = drizzle(client, { schema }) as unknown as Db;
      const store: MenuStore = { kv: env.MENU_KV, r2: env.SNAPSHOTS as unknown as MenuStore["r2"] };
      const api = createApi({
        db,
        store,
        guestBaseUrl: env.GUEST_BASE_URL,
        appBaseUrl: env.APP_BASE_URL,
        mailer: mailerFromEnv(env),
        ai: aiImportFromEnv(strings(env)),
        secureCookies: true,
        opsToken: env.OPS_TOKEN,
      });
      return await api.fetch(request, env, ctx);
    } finally {
      ctx.waitUntil(client.end());
    }
  },
};
