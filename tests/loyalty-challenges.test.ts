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
import { periodOf } from "../apps/api/src/loyalty-challenges";
import { client, seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Loyalty challenges: time-boxed, multi-step goals that give XP once per guest and run. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let db: Db;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let programId: string;
let section: { id: string; productId: string };
let otherProduct: string;
const base = "/public/brands/seekh-mashwy";
const owner = { kind: "user" as const, id: "usr_owner" };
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
  await saveConfig(db, programId, { enabled: true, config: DEFAULT_CONFIG }, owner);
  const [p] = await db.select({ id: schema.placements.categoryId, productId: schema.placements.productId }).from(schema.placements).limit(1);
  section = p!;
  const inSection = (await db.select({ id: schema.placements.productId }).from(schema.placements).where(eq(schema.placements.categoryId, section.id))).map((r) => r.id);
  const [other] = await db.select({ id: schema.products.id }).from(schema.products);
  const all = await db.select({ id: schema.products.id }).from(schema.products);
  otherProduct = all.find((x) => !inSection.includes(x.id))?.id ?? other!.id;
});
afterAll(() => dbHandle.close());

let ref = 0;
const item = (id: string, quantity = 1) => ({ name: "Dish", quantity, unitPrice: 10_000, itemId: id });
const order = (phone: string, egp: number, at: string, over: Partial<OrderInput> = {}): OrderInput => ({
  source: "foodics",
  externalRef: `CH-${++ref}`,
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
const done = (customerId: string, challengeId: string) =>
  db.select().from(schema.loyaltyMemberChallenges).where(and(eq(schema.loyaltyMemberChallenges.customerId, customerId), eq(schema.loyaltyMemberChallenges.challengeId, challengeId)));
type Ch = { id: string; status: string };
const make = (over: Record<string, unknown>) =>
  accounts.owner<Ch>("POST", "/loyalty/challenges", { name: { en: "Challenge", ar: "تحدي" }, description: { en: "", ar: "" }, steps: [{ kind: "orders", target: 1 }], xpReward: 0, status: "published", ...over });
const day = (d: string, hour = 10) => `${d}T${String(hour).padStart(2, "0")}:00:00Z`;

describe("periods", () => {
  it("runs weeks Saturday to Friday and months by calendar", () => {
    expect(periodOf("once", "2026-12-15")).toEqual({ key: "all", from: null, to: null });
    expect(periodOf("week", "2026-12-12")).toEqual({ key: "2026-12-12", from: "2026-12-12", to: "2026-12-18" });
    expect(periodOf("week", "2026-12-18")).toEqual({ key: "2026-12-12", from: "2026-12-12", to: "2026-12-18" });
    expect(periodOf("week", "2026-12-19").key).toBe("2026-12-19");
    expect(periodOf("month", "2026-02-14")).toEqual({ key: "2026-02-01", from: "2026-02-01", to: "2026-02-28" });
    expect(periodOf("month", "2026-12-31").to).toBe("2026-12-31");
  });
});

describe("challenges", () => {
  it("checks what owners type", async () => {
    expect(await status(make({ steps: [] }))).toBe(400);
    expect(await status(make({ steps: [{ kind: "nope", target: 1 }] }))).toBe(400);
    expect(await status(make({ steps: [{ kind: "category", target: 1 }] }))).toBe(400);
    expect(await status(make({ steps: [{ kind: "category", target: 1, categoryId: "cat_elsewhere" }] }))).toBe(400);
    expect(await status(make({ branchIds: ["br_elsewhere"] }))).toBe(400);
    expect(await status(make({ period: "daily" }))).toBe(400);
    expect(await status(make({ startsAt: "2026-12-10T00:00:00Z", endsAt: "2026-12-01T00:00:00Z" }))).toBe(400);
    const draft = await make({ status: "draft" });
    const listed = await accounts.owner<{ challenges: Ch[] }>("GET", "/loyalty/challenges");
    expect(listed.challenges.map((c) => c.id)).toContain(draft.id);
    const edited = await accounts.owner<Ch>("PUT", `/loyalty/challenges/${draft.id}`, { name: { en: "Archived", ar: "مؤرشف" }, steps: [{ kind: "orders", target: 1 }], status: "archived" });
    expect(edited.status).toBe("archived");
  });

  it("completes when every step is reached in its dates, once, with XP", async () => {
    const c = await make({
      name: { en: "Two orders and a side", ar: "طلبين وطبق جانبي" },
      steps: [{ kind: "orders", target: 2 }, { kind: "category", target: 1, categoryId: section.id }],
      xpReward: 100,
      startsAt: "2026-11-01T00:00:00+02:00",
      endsAt: "2026-12-01T00:00:00+02:00",
    });
    const { customerId } = await signIn("01005570001");
    await ingest(order("01005570001", 200, day("2026-10-30"), { items: [item(section.productId)] })); // before it starts
    await ingest(order("01005570001", 200, day("2026-11-03"), { items: [item(otherProduct)] }));
    expect(await done(customerId, c.id)).toHaveLength(0);
    await ingest(order("01005570001", 200, day("2026-11-04"), { items: [item(otherProduct)] }));
    expect(await done(customerId, c.id)).toHaveLength(0); // two orders, but nothing from the section
    await ingest(order("01005570001", 200, day("2026-11-05"), { items: [item(section.productId, 2)] }));
    const rows = await done(customerId, c.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ period: "all", xpAwarded: 100 });
    await ingest(order("01005570001", 200, day("2026-11-06"), { items: [item(section.productId)] }));
    expect(await done(customerId, c.id)).toHaveLength(1);
    const bonus = await db.select().from(schema.loyaltyXpLedger).where(and(eq(schema.loyaltyXpLedger.customerId, customerId), eq(schema.loyaltyXpLedger.kind, "bonus")));
    expect(bonus.filter((b) => b.reason?.startsWith("Challenge")).map((b) => b.xpMilli / XP_SCALE)).toEqual([100]);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
  });

  it("starts weekly challenges over each Saturday and counts only their branches", async () => {
    const c = await make({ name: { en: "Three this week", ar: "تلاتة الأسبوع ده" }, steps: [{ kind: "orders", target: 3 }], period: "week", branchIds: [seed.branchA.id], xpReward: 30 });
    const { customerId } = await signIn("01005570002");
    // Thursday and Friday of one week, Saturday of the next: never three in one week.
    await ingest(order("01005570002", 100, day("2026-12-03")));
    await ingest(order("01005570002", 100, day("2026-12-04")));
    await ingest(order("01005570002", 100, day("2026-12-05")));
    expect(await done(customerId, c.id)).toHaveLength(0);
    // Two at the other branch don't count.
    await ingest(order("01005570002", 100, day("2026-12-06"), { branchId: seed.branchB.id }));
    await ingest(order("01005570002", 100, day("2026-12-07"), { branchId: seed.branchB.id }));
    expect(await done(customerId, c.id)).toHaveLength(0);
    await ingest(order("01005570002", 100, day("2026-12-08")));
    await ingest(order("01005570002", 100, day("2026-12-09")));
    expect((await done(customerId, c.id)).map((r) => r.period)).toEqual(["2026-12-05"]);
    for (const d of ["2026-12-12", "2026-12-13", "2026-12-14"]) await ingest(order("01005570002", 100, day(d)));
    expect((await done(customerId, c.id)).map((r) => r.period).sort()).toEqual(["2026-12-05", "2026-12-12"]);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
  });

  it("leaves out guests below the level it needs", async () => {
    const c = await make({ name: { en: "Insiders only", ar: "للمميزين" }, minLevel: 21, xpReward: 10 });
    const { me, customerId } = await signIn("01005570003");
    await ingest(order("01005570003", 200, new Date().toISOString()));
    expect(await done(customerId, c.id)).toHaveLength(0);
    const shown = await me<{ challenges: { id: string }[] }>("GET", `${base}/me/loyalty/challenges`);
    expect(shown.challenges.map((x) => x.id)).not.toContain(c.id);
  });

  it("shows guests their progress in the current run, and marks completions seen", async () => {
    const c = await make({ name: { en: "Spend 500 this month", ar: "اصرف 500 الشهر ده" }, steps: [{ kind: "spend", target: 50_000 }, { kind: "dishes", target: 2 }], period: "month", xpReward: 40 });
    const sec = await make({ name: { en: "Try the section", ar: "جرّب القسم" }, steps: [{ kind: "category", target: 99, categoryId: section.id }] });
    const { me } = await signIn("01005570004");
    const products = await db.select({ id: schema.products.id }).from(schema.products).limit(2);
    await ingest(order("01005570004", 300, new Date().toISOString(), { items: [item(products[0]!.id)] }));
    type Shown = { id: string; steps: { kind: string; target: number; progress: number }[]; completedAt: string | null; seen: boolean | null; endsOn: string | null };
    let mine = (await me<{ challenges: Shown[] }>("GET", `${base}/me/loyalty/challenges`)).challenges.find((x) => x.id === c.id)!;
    expect(mine.steps).toEqual([expect.objectContaining({ kind: "spend", target: 50_000, progress: 30_000 }), expect.objectContaining({ kind: "dishes", target: 2, progress: 1 })]);
    expect(mine.completedAt).toBeNull();
    const named = (await me<{ challenges: (Shown & { steps: { category: { en: string; ar: string } | null }[] })[] }>("GET", `${base}/me/loyalty/challenges`)).challenges.find((x) => x.id === sec.id)!;
    expect(named.steps[0]!.category).toEqual({ en: expect.any(String), ar: expect.any(String) });
    expect(mine.endsOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await ingest(order("01005570004", 250, new Date().toISOString(), { items: [item(products[1]!.id)] }));
    mine = (await me<{ challenges: Shown[] }>("GET", `${base}/me/loyalty/challenges`)).challenges.find((x) => x.id === c.id)!;
    expect(mine.completedAt).not.toBeNull();
    expect(mine.seen).toBe(false);
    await me("POST", `${base}/me/loyalty/challenges/seen`, { ids: [c.id] });
    mine = (await me<{ challenges: Shown[] }>("GET", `${base}/me/loyalty/challenges`)).challenges.find((x) => x.id === c.id)!;
    expect(mine.seen).toBe(true);
  });

  it("keeps a completion when the order is later cancelled", async () => {
    const c = await make({ name: { en: "One big order", ar: "طلب كبير" }, steps: [{ kind: "spend", target: 80_000 }], xpReward: 60 });
    const { customerId } = await signIn("01005570005");
    const o = order("01005570005", 900, new Date().toISOString());
    await ingest(o);
    expect(await done(customerId, c.id)).toHaveLength(1);
    await ingest({ ...o, state: "cancelled" });
    expect(await done(customerId, c.id)).toHaveLength(1);
    expect((await reconcileMember(db, programId, customerId)).ok).toBe(true);
  });
});
