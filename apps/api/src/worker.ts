import { Client } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { schema, type Db } from "@menu/db";
import { createApi } from "./app";
import { releasesMayBeDue, rememberNextRelease } from "./release-timer";
import { runDueReleases } from "./scheduled-releases";
import { runDueRestocks } from "./restock";
import { runLoyaltySweep } from "./loyalty-rewards";
import { deliverLoyaltyPushes, pushesMayBeDue, remindExpiringTokens, rememberNextPush } from "./loyalty-notify";
import { runDueDesignSchedules } from "./design-schedules";
import { runDueDeletions } from "./org-deletion";
import { mailerFromEnv } from "./email/mailer";
import { aiImportFromEnv } from "./ai-import";
import { usageSourcesFromEnv } from "./ops-usage";
import { mapsFromEnv } from "./dispatch-maps";
import { stagingFlagOn, testModeOn } from "./dispatch-test-data";
import { liveUpdatesFrom } from "./live";
import { codeSenderFromEnv } from "./code-senders";
import { pushConfigFromEnv, pushSender } from "./customer-push";
import { paymentsFromEnv } from "./payments";
import { runUptimeCheck, UPTIME_EVERY_MINUTES } from "./uptime";
import type { MenuStore } from "./store";

/**
 * Cloudflare Workers entry for the management API (apps/api/wrangler.toml).
 * Postgres is Neon in Frankfurt, reached through Hyperdrive, which keeps the connections warm,
 * so each request opens a cheap client and closes it when the response is done.
 * Secrets (RESEND_API_KEY, ANTHROPIC_API_KEY, OPS_TOKEN, INTERNAL_TOKEN, MAPBOX_TOKEN,
 * MAPBOX_PUBLIC_TOKEN, GOOGLE_MAPS_API_KEY, the sign-in code senders WHATSAPP_* and SMSMISR_*, and the optional CF_ANALYTICS_TOKEN and NEON_API_KEY read by the cost page) are set with `wrangler secret put`, never in the file.
 * Guest app pushes (customer-push.ts): optional EXPO_ACCESS_TOKEN; for iOS Live Activities APNS_TEAM_ID,
 * APNS_KEY_ID and APNS_PRIVATE_KEY (the .p8 text), with APNS_BUNDLE_ID (default com.mabroom.guest) and
 * APNS_ENV=sandbox for development builds.
 * Online payments (payments.ts): PAYMOB_SECRET_KEY, PAYMOB_PUBLIC_KEY, PAYMOB_HMAC_SECRET and PAYMOB_INTEGRATION_IDS.
 */
export interface Env {
  HYPERDRIVE: Hyperdrive;
  MENU_KV: KVNamespace;
  SNAPSHOTS: R2Bucket;
  APP_BASE_URL: string;
  GUEST_BASE_URL: string;
  /** Crumb Dispatch customer tracking (apps/dispatch-track), for tracking links. */
  TRACK_BASE_URL?: string;
  EMAIL_FROM?: string;
  RESEND_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  /** The uptime checker's bearer token; unset means /api/ops/* answers 404. */
  OPS_TOKEN?: string;
  /** Bearer token for POST /api/internal/scheduled-releases/run (the cron calls the code directly). */
  INTERNAL_TOKEN?: string;
  /** "on" turns on Crumb Dispatch test mode (staging only; never on a production address). */
  DISPATCH_TEST_MODE?: string;
  /** "on" lets a multi-branch publish fail on purpose, to test putting branches back (staging only). */
  PUBLISH_FAILURE_TEST?: string;
  /** "on" turns on guest app phone sign-in test mode: codes come back in the answer, nothing is sent (staging only). */
  PHONE_SIGN_IN_TEST_MODE?: string;
  /** "on" turns on the free test checkout for online payments while Paymob isn't set up (staging only). */
  PAYMENTS_TEST_MODE?: string;
  /** Crumb Dispatch live updates (apps/dispatch-live), a service binding. */
  DISPATCH_LIVE?: Fetcher;
  [key: string]: unknown;
}

const strings = (env: Env) =>
  Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => typeof e[1] === "string"));

/** One Postgres client per invocation, through Hyperdrive; closed once the work is done. */
/** Must match the daily entry in apps/api/wrangler.toml `crons`. */
const DELETIONS_CRON = "30 1 * * *";

