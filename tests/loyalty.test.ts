import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { newId } from "@crumb/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { balanceOf, expiryOf, localDay, multiplierPct, pointsFor, streakNow } from "../apps/api/src/loyalty";
import { client, seedAccounts, seedSeekhMashwy } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Loyalty: points earned on delivered or completed orders, given back on cancellation. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let driverId: string;
const pos = { kind: "integration" as const, id: "foodics" };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", signIn: { testMode: true } });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
  const staffId = newId("staff");
  await dbHandle.db.insert(schema.coreStaff).values({ id: staffId, organizationId: accounts.orgId, name: "Ahmed" });
  driverId = (await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", { staffId, homeBranchId: seed.branchA.id })).id;
  await accounts.owner("POST", `/dispatch/drivers/${driverId}/shifts`, { branchId: seed.branchA.id });
});
afterAll(() => dbHandle.close());

let ref = 0;
/** A card-paid order at branch A: 125.50 of food, 10 off, 15 delivery. */
const order = (over: Partial<OrderInput> = {}): OrderInput => ({
  source: "foodics",
  externalRef: `LOY-${++ref}`,
  branchId: seed.branchA.id,
  channel: "delivery",
  state: "accepted",
  placedAt: "2026-12-10T19:00:00Z",
  subtotal: 12550,
  discount: 1000,
  deliveryFee: 1500,
  total: 13050,
  paymentType: "card",
  customer: { name: "Mona", phone: "0100 555 1234" },
  address: { text: "Roushdy" },
  items: [{ name: "Filetto", quantity: 1, unitPrice: 12550 }],
  ...over,
});

const customerOf = async (orderId: string) => (await dbHandle.db.select().from(schema.coreOrders).where(eq(schema.coreOrders.id, orderId)))[0]!.customerId!;
const entries = (orderId: string) => dbHandle.db.select().from(schema.loyaltyEntries).where(eq(schema.loyaltyEntries.orderId, orderId));
const taskOf = async (orderId: string) => (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!;

/** Puts the order on a run with the driver, picks it up and delivers it. */
const deliver = async (orderId: string) => {
  const task = await taskOf(orderId);
  const { id: runId } = await accounts.owner<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: [task.id] });
  await accounts.owner("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: 1 });
  const picked = await accounts.owner<{ version: number }>("POST", `/dispatch/tasks/${task.id}/actions`, { action: "PICK_UP", version: (await taskOf(orderId)).version });
  await accounts.owner("POST", `/dispatch/tasks/${task.id}/actions`, { action: "COMPLETE_DELIVERY", version: picked.version });
};

describe("loyalty rules", () => {
  it("earns the rate per pound of food after discounts, never on the delivery fee, rounded down", () => {
    // 115.50 EGP x 7.493 = 865.44
    expect(pointsFor({ earnRateMilli: 7493 }, { subtotal: 12550, discount: 1000 })).toBe(865);
    expect(pointsFor({ earnRateMilli: 1000 }, { subtotal: 12550, discount: 0 })).toBe(125);
    expect(pointsFor({ earnRateMilli: 7493 }, { subtotal: 500, discount: 900 })).toBe(0);
    // With a x1.2 streak: 865.44 x 1.2 = 1038.53
    expect(pointsFor({ earnRateMilli: 7493 }, { subtotal: 12550, discount: 1000 }, 120)).toBe(1038);
  });

  it("adds a step per day in a row up to the cap, or nothing when streaks are off", () => {
    const p = { streakStepPct: 10, streakMaxPct: 150 };
    expect([1, 2, 3, 6, 30].map((d) => multiplierPct(p, d))).toEqual([100, 110, 120, 150, 150]);
    expect(multiplierPct({ streakStepPct: 0, streakMaxPct: 150 }, 5)).toBe(100);
  });

  it("reads the day in the branch's timezone", () => {
    expect(localDay(new Date("2026-12-10T22:30:00Z"), "Africa/Cairo")).toBe("2026-12-11");
    expect(localDay(new Date("2026-12-10T21:30:00Z"), "Africa/Cairo")).toBe("2026-12-10");
  });

  it("lapses points after the program's months, or never", () => {
    expect(expiryOf({ expiryMonths: 12 }, new Date("2026-12-10T19:00:00Z"))?.toISOString()).toBe("2027-12-10T19:00:00.000Z");
    expect(expiryOf({ expiryMonths: null }, new Date())).toBeNull();
  });
});

