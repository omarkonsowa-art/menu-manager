import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq, inArray } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { openTasks, branchDrivers, createDriver, createRun, runAction, taskAction } from "../apps/api/src/dispatch";
import { clearTestData, driverPlans, generateTestData, moveTestDrivers, testModeOn } from "../apps/api/src/dispatch-test-data";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder } from "../apps/api/src/orders";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Staging's Dispatch test mode: made-up orders and drivers, never in production, cleared without touching real data. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
const roushdy = { lat: 31.2286, lng: 29.9617 };
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let mailer: MemoryMailer;
let api: ReturnType<typeof createApi>;
let apiOff: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

/** A seeded random source, so a run's states are the same every time. */
function seeded(n: number) {
  return () => {
    n = (n * 1_103_515_245 + 12_345) % 2_147_483_648;
    return n / 2_147_483_648;
  };
}

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  const deps = { db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" };
  api = createApi({ ...deps, dispatchTestMode: true });
  apiOff = createApi(deps);
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
});
afterAll(() => dbHandle.close());

const path = () => `/dispatch/branches/${seed.branchA.id}/test-data`;

describe("Dispatch test mode switch", () => {
  it("is on only with the flag, and never on a production address", () => {
    expect(testModeOn({ APP_BASE_URL: "https://admin-test.crumblabs.app" })).toBe(false);
    expect(testModeOn({ DISPATCH_TEST_MODE: "on", APP_BASE_URL: "https://admin-test.crumblabs.app" })).toBe(true);
    expect(testModeOn({ DISPATCH_TEST_MODE: "on", APP_BASE_URL: "https://admin.crumblabs.app" })).toBe(false);
    expect(testModeOn({ DISPATCH_TEST_MODE: "on", APP_BASE_URL: "https://dispatch.crumblabs.app" })).toBe(false);
    expect(testModeOn({ DISPATCH_TEST_MODE: "true", APP_BASE_URL: "https://admin-test.crumblabs.app" })).toBe(false);
    expect(testModeOn({ DISPATCH_TEST_MODE: "on" })).toBe(false);
  });

  it("is set for staging alone in the API's wrangler.toml", () => {
    const toml = readFileSync(fileURLToPath(new URL("../apps/api/wrangler.toml", import.meta.url)), "utf8");
    const section = (name: string) => toml.split(/^\[/m).filter((s) => s.startsWith(`env.${name}`)).join("\n");
    expect(section("staging")).toMatch(/^DISPATCH_TEST_MODE = "on"$/m);
    expect(section("production")).not.toMatch(/DISPATCH_TEST_MODE/);
    expect(toml.split(/^\[env\./m)[0]).not.toMatch(/DISPATCH_TEST_MODE/);
  });

  it("has no routes when it's off", async () => {
    const call = (method: string) => apiOff.request(`/api${path()}`, { method, headers: { authorization: `Bearer ${accounts.owners[0]!.token}`, "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" });
    for (const m of ["GET", "POST", "DELETE"]) expect((await call(m)).status).toBe(404);
    expect((await apiOff.request(`/api${path()}/move`, { method: "POST", headers: { authorization: `Bearer ${accounts.owners[0]!.token}` } })).status).toBe(404);
  });
});

describe("Dispatch test data", () => {
  it("needs the branch pinned, and driver management plus dispatching", async () => {
    expect(await accounts.owner("GET", path())).toEqual({ orders: 0, drivers: 0, branchPinned: false });
    expect(await status(accounts.owner("POST", path(), { orders: 2 }))).toBe(409);
    await accounts.owner("PUT", `/branches/${seed.branchA.id}/location`, { address: "14 Syria St", ...roushdy });

    const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
    await accounts.owner("POST", "/team/members", { email: "td-dispatcher@local.test", name: "td", grants: [{ roleId: roles.find((r) => r.starterKey === "dispatcher")!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
    const dispatcher: ApiCall = client(api, await acceptInvite(api, tokenFromEmail(mailer, "td-dispatcher@local.test", "invite"), LOCAL_PASSWORD));
    expect(await status(dispatcher("POST", path(), { orders: 2 }))).toBe(403);

    expect(await status(accounts.owner("POST", path(), { orders: 41 }))).toBe(400);
    expect(await status(accounts.owner("POST", path(), {}))).toBe(400);
  });

  it("makes orders and drivers around the branch that flow through the real state machines", async () => {
    const db = dbHandle.db;
    const actor = { kind: "user" as const, id: "test" };
    const made = await generateTestData(db, accounts.orgId, seed.branchA.id, { orders: 14, drivers: 6 }, actor, seeded(7));
    expect(made).toMatchObject({ orders: 14, drivers: 6, branchPinned: true });

    const tasks = await openTasks(db, accounts.orgId, seed.branchA.id);
    expect(tasks).toHaveLength(14);
    // Each order is plainly a test one, with a customer near the branch.
    for (const x of tasks) expect(x.order.externalRef).toMatch(/^TEST-/);
    const kitchen = new Set(tasks.map((x) => x.task.kitchenState));
    expect(kitchen.size).toBeGreaterThan(1);

    const drivers = await branchDrivers(db, accounts.orgId, seed.branchA.id);
    expect(drivers.filter((d) => d.name.startsWith("TEST · "))).toHaveLength(6);
    const points = await db.select().from(schema.dispatchDriverLocations);
    for (const p of points) expect(Math.abs(p.lat - roushdy.lat) + Math.abs(p.lng - roushdy.lng)).toBeLessThan(0.1);
    expect(new Set((await db.select().from(schema.dispatchShifts)).map((s) => s.state)).has("on_shift")).toBe(true);
    expect((await db.select().from(schema.dispatchRuns)).length).toBeGreaterThan(0);
  });

  it("keeps test drivers moving on the map", async () => {
    const before = await dbHandle.db.select().from(schema.dispatchDriverLocations);
    const later = new Date(Date.now() + 30_000);
    const moved = await moveTestDrivers(dbHandle.db, accounts.orgId, seed.branchA.id, seeded(3), later);
    expect(moved.length).toBeGreaterThan(0);
    expect((await dbHandle.db.select().from(schema.dispatchDriverLocations)).length).toBe(before.length + moved.length);
    expect(await accounts.owner("POST", `${path()}/move`)).toMatchObject({ moved: moved.length });
  });

  it("clears test data and leaves real orders and drivers alone", async () => {
    const db = dbHandle.db;
    const real = await ingestOrder(db, accounts.orgId, { source: "foodics", externalRef: "REAL-1", branchId: seed.branchA.id, channel: "delivery", state: "accepted", placedAt: new Date().toISOString(), subtotal: 10000, total: 10000, paymentType: "cash", customer: { name: "Mona", phone: "0100 123 4567" }, address: { text: "12 Syria St" }, items: [{ name: "Filetto", quantity: 1, unitPrice: 10000 }] }, { kind: "integration", id: "foodics" });
    const realDriver = await createDriver(db, accounts.orgId, { staff: { name: "Ahmed", phone: "" }, homeBranchId: seed.branchA.id });

    // Through the API too, so the console's path is covered.
    expect(await accounts.owner("POST", path(), { orders: 3, drivers: 1 })).toMatchObject({ orders: 17, drivers: 7 });
    expect(await accounts.owner("DELETE", path())).toEqual({ orders: 17, drivers: 7 });
    expect(await accounts.owner("GET", path())).toEqual({ orders: 0, drivers: 0, branchPinned: true });

    const tasks = await openTasks(db, accounts.orgId, seed.branchA.id);
    expect(tasks.map((x) => x.task.orderId)).toEqual([real.orderId]);
    const drivers = await db.select().from(schema.dispatchDrivers);
    expect(drivers.map((d) => d.id)).toEqual([realDriver]);
    expect(await db.select().from(schema.dispatchRuns)).toEqual([]);
    expect((await db.select().from(schema.coreCustomers)).map((c) => c.name)).toEqual(["Mona"]);
    expect(await db.select().from(schema.coreOrders).where(inArray(schema.coreOrders.id, [real.orderId]))).toHaveLength(1);
    expect(await db.select().from(schema.dispatchTestRecords).where(eq(schema.dispatchTestRecords.branchId, seed.branchA.id))).toEqual([]);
  });

  it("won't clear while a real order is on the road with a test driver", async () => {
    const db = dbHandle.db;
    const actor = { kind: "user" as const, id: "test" };
    await generateTestData(db, accounts.orgId, seed.branchA.id, { orders: 0, drivers: 1 }, actor, seeded(5));
    const [driver] = (await branchDrivers(db, accounts.orgId, seed.branchA.id)).filter((d) => d.name.startsWith("TEST · "));
    const real = await ingestOrder(db, accounts.orgId, { source: "foodics", externalRef: "REAL-2", branchId: seed.branchA.id, channel: "delivery", state: "accepted", placedAt: new Date().toISOString(), subtotal: 10000, total: 10000, paymentType: "card", items: [{ name: "Filetto", quantity: 1, unitPrice: 10000 }] }, { kind: "integration", id: "foodics" });
    const [task] = await db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, real.orderId));
    const runId = await createRun(db, accounts.orgId, { driverId: driver!.driver.id, taskIds: [task!.id] }, actor);
    await runAction(db, accounts.orgId, runId, "LOCK", 1, actor);
    const picked = await taskAction(db, accounts.orgId, task!.id, "PICK_UP", task!.version + 1, actor);
    await expect(clearTestData(db, accounts.orgId, seed.branchA.id)).rejects.toMatchObject({ status: 409 });
    await taskAction(db, accounts.orgId, task!.id, "COMPLETE_DELIVERY", picked.version, actor);
    expect(await clearTestData(db, accounts.orgId, seed.branchA.id)).toEqual({ orders: 0, drivers: 1 });
    const [after] = await db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, task!.id));
    expect(after!.deliveryState).toBe("delivered");
  });

  it("leaves nothing to clear on another branch", async () => {
    expect(await clearTestData(dbHandle.db, accounts.orgId, seed.branchA.id)).toEqual({ orders: 0, drivers: 0 });
  });
});

describe("test driver states", () => {
  it("mixes breaks, quiet GPS and drivers off shift, with the first always on shift", () => {
    expect(driverPlans(0, Math.random)).toEqual([]);
    expect(driverPlans(2, Math.random)).toEqual(["on_shift", "on_shift"]);
    const five = driverPlans(5, seeded(1));
    expect(five[0]).toBe("on_shift");
    expect([...five].sort()).toEqual(["gps_stale", "off", "on_break", "on_shift", "on_shift"]);
  });
});
