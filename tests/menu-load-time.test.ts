import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { startGuest } from "../scripts/local-env";
import { measureMenuLoad, TARGETS } from "../scripts/perf-menu";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";

/**
 * PRD section 15 load-time target on the documented phone profile (4x slower CPU, 4/1 Mbps, 150 ms
 * round trips, cold cache), against the real guest worker serving the full 285-dish Seekh Mashwy menu.
 * Locally there is no distance to the server, so this checks the page itself stays within budget;
 * the same script measures a deployed menu from Egypt once one exists.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let guest: Awaited<ReturnType<typeof startGuest>>;
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let url: string;

beforeAll(async () => {
  guest = await startGuest();
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: guest.store, guestBaseUrl: guest.url, mailer, appBaseUrl: "http://app.local" });
  const seed = await seedSeekhMashwy((await seedAccounts(api, dbHandle.db, mailer)).owner, xlsx);
  url = `${guest.url}/m/${seed.branchA.qrToken}`;
});

afterAll(async () => {
  await guest?.mf.dispose();
  await dbHandle?.close().catch(() => {});
});

describe("menu load time on a throttled phone", () => {
  it("shows the first dish names and prices within 2 s typical and 3 s at p95", async () => {
    const r = await measureMenuLoad(url, 7);
    console.log(`median ${r.medianMs} ms, p95 ${r.p95Ms} ms, page ${r.runs[0]!.htmlBytes} bytes, ${r.runs[0]!.requests} requests`);
    expect(r.medianMs).toBeLessThanOrEqual(TARGETS.typicalMs);
    expect(r.p95Ms).toBeLessThanOrEqual(TARGETS.p95Ms);
  }, 180_000);
});