describe("earning on orders", () => {
  it("earns nothing until the organization turns its program on", async () => {
    const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, order(), pos);
    await deliver(orderId);
    expect(await entries(orderId)).toHaveLength(0);
  });

  it("credits a delivered order's points to the guest by phone, once", async () => {
    await dbHandle.db.insert(schema.loyaltyPrograms).values({ organizationId: accounts.orgId, enabled: true, earnRateMilli: 7493 });
    const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, order(), pos);
    expect(await entries(orderId)).toHaveLength(0);
    await deliver(orderId);
    const rows = await entries(orderId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "earn", points: 865, day: "2026-12-10", streakDays: 1, multiplierPct: 100, actorKind: "system" });
    expect(rows[0]!.expiresAt).not.toBeNull();
    expect(await balanceOf(dbHandle.db, await customerOf(orderId))).toBe(865);
  });

  it("earns when the order's source reports it completed, and not twice", async () => {
    const input = order({ channel: "pickup", address: null });
    const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, input, pos);
    await ingestOrder(dbHandle.db, accounts.orgId, { ...input, state: "completed" }, pos);
    await ingestOrder(dbHandle.db, accounts.orgId, { ...input, state: "completed", notes: "again" }, pos);
    expect((await entries(orderId)).map((e) => e.points)).toEqual([865]);
  });

  it("gives the points back when a completed order is cancelled", async () => {
    const input = order({ channel: "pickup", address: null, customer: { name: "Karim", phone: "01229998877" } });
    const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, { ...input, state: "completed" }, pos);
    const customerId = await customerOf(orderId);
    expect(await balanceOf(dbHandle.db, customerId)).toBe(865);
    await ingestOrder(dbHandle.db, accounts.orgId, { ...input, state: "cancelled" }, pos);
    expect((await entries(orderId)).map((e) => [e.kind, e.points]).sort()).toEqual([
      ["earn", 865],
      ["reverse", -865],
    ]);
    expect(await balanceOf(dbHandle.db, customerId)).toBe(0);
  });

  it("multiplies points for days in a row and starts again after a missed day", async () => {
    const phone = "01001112233";
    const on = async (placedAt: string) => {
      const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, order({ channel: "pickup", address: null, state: "completed", placedAt, customer: { name: "Sara", phone } }), pos);
      const [e] = await entries(orderId);
      return [e!.streakDays, e!.multiplierPct, e!.points];
    };
    expect(await on("2026-12-01T10:00:00Z")).toEqual([1, 100, 865]);
    expect(await on("2026-12-01T18:00:00Z")).toEqual([1, 100, 865]); // same day, same streak
    expect(await on("2026-12-02T10:00:00Z")).toEqual([2, 110, 951]);
    // 23:30 Cairo on the 3rd is still the 3rd there.
    expect(await on("2026-12-03T21:30:00Z")).toEqual([3, 120, 1038]);
    expect(await on("2026-12-05T10:00:00Z")).toEqual([1, 100, 865]); // missed the 4th
  });

  it("skips orders without a phone number", async () => {
    const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, order({ channel: "pickup", address: null, customer: null, state: "completed" }), pos);
    expect(await entries(orderId)).toHaveLength(0);
  });
});

describe("streak shown to the guest", () => {
  const p = { streakStepPct: 10, streakMaxPct: 150 };
  it("keeps a streak alive through today and offers the next step", () => {
    expect(streakNow(p, { day: "2026-12-10", streakDays: 3 }, "2026-12-10")).toEqual({ days: 3, today: true, nextMultiplierPct: 120 });
    expect(streakNow(p, { day: "2026-12-09", streakDays: 3 }, "2026-12-10")).toEqual({ days: 3, today: false, nextMultiplierPct: 130 });
    expect(streakNow(p, { day: "2026-12-08", streakDays: 3 }, "2026-12-10")).toEqual({ days: 0, today: false, nextMultiplierPct: 100 });
    expect(streakNow(p, null, "2026-12-10")).toEqual({ days: 0, today: false, nextMultiplierPct: 100 });
  });
});

describe("loyalty API", () => {
  const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

  it("lets Owners set the program once the organization has Crumb Loyalty", async () => {
    expect(await status(accounts.owner("GET", "/loyalty/program"))).toBe(403);
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/loyalty`, { active: true });
    const rules = await accounts.owner<Record<string, unknown>>("GET", "/loyalty/program");
    expect(rules).toMatchObject({ enabled: true, earnRateMilli: 7493 }); // set directly earlier in this file
    const after = await accounts.owner<Record<string, unknown>>("PUT", "/loyalty/program", { streakStepPct: 20, streakMaxPct: 200, expiryMonths: null });
    expect(after).toMatchObject({ enabled: true, earnRateMilli: 7493, streakStepPct: 20, streakMaxPct: 200, expiryMonths: null });
    expect(await status(accounts.owner("PUT", "/loyalty/program", { earnRateMilli: 7.493 }))).toBe(400);
    expect(await status(accounts.owner("PUT", "/loyalty/program", { streakMaxPct: 90 }))).toBe(400);
    const logged = await dbHandle.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "loyalty.program"));
    expect(logged).toHaveLength(1);
    await accounts.owner("PUT", "/loyalty/program", { streakStepPct: 10, streakMaxPct: 150, expiryMonths: 12 });
  });

  it("shows staff a guest's points with order numbers", async () => {
    const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, order({ channel: "pickup", address: null, state: "completed", customer: { name: "Laila", phone: "01117776655" } }), pos);
    const customerId = await customerOf(orderId);
    const points = await accounts.owner<{ balance: number; worth: number; entries: { kind: string; points: number; orderRef: string }[] }>("GET", `/customers/${customerId}/points`);
    expect(points.balance).toBe(865);
    expect(points.worth).toBe(0); // under the 1000-point minimum
    expect(points.entries).toEqual([expect.objectContaining({ kind: "earn", points: 865, orderRef: expect.stringMatching(/^LOY-/) })]);
    expect(await status(accounts.owner("GET", "/customers/cus_nope/points"))).toBe(404);
  });

  it("gives a signed-in guest their own points, and nobody else's", async () => {
    const guest = client(api);
    const base = "/public/brands/seekh-mashwy";
    expect(await status(guest("GET", `${base}/me/points`))).toBe(401);
    const start = await guest<{ testCode: string }>("POST", `${base}/sign-in`, { phone: "01117776655" });
    const { token } = await guest<{ token: string }>("POST", `${base}/sign-in/verify`, { phone: "01117776655", code: start.testCode });
    const mine = await client(api, token)<{ enabled: boolean; balance: number; streak: { days: number }; rules: { earnRateMilli: number }; entries: unknown[] }>("GET", `${base}/me/points`);
    expect(mine).toMatchObject({ enabled: true, balance: 865, rules: { earnRateMilli: 7493 }, currency: "EGP" });
    expect(mine.entries).toHaveLength(1);
  });
});
