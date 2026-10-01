import { serve } from "@hono/node-server";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { startGuest } from "./local-env";

export const GUEST_PORT = 8787;
export const API_PORT = 8788;

/** Local stack with data kept in .data/: Postgres (PGlite) for the API, KV/R2 for the guest menu. */
export async function openLocal() {
  const guest = await startGuest({ persistDir: ".data", port: GUEST_PORT });
  const { db, close } = await createLocalDb(".data/pg");
  const api = createApi({ db, store: guest.store, guestBaseUrl: guest.url });
  return { api, guestUrl: guest.url, close: async () => { await close(); await guest.mf.dispose(); } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const env = await openLocal();
  serve({ fetch: env.api.fetch, port: API_PORT });
  console.log(`Guest menu: ${env.guestUrl}/m/<token>`);
  console.log(`API:        http://localhost:${API_PORT}/api`);
  console.log("Stop with Ctrl+C. Run `npm run guest` to serve only the guest menu.");
}
