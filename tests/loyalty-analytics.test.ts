import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { programForBrand } from "../apps/api/src/loyalty-programs";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG } from "@crumb/loyalty";
import type { Db } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { saveConfig } from "../apps/api/src/loyalty";
import { client, seedAccounts, seedSeekhMashwy } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Loyalty analytics: reach, what the program gave and what came back, read from the ledgers. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let db: Db;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let programId: string;
const base = "/public/brands/seekh-mashwy";
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  db = dbHandle.db;
  const mailer = new MemoryMailer();
  api = createApi({ db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", signIn: { testMode: true } });
  accounts = await seedAccounts(api, db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  programId = (await programForBrand(db, seed.brandId))!;
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/loyalty`, { active: true });
  await saveConfig(db, programId, { enabled: true, config: DEFAULT_CONFIG }, { kind: "user", id: "usr_owner" });
});
afterAll(() => dbHandle.close());

let ref = 0;
const order = (phone: string | null, egp: number, daysAgo: number): OrderInput => ({
  source: "foodics",
  externalRef: `AN-${++ref}`,
  branchId: seed.branchA.id,
  channel: "pickup",
  state: "completed",
  placedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
  subtotal: egp * 100,
  discount: 0,
  deliveryFee: 0,
  total: egp * 100,
  paymentType: "card",
  ...(phone ? { customer: { name: "Guest", phone } } : {}),
  items: [{ name: "Wrap", quantity: 1, unitPrice: egp * 100 }],
});
const ingest = (o: OrderInput) => ingestOrder(db, accounts.orgId, o, { kind: "integration", id: "foodics" });

type Analytics = {
  enabled: boolean;
  guests: { members: number; joined: number; active: number; repeat: number; onStreak: number; ranks: { key: string; guests: number }[] };
  orders: { loyalty: number; all: number; withGuest: number; eligibleMinor: number; boosted: number };
  xp: { orders: number; bonus: number };
  tokens: { issued: number; spent: number; expired: number; outstanding: number; outstandingMinor: number };
  redemptions: { count: number; guests: number; valueMinor: number; top: { name: { en: string }; count: number; tokens: number }[] };
};

describe("GET /loyalty/analytics", () => {
  it("counts reach, tokens given and spent, and what is still in wallets", async () => {
    // A: three days in a row (a streak), B: one order, C: an order two months ago, and one without a guest.
    await ingest(order("01009990001", 500, 3));
    await ingest(order("01009990001", 500, 2));
    await ingest(order("01009990001", 500, 1));
    await ingest(order("01009990002", 200, 5));
    await ingest(order("01009990003", 100, 60));
    await ingest(order(null, 300, 4));

    // A takes a 50-token reward, confirmed at the till.
    const guest = client(api);
    const start = await guest<{ testCode: string }>("POST", `${base}/sign-in`, { phone: "01009990001" });
    const v = await guest<{ token: string }>("POST", `${base}/sign-in/verify`, { phone: "01009990001", code: start.testCode });
    const reward = await accounts.owner<{ id: string }>("POST", "/loyalty/rewards", { kind: "discount", name: { en: "EGP 50 off", ar: "خصم 50 ج.م" }, description: { en: "", ar: "" }, tokens: 50, valueMinor: 5_000, costMinor: 5_000, status: "published" });
    const held = await client(api, v.token)<{ redemption: { id: string } }>("POST", `${base}/me/loyalty/redemptions`, { rewardId: reward.id, idempotencyKey: "analytics-0001" });
    await accounts.owner("POST", `/loyalty/redemptions/${held.redemption.id}/confirm`, {});

    const month = await accounts.owner<Analytics>("GET", "/loyalty/analytics?days=30");
    expect(month.enabled).toBe(true);
    expect(month.guests).toMatchObject({ members: 3, joined: 3, active: 2, repeat: 1, onStreak: 1 });
    expect(month.guests.ranks.find((r) => r.key === "rookie")!.guests).toBe(3);
    expect(month.orders).toMatchObject({ loyalty: 4, all: 5, withGuest: 4, eligibleMinor: 170_000, boosted: 2 });
    expect(month.xp.orders).toBe(500 + 625 + 750 + 200 + 100);
    // 7% back: A 105, B 14, C 7 (released now, when it was processed).
    expect(month.tokens).toMatchObject({ issued: 126, spent: 50, expired: 0, outstanding: 76, outstandingMinor: 7_600 });
    expect(month.redemptions).toMatchObject({ count: 1, guests: 1, valueMinor: 5_000 });
    expect(month.redemptions.top[0]).toMatchObject({ name: { en: "EGP 50 off" }, count: 1, tokens: 50 });

    const quarter = await accounts.owner<Analytics>("GET", "/loyalty/analytics?days=90");
    expect(quarter.orders.loyalty).toBe(5);
    expect(quarter.guests.active).toBe(3);

    expect(await status(accounts.owner("GET", "/loyalty/analytics?days=12"))).toBe(400);
  });
});
