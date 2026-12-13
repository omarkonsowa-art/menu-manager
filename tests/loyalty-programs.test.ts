import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { DEFAULT_CONFIG } from "@crumb/loyalty";
import { schema, type Db } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { activeConfig, reconcileMember, saveConfig } from "../apps/api/src/loyalty";
import { orgPrograms, programForBrand } from "../apps/api/src/loyalty-programs";
import { client, seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Each brand runs its own loyalty program: settings, rewards and balances never mix (Omar, Dec 2026). */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let db: Db;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let second: { brandId: string; branchId: string };
let programA: string;
let programB: string;
const owner = { kind: "user" as const, id: "usr_owner" };
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  db = dbHandle.db;
  const mailer = new MemoryMailer();
  api = createApi({ db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", signIn: { testMode: true } });
  accounts = await seedAccounts(api, db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  const brand = await accounts.owner<{ id: string }>("POST", "/brands", { slug: "second-grill", nameEn: "Second Grill", nameAr: "المشوي الثاني" });
  const branch = await accounts.owner<{ id: string }>("POST", `/brands/${brand.id}/branches`, { slug: "second-a", nameEn: "Second A", nameAr: "الثاني أ" });
  second = { brandId: brand.id, branchId: branch.id };
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/loyalty`, { active: true });
  programA = (await programForBrand(db, seed.brandId))!;
  programB = (await programForBrand(db, second.brandId))!;
});
afterAll(() => dbHandle.close());

let ref = 0;
const order = (branchId: string, phone: string, egp: number): OrderInput => ({
  source: "foodics",
  externalRef: `PG-${++ref}`,
  branchId,
  channel: "pickup",
  state: "completed",
  placedAt: `2026-12-${String(1 + (ref % 20)).padStart(2, "0")}T18:00:00Z`,
  subtotal: egp * 100,
  discount: 0,
  deliveryFee: 0,
  total: egp * 100,
  paymentType: "card",
  customer: { name: "Guest", phone },
  items: [{ name: "Wrap", quantity: 1, unitPrice: egp * 100 }],
});
const ingest = (o: OrderInput) => ingestOrder(db, accounts.orgId, o, { kind: "integration", id: "foodics" });
const members = (customerId: string) => db.select().from(schema.loyaltyMembers).where(eq(schema.loyaltyMembers.customerId, customerId));
const signIn = async (slug: string, phone: string): Promise<ApiCall> => {
  const guest = client(api);
  const start = await guest<{ testCode: string }>("POST", `/public/brands/${slug}/sign-in`, { phone });
  const v = await guest<{ token: string }>("POST", `/public/brands/${slug}/sign-in/verify`, { phone, code: start.testCode });
  return client(api, v.token);
};

describe("one program per brand", () => {
  it("gives every brand its own program, made once", async () => {
    expect(programA).not.toBe(programB);
    expect(await programForBrand(db, seed.brandId)).toBe(programA);
    const list = await orgPrograms(db, accounts.orgId);
    expect(list.map((p) => p.brandIds)).toEqual([[seed.brandId], [second.brandId]]);
    expect(list[1]!.name).toBe("Second Grill");
    const shown = await accounts.owner<{ programs: { id: string; brands: { nameEn: string }[] }[] }>("GET", "/loyalty/programs");
    expect(shown.programs.map((p) => p.brands.map((b) => b.nameEn))).toEqual([["Seekh Mashwy"], ["Second Grill"]]);
  });

  it("keeps settings apart: ?brand picks the program, no brand means the first one", async () => {
    await accounts.owner("PUT", `/loyalty/config?brand=${second.brandId}`, { enabled: true, config: { ...DEFAULT_CONFIG, rewardRateBp: 1_000 } });
    expect((await activeConfig(db, programB))!.config.rewardRateBp).toBe(1_000);
    expect(await activeConfig(db, programA)).toBeNull();
    const first = await accounts.owner<{ program: string; current: unknown }>("GET", "/loyalty/config");
    expect(first).toMatchObject({ program: programA, current: null });
    expect((await accounts.owner<{ program: string }>("GET", `/loyalty/config?program=${programB}`)).program).toBe(programB);
    expect((await accounts.owner<{ program: string }>("GET", `/loyalty/config?branch=${second.branchId}`)).program).toBe(programB);
    expect(await status(accounts.owner("GET", "/loyalty/config?program=lpg_nope"))).toBe(404);
  });

  it("earns only in the brand where the guest ordered", async () => {
    await saveConfig(db, programA, { enabled: true, config: DEFAULT_CONFIG }, owner);
    const a = await ingest(order(seed.branchA.id, "01055500001", 200));
    const b = await ingest(order(second.branchId, "01055500001", 200));
    const customerId = (await db.select().from(schema.coreOrders).where(eq(schema.coreOrders.id, a.orderId)))[0]!.customerId!;
    const rows = await members(customerId);
    expect(rows.map((m) => m.programId).sort()).toEqual([programA, programB].sort());
    const tokens = Object.fromEntries(rows.map((m) => [m.programId, m.tokens]));
    // EGP 200 is two EGP 100 milestones: 7% back in A, 10% in B.
    expect(tokens[programA]).toBe(14);
    expect(tokens[programB]).toBe(20);
    const rec = await db.select().from(schema.loyaltyOrders).where(eq(schema.loyaltyOrders.orderId, b.orderId));
    expect(rec[0]!.programId).toBe(programB);
    expect((await reconcileMember(db, programA, customerId)).ok).toBe(true);
    expect((await reconcileMember(db, programB, customerId)).ok).toBe(true);
  });

  it("shows each brand's app only its own balance and rewards", async () => {
    const reward = await accounts.owner<{ id: string }>("POST", `/loyalty/rewards?brand=${second.brandId}`, { kind: "discount", name: { en: "EGP 10 off", ar: "خصم" }, description: { en: "", ar: "" }, tokens: 10, valueMinor: 1_000, costMinor: 1_000, status: "published" });
    // One sign-in per organization: the same guest opens both brands' apps.
    const inA = await signIn("seekh-mashwy", "01055500001");
    const inB = inA;
    expect((await inA<{ tokens: { available: number } }>("GET", "/public/brands/seekh-mashwy/me/loyalty")).tokens.available).toBe(14);
    expect((await inB<{ tokens: { available: number } }>("GET", "/public/brands/second-grill/me/loyalty")).tokens.available).toBe(20);
    expect((await inA<{ rewards: unknown[] }>("GET", "/public/brands/seekh-mashwy/me/loyalty/rewards")).rewards).toHaveLength(0);
    expect((await inB<{ rewards: { id: string }[] }>("GET", "/public/brands/second-grill/me/loyalty/rewards")).rewards.map((r) => r.id)).toEqual([reward.id]);
    // A reward of brand B can't be taken from brand A's app.
    expect(await status(inA("POST", "/public/brands/seekh-mashwy/me/loyalty/redemptions", { rewardId: reward.id, idempotencyKey: "cross-brand-1" }))).toBe(404);
    const held = await inB<{ redemption: { id: string; code: string } }>("POST", "/public/brands/second-grill/me/loyalty/redemptions", { rewardId: reward.id, idempotencyKey: "own-brand-01" });
    // The till finds it by code without being told the brand.
    const found = await accounts.owner<{ redemption: { id: string; programId: string } }>("GET", `/loyalty/redemptions/by-code/${held.redemption.code}`);
    expect(found.redemption).toMatchObject({ id: held.redemption.id, programId: programB });
    const confirmed = await accounts.owner<{ redemption: { state: string } }>("POST", `/loyalty/redemptions/${held.redemption.id}/confirm`, {});
    expect(confirmed.redemption.state).toBe("confirmed");
  });

  it("records which brands each program holds", async () => {
    const before = await db.select().from(schema.loyaltyPrograms).where(eq(schema.loyaltyPrograms.organizationId, accounts.orgId));
    expect(before).toHaveLength(2);
    const links = await db.select().from(schema.loyaltyProgramBrands).where(and(eq(schema.loyaltyProgramBrands.programId, programB)));
    expect(links.map((l) => l.brandId)).toEqual([second.brandId]);
  });
});
