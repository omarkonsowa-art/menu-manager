import { serve } from "@hono/node-server";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { mailerFromEnv } from "../apps/api/src/email/mailer";
import { ensureAnalyticsSchema } from "@menu/analytics-server";
import { createAnalyticsService } from "../apps/analytics/src/app";
import { aiImportFromEnv } from "../apps/api/src/ai-import";
import { startGuest } from "./local-env";

export const GUEST_PORT = Number(process.env.GUEST_PORT ?? 8787);
export const API_PORT = Number(process.env.API_PORT ?? 8788);
/** Where email links point. The dashboard does not exist yet, so locally these are just printed. */
export const APP_BASE_URL = process.env.APP_BASE_URL ?? "http://localhost:5173";
export const ANALYTICS_PORT = 8789;
const LOCAL_INGEST_TOKEN = "local-dev";

/**
 * Local stack with data kept in .data/: Postgres (PGlite) for the API, KV/R2 for the guest menu.
 * Emails are printed to the console unless RESEND_API_KEY and EMAIL_FROM are set.
 * ANALYTICS=on also turns on guest analytics, stored in the same local Postgres.
 */
export async function openLocal() {
  const { db, close } = await createLocalDb(".data/pg");
  const mailer = mailerFromEnv(process.env);
  const withAnalytics = process.env.ANALYTICS === "on";
  if (withAnalytics) await ensureAnalyticsSchema(db);
  const analytics = createAnalyticsService({ db, ingestToken: LOCAL_INGEST_TOKEN, authorize: () => true });
  const guest = await startGuest({
    persistDir: ".data",
    port: GUEST_PORT,
    ...(withAnalytics ? { analytics: { token: LOCAL_INGEST_TOKEN, ingest: (req) => analytics.fetch(req) } } : {}),
  });
  const api = createApi({ db, store: guest.store, guestBaseUrl: guest.url, mailer, appBaseUrl: APP_BASE_URL, trackBaseUrl: process.env.TRACK_BASE_URL ?? "http://localhost:5175", secureCookies: false, ai: aiImportFromEnv(process.env), dispatchTestMode: true, publishFailureTest: process.env.PUBLISH_FAILURE_TEST === "on" });
  return { api, db, mailer, analytics: withAnalytics ? analytics : null, guestUrl: guest.url, close: async () => { await close(); await guest.mf.dispose(); } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = await openLocal();
  serve({ fetch: env.api.fetch, port: API_PORT });
  if (env.analytics) {
    serve({ fetch: env.analytics.fetch, port: ANALYTICS_PORT });
    console.log(`Analytics:  http://localhost:${ANALYTICS_PORT}/analytics (rollup: POST /internal/rollup)`);
  }
  console.log(`Guest menu: ${env.guestUrl}/m/<token>`);
  console.log(`API:        http://localhost:${API_PORT}/api`);
  console.log("Stop with Ctrl+C. Run `npm run guest` to serve only the guest menu.");
}
