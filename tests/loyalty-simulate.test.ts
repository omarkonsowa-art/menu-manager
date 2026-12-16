import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { programForBrand } from "../apps/api/src/loyalty-programs";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG, simulateProgram, type LoyaltyConfig } from "@crumb/loyalty";
import type { Db } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { saveConfig } from "../apps/api/src/loyalty";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** The program simulator: real orders replayed under draft settings, in memory, nothing saved. */
const at = (d: string) => ({ placedAt: new Date(`${d}T12:00:00Z`), subtotal: 20_000, discount: 0, deliveryFee: 0 });
const richer: LoyaltyConfig = { ...DEFAULT_CONFIG, rewardRateBp: 1_000 };

describe("simulateProgram", () => {
  it("sums what orders would earn", () => {
    const r = simulateProgram(DEFAULT_CONFIG, [[at("2026-12-03"), at("2026-12-01"), at("2026-12-02")], [at("2026-12-10")], []]);
    expect(r).toMatchObject({ guests: 2, orders: 4, eligibleMinor: 80_000, tokensIssued: 56, tokenCostMinor: 5_600, costBp: 700, boostedBp: 5_000 });
    // ×1, ×1.25, ×1.5 for the run of three days, ×1 for the single order.
    expect(r.xp).toBe(200 + 250 + 300 + 200);
    expect(r.avgMultiplierPct).toBe(Math.round((100 + 125 + 150 + 100) / 4));
    expect(r.ranks.map((x) => [x.key, x.guests])).toEqual([["rookie", 2], ["regular", 0], ["insider", 0], ["vip", 0], ["legend", 0]]);
    expect(r.medianLevel).toBe(1);
    // 750 points make 7 pieces (one stamp done), 200 make 2.
    expect(r).toMatchObject({ stampPieces: 9, stampsCompleted: 1 });
    expect(simulateProgram(richer, [[at("2026-12-01"), at("2026-12-02"), at("2026-12-03")]]).tokensIssued).toBe(60);
    expect(simulateProgram(DEFAULT_CONFIG, [])).toMatchObject({ guests: 0, orders: 0, costBp: 0, avgMultiplierPct: 100, medianLevel: 1 });
  });
});

const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let db: Db;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let programId: string;
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  db = dbHandle.db;
  const mailer = new MemoryMailer();
  const api = createApi({ db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  programId = (await programForBrand(db, seed.brandId))!;
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/loyalty`, { active: true });
});
afterAll(() => dbHandle.close());

let ref = 0;
const order = (phone: string, placedAt: string, over: Partial<OrderInput> = {}): OrderInput => ({
  source: "foodics",
  externalRef: `SIM-${++ref}`,
  branchId: seed.branchA.id,
  channel: "pickup",
  state: "completed",
  placedAt,
  subtotal: 30_000,
  discount: 0,
  deliveryFee: 0,
  total: 30_000,
  paymentType: "card",
  customer: { name: "Guest", phone },
  items: [{ name: "Wrap", quantity: 1, unitPrice: 30_000 }],
  ...over,
});

describe("POST /loyalty/simulate", () => {
  it("replays real orders, from before the program too, and saves nothing", async () => {
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    const ingest = (o: OrderInput) => ingestOrder(db, accounts.orgId, o, { kind: "integration", id: "foodics" });
    await ingest(order("01007770001", day(3)));
    await ingest(order("01007770001", day(2)));
    await ingest(order("01007770002", day(40)));
    await ingest(order("01007770002", day(20), { state: "cancelled" }));
    await ingest(order("01007770003", day(500))); // outside a year
    await ingest(order("", day(1), { customer: undefined }));

    // No settings saved yet: only the draft.
    type Sim = { trimmed: boolean; draft: { guests: number; orders: number; tokensIssued: number; costBp: number }; current: { tokensIssued: number } | null };
    const first = await accounts.owner<Sim>("POST", "/loyalty/simulate", { config: richer });
    expect(first.current).toBeNull();
    expect(first.draft).toMatchObject({ guests: 2, orders: 3, tokensIssued: 90, costBp: 1_000 });
    expect(first.trimmed).toBe(false);

    await saveConfig(db, programId, { enabled: true, config: DEFAULT_CONFIG }, { kind: "user", id: "usr_owner" });
    const second = await accounts.owner<Sim>("POST", "/loyalty/simulate", { config: richer, days: 730 });
    expect(second.draft.orders).toBe(4);
    expect(second.current!.tokensIssued).toBe(84);
    expect(second.draft.tokensIssued).toBe(120);

    expect(await status(accounts.owner("POST", "/loyalty/simulate", { config: { ...DEFAULT_CONFIG, rewardRateBp: -1 } }))).toBe(400);
    expect(await status(accounts.owner("POST", "/loyalty/simulate", { config: "nope" }))).toBe(400);
    expect(await status(accounts.owner("POST", "/loyalty/simulate", { config: richer, days: 3 }))).toBe(400);
  });
});
