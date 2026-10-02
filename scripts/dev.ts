import { serve } from "@hono/node-server";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { mailerFromEnv } from "../apps/api/src/email/mailer";
import { aiImportFromEnv } from "../apps/api/src/ai-import";
import { startGuest } from "./local-env";

export const GUEST_PORT = 8787;
export const API_PORT = 8788;
/** Where email links point. The dashboard does not exist yet, so locally these are just printed. */
export const APP_BASE_URL = process.env.APP_BASE_URL ?? "http://localhost:5173";

/**
 * Local stack with data kept in .data/: Postgres (PGlite) for the API, KV/R2 for the guest menu.
 * Emails are printed to the console unless RESEND_API_KEY and EMAIL_FROM are set.
 */
export async function openLocal() {
  const guest = await startGuest({ persistDir: ".data", port: GUEST_PORT });
  const { db, close } = await createLocalDb(".data/pg");
  const mailer = mailerFromEnv(process.env);
  const api = createApi({ db, store: guest.store, guestBaseUrl: guest.url, mailer, appBaseUrl: APP_BASE_URL, secureCookies: false, ai: aiImportFromEnv(process.env) });
  return { api, db, mailer, guestUrl: guest.url, close: async () => { await close(); await guest.mf.dispose(); } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = await openLocal();
  serve({ fetch: env.api.fetch, port: API_PORT });
  console.log(`Guest menu: ${env.guestUrl}/m/<token>`);
  console.log(`API:        http://localhost:${API_PORT}/api`);
  console.log("Stop with Ctrl+C. Run `npm run guest` to serve only the guest menu.");
}
