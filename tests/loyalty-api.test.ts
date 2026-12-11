import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { DEFAULT_CONFIG } from "@crumb/loyalty";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder } from "../apps/api/src/orders";
import { client, seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Loyalty's API: the program's config versions for staff, and the guest summary for the app and staff. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
const base = "/public/brands/seekh-mashwy";
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

type Summary = {
  currency?: string;
  enabled: boolean;
  level: { level: number; xp: number; nextXp: number | null };
  rank: { key: string; name: { en: string; ar: string }; next: { key: string } | null };
  tokens: { available: number; pendingMinor: number; progressMinor: number | null; nextDropTokens: number | null; expiring: { tokens: number } | null };
  streak: { days: number; today: boolean; activePct: number; qualifyingMinor: number };
  history: { orderRef: string; xp: number; tokens: number; multiplierPct: number }[];
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", signIn: { testMode: true } });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
});
afterAll(() => dbHandle.close());

/** Signs a guest in on the brand's app and returns their API client and customer id. */
const signIn = async (phone: string): Promise<{ me: ApiCall; customerId: string }> => {
  const guest = client(api);
  const start = await guest<{ testCode: string }>("POST", `${base}/sign-in`, { phone });
  const v = await guest<{ token: string; customer: { id: string } }>("POST", `${base}/sign-in/verify`, { phone, code: start.testCode });
  return { me: client(api, v.token), customerId: v.customer.id };
};

describe("loyalty config", () => {
  it("is hidden until Crumb Loyalty is switched on for the organization", async () => {
    // Owners only get loyalty.manage once the module is on.
    expect(await status(accounts.owner("GET", "/loyalty/config"))).toBe(403);
    const { me } = await signIn("01001112222");
    expect(await status(me("GET", `${base}/me/loyalty`))).toBe(404);
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/loyalty`, { active: true });
    const got = await accounts.owner<{ current: unknown; defaults: typeof DEFAULT_CONFIG; history: unknown[] }>("GET", "/loyalty/config");
    expect(got.current).toBeNull();
    expect(got.defaults.rewardRateBp).toBe(700);
    expect(got.history).toEqual([]);
  });

  it("saves numbered versions, refuses broken settings and writes the audit log", async () => {
    expect(await status(accounts.owner("PUT", "/loyalty/config", { enabled: "yes" }))).toBe(400);
    expect(await status(accounts.owner("PUT", "/loyalty/config", { enabled: true, config: { ...DEFAULT_CONFIG, levelThresholds: [0, 10, 5] } }))).toBe(400);
    expect(await status(accounts.owner("PUT", "/loyalty/config", { enabled: true, config: { nonsense: 1 } }))).toBe(400);
    const v1 = await accounts.owner<{ current: { version: number; enabled: boolean } }>("PUT", "/loyalty/config", { enabled: false, note: "Draft" });
    expect(v1.current).toMatchObject({ version: 1, enabled: false });
    const v2 = await accounts.owner<{ current: { version: number; enabled: boolean; config: typeof DEFAULT_CONFIG } }>("PUT", "/loyalty/config", { enabled: true, note: "Launch" });
    expect(v2.current).toMatchObject({ version: 2, enabled: true });
    expect(v2.current.config).toEqual(DEFAULT_CONFIG);
    const got = await accounts.owner<{ current: { version: number }; history: { version: number; note: string; actorKind: string }[] }>("GET", "/loyalty/config");
    expect(got.current.version).toBe(2);
    expect(got.history.map((h) => [h.version, h.note, h.actorKind])).toEqual([
      [2, "Launch", "user"],
      [1, "Draft", "user"],
    ]);
    const log = await dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.entity, "loyalty_config"), eq(schema.auditLog.organizationId, accounts.orgId)));
    expect(log).toHaveLength(2);
  });
});

describe("guest summary", () => {
  it("shows the guest's XP, level, rank, tokens and streak after a completed order", async () => {
    const { me, customerId } = await signIn("01003334444");
    const empty = await me<Summary>("GET", `${base}/me/loyalty`);
    expect(empty).toMatchObject({ currency: "EGP", enabled: true, level: { level: 1, xp: 0 }, rank: { key: "rookie" }, tokens: { available: 0 }, streak: { days: 0 } });

    await ingestOrder(dbHandle.db, accounts.orgId, {
      source: "foodics",
      externalRef: "LOY-API-1",
      branchId: seed.branchA.id,
      channel: "pickup",
      state: "completed",
      placedAt: new Date().toISOString(),
      subtotal: 54_000,
      discount: 0,
      deliveryFee: 0,
      total: 54_000,
      paymentType: "card",
      customer: { name: "Guest", phone: "+201003334444" },
      items: [{ name: "Wrap", quantity: 1, unitPrice: 54_000 }],
    }, { kind: "integration", id: "foodics" });

    const s = await me<Summary>("GET", `${base}/me/loyalty`);
    expect(s.level.xp).toBe(540);
    expect(s.tokens).toMatchObject({ available: 35, pendingMinor: 280, progressMinor: 4_000, nextDropTokens: 7, expiring: { tokens: 35 } });
    expect(s.streak).toMatchObject({ days: 1, today: true, qualifyingMinor: 15_000 });
    expect(s.history).toEqual([expect.objectContaining({ orderRef: "LOY-API-1", xp: 540, tokens: 35, multiplierPct: 100 })]);

    const staff = await accounts.owner<Summary>("GET", `/customers/${customerId}/loyalty`);
    expect(staff.level.xp).toBe(540);
    expect(staff.currency).toBeUndefined();
  });

  it("needs the guest signed in, and staff only see their own organization's customers", async () => {
    expect(await status(client(api)("GET", `${base}/me/loyalty`))).toBe(401);
    expect(await status(accounts.owner("GET", "/customers/cus_nope/loyalty"))).toBe(404);
  });
});