async function withDb<T>(env: Env, ctx: ExecutionContext, work: (db: Db, store: MenuStore) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  await client.connect();
  try {
    const db = drizzle(client, { schema }) as unknown as Db;
    const store: MenuStore = { kv: env.MENU_KV, r2: env.SNAPSHOTS as unknown as MenuStore["r2"] };
    return await work(db, store);
  } finally {
    ctx.waitUntil(client.end());
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return withDb(env, ctx, (db, store) => {
      const api = createApi({
        db,
        store,
        guestBaseUrl: env.GUEST_BASE_URL,
        appBaseUrl: env.APP_BASE_URL,
        trackBaseUrl: env.TRACK_BASE_URL,
        mailer: mailerFromEnv(env),
        ai: aiImportFromEnv(strings(env)),
        secureCookies: true,
        opsToken: env.OPS_TOKEN,
        internalToken: env.INTERNAL_TOKEN,
        usage: usageSourcesFromEnv(strings(env)),
        maps: mapsFromEnv(strings(env)),
        live: env.DISPATCH_LIVE ? liveUpdatesFrom(env.DISPATCH_LIVE) : undefined,
        push: pushSender(pushConfigFromEnv(strings(env))),
        dispatchTestMode: testModeOn(env),
        // Paymob once its secrets are set; else the free test checkout on staging (PAYMENTS_TEST_MODE=on); else cash only.
        payments: paymentsFromEnv(strings(env), env.APP_BASE_URL, stagingFlagOn(env.PAYMENTS_TEST_MODE, env.APP_BASE_URL)),
        publishFailureTest: stagingFlagOn(env.PUBLISH_FAILURE_TEST, env.APP_BASE_URL),
        // WhatsApp first, SMS Misr as the fallback; each is on only once its secrets are set.
        // Neither set: staging test mode, or 503 on production.
        signIn: { sender: codeSenderFromEnv(strings(env)), testMode: stagingFlagOn(env.PHONE_SIGN_IN_TEST_MODE, env.APP_BASE_URL) },
      });
      return Promise.resolve(api.fetch(request, env, ctx));
    });
  },

  /**
   * Every minute: publish the scheduled releases that are due, and every UPTIME_EVERY_MINUTES load
   * each live menu to check it is up. Once a day (DELETIONS_CRON): purge the organizations whose
   * scheduled deletion has come, settle loyalty wallets (expired tokens, stale reservations) and remind
   * guests of tokens expiring soon. Loyalty pushes held for quiet hours go out on the minute. Repeat runs of any of them are safe.
   */
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (controller.cron === DELETIONS_CRON) {
      const purged = await withDb(env, ctx, (db, store) => runDueDeletions(db, store, new Date(controller.scheduledTime)));
      if (purged.length) console.log("organizations purged", JSON.stringify(purged));
      // Loyalty: expire tokens past their date and give back checkouts that never finished.
      const swept = await withDb(env, ctx, (db) => runLoyaltySweep(db, new Date(controller.scheduledTime)));
      if (swept.wallets) console.log("loyalty wallets settled", swept.wallets);
      // Loyalty notices for tokens expiring soon; pushes wait for quiet hours to end.
      const reminded = await withDb(env, ctx, async (db, store) => {
        const made = await remindExpiringTokens(db, new Date(controller.scheduledTime));
        await rememberNextPush(db, store.kv);
        return made;
      });
      if (reminded) console.log("loyalty expiry reminders", reminded);
      return;
    }
    const now = new Date(controller.scheduledTime);
    if (now.getUTCMinutes() % UPTIME_EVERY_MINUTES === 0) {
      ctx.waitUntil(
        withDb(env, ctx, (db) => runUptimeCheck(db, { guestBaseUrl: env.GUEST_BASE_URL, appBaseUrl: env.APP_BASE_URL, mailer: mailerFromEnv(env) }))
          .then((r) => r.down.length && console.log("menus down", JSON.stringify(r)))
          .catch((e) => console.error("uptime check failed", e instanceof Error ? e.message : e)),
      );
    }
    // Loyalty pushes held for quiet hours: KV says when one is due, so most minutes skip the database.
    if (await pushesMayBeDue(env.MENU_KV, now)) {
      await withDb(env, ctx, async (db, store) => {
        await deliverLoyaltyPushes(db, pushSender(pushConfigFromEnv(strings(env))), now);
        await rememberNextPush(db, store.kv);
      }).catch((e) => console.error("loyalty pushes failed", e instanceof Error ? e.message : e));
    }
    if (!(await releasesMayBeDue(env.MENU_KV, now))) return;
    await withDb(env, ctx, async (db, store) => {
      await runDueReleases(db, store, now, { mailer: mailerFromEnv(env), appBaseUrl: env.APP_BASE_URL });
      await runDueRestocks(db, store, now);
      await runDueDesignSchedules(db, store, now);
      await rememberNextRelease(db, store.kv);
    });
  },
};
