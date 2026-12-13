import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { programForBrand } from "../apps/api/src/loyalty-programs";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { DEFAULT_CONFIG, XP_SCALE } from "@crumb/loyalty";
import { schema, type Db } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { reconcileMember, saveConfig } from "../apps/api/src/loyalty";
import { adjustMember, confirmRedemption, reserveReward } from "../apps/api/src/loyalty-rewards";
import { client, seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Loyalty achievements: XP-only badges unlocked by orders, streaks, levels, redemptions, branches and dishes. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let db: Db;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let programId: string;
const base = "/public/brands/seekh-mashwy";
const owner = { kind: "user" as const, id: "usr_owner" };
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);
const tx = <T>(fn: (t: Db) => Promise<T>) => db.transaction((t) => fn(t as unknown as Db));

beforeAll(async () => {
  dbHandle = await createLocalDb();
  db = dbHandle.db;
  const mailer = new MemoryMailer();
  api = createApi({ db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", signIn: { testMode: true } });
  accounts = await seedAccounts(api, db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  programId = (await programForBrand(db, seed.brandId))!;
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/loyalty`, { active: true });
  await saveConfig(db, programId, { enabled: true, config: DEFAULT_CONFIG }, owner);
});
afterAll(() => dbHandle.close());

let ref = 0;
const order = (phone: string, egp: number, at: string, over: Partial<OrderInput> = {}): OrderInput => ({
  source: "foodics",
  externalRef: `AC-${++ref}`,
  branchId: seed.branchA.id,
  channel: "pickup",
  state: "completed",
  placedAt: at,
  subtotal: egp * 100,
  discount: 0,
  deliveryFee: 0,
  total: egp * 100,
  paymentType: "card",
  customer: { name: "Guest", phone },
  items: [{ name: "Wrap", quantity: 1, unitPrice: egp * 100 }],
  ...over,
});
const ingest = (o: OrderInput) => ingestOrder(db, accounts.orgId, o, { kind: "integration", id: "foodics" });

const signIn = async (phone: string): Promise<{ me: ApiCall; customerId: string }> => {
  const guest = client(api);
  const start = await guest<{ testCode: string }>("POST", `${base}/sign-in`, { phone });
  const v = await guest<{ token: string; customer: { id: string } }>("POST", `${base}/sign-in/verify`, { phone, code: start.testCode });
  return { me: client(api, v.token), customerId: v.customer.id };
};
const member = async (customerId: string) => (await db.select().from(schema.loyaltyMembers).where(eq(schema.loyaltyMembers.customerId, customerId)))[0]!;
const unlocks = (customerId: string) => db.select().from(schema.loyaltyMemberAchievements).where(eq(schema.loyaltyMemberAchievements.customerId, customerId));

type Ach = { id: string; name: { en: string; ar: string }; rule: { kind: string; target: number }; xpReward: number; status: string; secret: boolean };
const body = (a: Ach, over: Record<string, unknown> = {}) => ({ name: a.name, description: { en: "", ar: "" }, icon: "star", rule: a.rule, xpReward: a.xpReward, secret: a.secret, status: a.status, ...over });
const make = (over: Record<string, unknown>) =>
  accounts.owner<Ach>("POST", "/loyalty/achievements", { name: { en: "Badge", ar: "شارة" }, description: { en: "", ar: "" }, icon: "star", xpReward: 0, status: "published", ...over });
let starter: Ach[] = [];
const byRule = (kind: string, target: number) => starter.find((a) => a.rule.kind === kind && a.rule.target === target)!;
const publish = (a: Ach) => accounts.owner<Ach>("PUT", `/loyalty/achievements/${a.id}`, body(a, { status: "published" }));

describe("achievements setup", () => {
  it("adds the suggested set as drafts once, and checks input", async () => {
    const first = await accounts.owner<{ added: number; achievements: Ach[] }>("POST", "/loyalty/achievements/starter");
    expect(first.added).toBe(12);
    expect(first.achievements.every((a) => a.status === "draft")).toBe(true);
    starter = first.achievements;
    expect((await accounts.owner<{ added: number }>("POST", "/loyalty/achievements/starter")).added).toBe(0);
    expect(await status(make({ rule: { kind: "nope", target: 1 } }))).toBe(400);
    expect(await status(make({ rule: { kind: "orders", target: 0 } }))).toBe(400);
    expect(await status(make({ rule: { kind: "orders", target: 1 }, xpReward: -5 }))).toBe(400);
  });

  it("unlocks nothing while everything is a draft", async () => {
    const { customerId } = await signIn("01005560001");
    await ingest(order("01005560001", 200, new Date().toISOString()));
    expect(await unlocks(customerId)).toHaveLength(0);
  });
});

describe("unlocking", () => {
  it("gives XP for an unlock, and that XP can reach a level that unlocks another", async () => {
    await publish(byRule("orders", 1));
    const level2 = await make({ name: { en: "Level 2", ar: "المستوى 2" }, rule: { kind: "level", target: 2 }, xpReward: 10 });
    const { me, customerId } = await signIn("01005560002");
    await ingest(order("01005560002", 470, new Date().toISOString()));
    // 470 XP from the order, +50 for First order = 520, which is level 2 (500), +10 more.
    const got = await unlocks(customerId);
    expect(got.map((g) => g.achievementId).sort()).toEqual([byRule("orders", 1).id, level2.id].sort());
    expect(Math.floor((await member(customerId)).xpMilli / XP_SCALE)).toBe(530);
    const bonus = await db.select().from(schema.loyaltyXpLedger).where(and(eq(schema.loyaltyXpLedger.customerId, customerId), eq(schema.loyaltyXpLedger.kind, "bonus")));
    expect(bonus.map((b) => b.xpMilli / XP_SCALE).sort()).toEqual([10, 50]);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
    // A second order unlocks nothing twice.
    await ingest(order("01005560002", 200, new Date().toISOString()));
    expect(await unlocks(customerId)).toHaveLength(2);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);

    const shown = await me<{ achievements: { id: string; unlockedAt: string | null; seen: boolean | null; progress: number }[] }>("GET", `${base}/me/loyalty/achievements`);
    expect(shown.achievements.find((a) => a.id === level2.id)).toMatchObject({ seen: false });
    expect(shown.achievements.find((a) => a.id === level2.id)!.unlockedAt).not.toBeNull();
    await me("POST", `${base}/me/loyalty/achievements/seen`, { ids: [level2.id] });
    const again = await me<{ achievements: { id: string; seen: boolean | null }[] }>("GET", `${base}/me/loyalty/achievements`);
    expect(again.achievements.find((a) => a.id === level2.id)!.seen).toBe(true);
    expect(again.achievements.find((a) => a.id === byRule("orders", 1).id)!.seen).toBe(false);
  });

  it("keeps an unlock and its XP when the order is later cancelled", async () => {
    const { customerId } = await signIn("01005560003");
    const o = order("01005560003", 200, new Date().toISOString());
    await ingest(o);
    expect((await unlocks(customerId)).map((u) => u.achievementId)).toContain(byRule("orders", 1).id);
    await ingest({ ...o, state: "cancelled" });
    expect((await unlocks(customerId)).map((u) => u.achievementId)).toContain(byRule("orders", 1).id);
    expect(Math.floor((await member(customerId)).xpMilli / XP_SCALE)).toBe(50);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
  });

  it("shows progress, hides secret ones until unlocked, and leaves drafts and ended ones out", async () => {
    const secret = await make({ name: { en: "Night owl", ar: "سهران" }, rule: { kind: "orders", target: 3 }, xpReward: 5, secret: true });
    const ended = await make({ name: { en: "Old", ar: "قديم" }, rule: { kind: "orders", target: 2 }, endsAt: "2026-01-01T00:00:00Z" });
    const { me } = await signIn("01005560004");
    await ingest(order("01005560004", 160, new Date().toISOString()));
    const list = async () => (await me<{ achievements: { id: string; progress: number; target: number }[] }>("GET", `${base}/me/loyalty/achievements`)).achievements;
    let ids = (await list()).map((a) => a.id);
    expect(ids).not.toContain(secret.id);
    expect(ids).not.toContain(ended.id);
    expect(ids).not.toContain(byRule("orders", 10).id); // still a draft
    await publish(byRule("orders", 10));
    expect((await list()).find((a) => a.id === byRule("orders", 10).id)).toMatchObject({ progress: 1, target: 10 });
    await ingest(order("01005560004", 160, new Date().toISOString()));
    await ingest(order("01005560004", 160, new Date().toISOString()));
    ids = (await list()).map((a) => a.id);
    expect(ids).toContain(secret.id);
    expect(ids).not.toContain(ended.id);
  });

  it("unlocks a streak badge on the seventh day in a row", async () => {
    await publish(byRule("streak", 7));
    const { customerId } = await signIn("01005560005");
    for (let d = 1; d <= 7; d++) {
      await ingest(order("01005560005", 150, `2026-11-${String(d).padStart(2, "0")}T10:00:00Z`));
      const has = (await unlocks(customerId)).some((u) => u.achievementId === byRule("streak", 7).id);
      expect(has).toBe(d === 7);
    }
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
  });

  it("unlocks the first-reward badge when a redemption is confirmed", async () => {
    await publish(byRule("redemptions", 1));
    const { customerId } = await signIn("01005560006");
    await ingest(order("01005560006", 200, new Date().toISOString()));
    await tx((t) => adjustMember(t, programId, customerId, { tokens: 50, xp: 0, reason: "goodwill", note: "Test" }, owner));
    const r = await accounts.owner<{ id: string }>("POST", "/loyalty/rewards", { kind: "discount", name: { en: "EGP 30 off", ar: "خصم 30" }, description: { en: "", ar: "" }, tokens: 30, valueMinor: 3000, costMinor: 3000, status: "published" });
    const held = await tx((t) => reserveReward(t, programId, customerId, r.id, "ach-redeem-0001"));
    expect((await unlocks(customerId)).some((u) => u.achievementId === byRule("redemptions", 1).id)).toBe(false);
    await tx((t) => confirmRedemption(t, programId, held.id, {}));
    expect((await unlocks(customerId)).some((u) => u.achievementId === byRule("redemptions", 1).id)).toBe(true);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
  });

  it("counts different dishes and branches", async () => {
    const dishes = await make({ name: { en: "Two dishes", ar: "صنفين" }, rule: { kind: "dishes", target: 2 } });
    const branches = await make({ name: { en: "Two branches", ar: "فرعين" }, rule: { kind: "branches", target: 2 } });
    const products = await db.select({ id: schema.products.id }).from(schema.products).limit(2);
    expect(products).toHaveLength(2);
    const { customerId } = await signIn("01005560007");
    const item = (id: string) => ({ name: "Dish", quantity: 1, unitPrice: 10_000, itemId: id });
    await ingest(order("01005560007", 100, new Date().toISOString(), { items: [item(products[0]!.id), item(products[0]!.id)] }));
    let got = (await unlocks(customerId)).map((u) => u.achievementId);
    expect(got).not.toContain(dishes.id);
    expect(got).not.toContain(branches.id);
    await ingest(order("01005560007", 100, new Date().toISOString(), { branchId: seed.branchB.id, items: [item(products[1]!.id)] }));
    got = (await unlocks(customerId)).map((u) => u.achievementId);
    expect(got).toContain(dishes.id);
    expect(got).toContain(branches.id);
  });

  it("does nothing while the program is switched off", async () => {
    await saveConfig(db, programId, { enabled: false, config: DEFAULT_CONFIG }, owner);
    const { customerId } = await signIn("01005560008");
    await ingest(order("01005560008", 200, new Date().toISOString()));
    expect(await unlocks(customerId)).toHaveLength(0);
    await saveConfig(db, programId, { enabled: true, config: DEFAULT_CONFIG }, owner);
  });
});
