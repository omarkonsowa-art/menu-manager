import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { newId } from "@crumb/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Dispatch HTTP routes: module gate, dispatch.* capabilities per branch, versions and audit. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dispatcher: ApiCall;
let supervisor: ApiCall;
let branchMgr: ApiCall;
let driverId: string;
const pos = { kind: "integration" as const, id: "foodics" };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
});
afterAll(() => dbHandle.close());

const invite = async (email: string, roleKey: string) => {
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roles.find((r) => r.starterKey === roleKey)!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
  return client(api, await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD));
};

const order = (externalRef: string, o: Partial<OrderInput> = {}): OrderInput => ({
  source: "foodics",
  externalRef,
  branchId: seed.branchA.id,
  channel: "delivery",
  state: "accepted",
  placedAt: "2026-10-23T19:00:00Z",
  subtotal: 20000,
  deliveryFee: 1500,
  total: 21500,
  paymentType: "cash",
  customer: { name: "Mona", phone: "0100 123 4567" },
  address: { text: "12 Syria St, Roushdy" },
  items: [{ name: "Filetto", quantity: 1, unitPrice: 20000 }],
  ...o,
});

const taskFor = async (ref: string, o: Partial<OrderInput> = {}) => {
  const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, order(ref, o), pos);
  return (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!;
};

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

type Run = { run: { id: string; state: string; version: number }; stops: { id: string; kind: string; deliveryTaskId: string | null }[]; assignments: { state: string }[]; routeVersion: number };

describe("Dispatch routes", () => {
  it("don't exist for organizations without Dispatch", async () => {
    expect(await status(accounts.owner("GET", `/dispatch/branches/${seed.branchA.id}/tasks`))).toBe(404);
  });

  it("let drivers be added only with dispatch.drivers.manage, and shifts and GPS by dispatchers", async () => {
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
    dispatcher = await invite("dispatcher@local.test", "dispatcher");
    supervisor = await invite("supervisor@local.test", "dispatch_supervisor");
    branchMgr = await invite("branch-manager@local.test", "branch_manager");

    const staffId = newId("staff");
    await dbHandle.db.insert(schema.coreStaff).values({ id: staffId, organizationId: accounts.orgId, name: "Ahmed" });
    const input = { staffId, homeBranchId: seed.branchA.id, capacityUnits: 3 };
    expect(await status(dispatcher("POST", "/dispatch/drivers", input))).toBe(403);
    expect(await status(accounts.owner("POST", "/dispatch/drivers", { ...input, vehicle: "spaceship" }))).toBe(400);
    driverId = (await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", input)).id;
    const [entry] = await dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "dispatch.driver.create"), eq(schema.auditLog.entityId, driverId)));
    expect(entry).toBeDefined();

    // Off shift, GPS isn't kept.
    expect(await status(dispatcher("POST", `/dispatch/drivers/${driverId}/locations`, { points: [{ lat: 31.2, lng: 29.9, recordedAt: new Date().toISOString() }] }))).toBe(409);
    expect(await status(dispatcher("POST", `/dispatch/drivers/${driverId}/shifts`, { branchId: seed.branchB.id }))).toBe(403);
    const shift = await dispatcher<{ id: string }>("POST", `/dispatch/drivers/${driverId}/shifts`, { branchId: seed.branchA.id });
    expect(await status(dispatcher("POST", `/dispatch/drivers/${driverId}/shifts`, { branchId: seed.branchA.id }))).toBe(409);
    expect(await dispatcher("POST", `/dispatch/drivers/${driverId}/locations`, { points: [{ lat: 31.2, lng: 29.9, recordedAt: new Date().toISOString() }] })).toEqual({ recorded: 1 });

    const drivers = await dispatcher<{ name: string; status: string; location: { lat: number } | null }[]>("GET", `/dispatch/branches/${seed.branchA.id}/drivers`);
    expect(drivers).toEqual([expect.objectContaining({ name: "Ahmed", status: "available", location: expect.objectContaining({ lat: 31.2 }) })]);

    expect(await status(dispatcher("POST", `/dispatch/shifts/${shift.id}/actions`, { action: "NAP" }))).toBe(400);
    expect(await dispatcher("POST", `/dispatch/shifts/${shift.id}/actions`, { action: "START_BREAK" })).toEqual({ state: "on_break" });
    expect((await dispatcher<{ status: string }[]>("GET", `/dispatch/branches/${seed.branchA.id}/drivers`))[0]!.status).toBe("on_break");
    await dispatcher("POST", `/dispatch/shifts/${shift.id}/actions`, { action: "END_BREAK" });
  });

  it("keep people without dispatch rights, or at other branches, out", async () => {
    expect(await status(branchMgr("GET", `/dispatch/branches/${seed.branchA.id}/tasks`))).toBe(403);
    expect(await status(dispatcher("GET", `/dispatch/branches/${seed.branchB.id}/tasks`))).toBe(403);
    expect(await status(dispatcher("GET", "/dispatch/runs/run_doesnotexist"))).toBe(404);
  });

  it("plan, lock and deliver a batch from the queue, with stale versions refused", async () => {
    const a = await taskFor("R-1");
    const b = await taskFor("R-2");
    const queue = await dispatcher<{ task: { id: string } }[]>("GET", `/dispatch/branches/${seed.branchA.id}/tasks`);
    expect(queue.map((r) => r.task.id)).toEqual(expect.arrayContaining([a.id, b.id]));

    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: [a.id, b.id] });
    const planned = await dispatcher<Run>("GET", `/dispatch/runs/${runId}`);
    expect(planned.stops.map((s) => s.kind)).toEqual(["pickup", "dropoff", "dropoff"]);
    expect(planned.assignments.every((x) => x.state === "soft")).toBe(true);

    expect(await status(dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK" }))).toBe(400);
    const { version } = await dispatcher<{ version: number }>("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: planned.run.version });
    expect(await status(dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: planned.run.version }))).toBe(409);
    expect(version).toBeGreaterThan(planned.run.version);
    expect((await dispatcher<{ status: string }[]>("GET", `/dispatch/branches/${seed.branchA.id}/drivers`))[0]!.status).toBe("reserved");

    // Assigning only happens by locking a run.
    expect(await status(dispatcher("POST", `/dispatch/tasks/${a.id}/actions`, { action: "ASSIGN", version: 1 }))).toBe(400);
    const ready = await dispatcher<{ version: number }>("POST", `/dispatch/tasks/${a.id}/kitchen`, { action: "MARK_READY", version: a.version + 1 });
    const picked = await dispatcher<{ state: string; version: number }>("POST", `/dispatch/tasks/${a.id}/actions`, { action: "PICK_UP", version: ready.version });
    expect(picked.state).toBe("picked_up");
    await dispatcher("POST", `/dispatch/tasks/${a.id}/actions`, { action: "COMPLETE_DELIVERY", version: picked.version });
    const tb = (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, b.id)))[0]!;
    const pb = await dispatcher<{ version: number }>("POST", `/dispatch/tasks/${b.id}/actions`, { action: "PICK_UP", version: tb.version });
    expect(await status(dispatcher("POST", `/dispatch/tasks/${b.id}/actions`, { action: "FAIL_DELIVERY", version: tb.version, reason: "Unreachable" }))).toBe(409);
    await dispatcher("POST", `/dispatch/tasks/${b.id}/actions`, { action: "FAIL_DELIVERY", version: pb.version, reason: "Unreachable" });
    expect((await dispatcher<Run>("GET", `/dispatch/runs/${runId}`)).run.state).toBe("completed");
  });

  it("need dispatch.batch.break and a reason to break a locked run, and audit it", async () => {
    const t = await taskFor("R-3");
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: [t.id] });
    const { version } = await dispatcher<{ version: number }>("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: 1 });
    expect(await status(supervisor("POST", `/dispatch/runs/${runId}/actions`, { action: "CANCEL", version }))).toBe(400);
    expect(await status(dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "CANCEL", version, reason: "Breakdown" }))).toBe(403);
    await supervisor("POST", `/dispatch/runs/${runId}/actions`, { action: "CANCEL", version, reason: "Breakdown" });
    const [entry] = await dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "dispatch.run.break"), eq(schema.auditLog.entityId, runId)));
    expect(entry!.after).toMatchObject({ reason: "Breakdown" });
    // The order is back in the queue, ready to plan again.
    const [back] = await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, t.id));
    expect(back!.deliveryState).toBe("planning");
  });

  it("need dispatch.fleet.multi_branch for a run across branches", async () => {
    const here = await taskFor("R-4");
    const there = await taskFor("R-5", { branchId: seed.branchB.id });
    expect(await status(dispatcher("POST", "/dispatch/runs", { driverId, taskIds: [here.id, there.id] }))).toBe(403);
  });

  it("add, reorder, remove and move orders with versioned routes, auditing changes to locked runs", async () => {
    const staffId = newId("staff");
    await dbHandle.db.insert(schema.coreStaff).values({ id: staffId, organizationId: accounts.orgId, name: "Karim" });
    const otherDriver = (await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", { staffId, homeBranchId: seed.branchA.id })).id;
    const audited = async (action: string, runId: string) => dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, action), eq(schema.auditLog.entityId, runId)));
    const stateOf = async (taskId: string) => (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, taskId)))[0]!.deliveryState;

    const a = await taskFor("M-1");
    const b = await taskFor("M-2");
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: [a.id] });
    let run = await dispatcher<Run>("GET", `/dispatch/runs/${runId}`);
    expect(run.routeVersion).toBe(1);

    // Adding to the same branch reuses its pickup.
    let v = (await dispatcher<{ version: number }>("POST", `/dispatch/runs/${runId}/tasks`, { taskId: b.id, version: run.run.version })).version;
    run = await dispatcher<Run>("GET", `/dispatch/runs/${runId}`);
    expect(run.stops.map((s) => s.kind)).toEqual(["pickup", "dropoff", "dropoff"]);
    expect(run.routeVersion).toBe(2);
    expect(await status(dispatcher("POST", `/dispatch/runs/${runId}/tasks`, { taskId: b.id, version: v }))).toBe(409);

    const [pickup, first, second] = run.stops;
    expect(await status(dispatcher("PUT", `/dispatch/runs/${runId}/stops`, { stopIds: [first!.id, pickup!.id, second!.id], version: v }))).toBe(409);
    expect(await status(dispatcher("PUT", `/dispatch/runs/${runId}/stops`, { stopIds: [pickup!.id, second!.id], version: v }))).toBe(400);
    v = (await dispatcher<{ version: number }>("PUT", `/dispatch/runs/${runId}/stops`, { stopIds: [pickup!.id, second!.id, first!.id], version: v })).version;
    expect(await status(dispatcher("PUT", `/dispatch/runs/${runId}/stops`, { stopIds: [pickup!.id, first!.id, second!.id], version: v - 1 }))).toBe(409);
    run = await dispatcher<Run>("GET", `/dispatch/runs/${runId}`);
    expect(run.stops.map((s) => s.deliveryTaskId)).toEqual([null, b.id, a.id]);

    // On a locked run, an added order is assigned at once and the change is audited.
    v = (await dispatcher<{ version: number }>("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: v })).version;
    const c = await taskFor("M-3");
    v = (await dispatcher<{ version: number }>("POST", `/dispatch/runs/${runId}/tasks`, { taskId: c.id, version: v })).version;
    expect(await stateOf(c.id)).toBe("assigned");
    expect(await audited("dispatch.run.add_task", runId)).toHaveLength(1);
    const d = await taskFor("M-4");
    expect(await status(dispatcher("POST", `/dispatch/runs/${runId}/tasks`, { taskId: d.id, version: v }))).toBe(409);

    // Taking an order off a locked run needs a reason and dispatch.batch.break.
    expect(await status(supervisor("POST", `/dispatch/runs/${runId}/tasks/${c.id}/remove`, { version: v }))).toBe(400);
    expect(await status(dispatcher("POST", `/dispatch/runs/${runId}/tasks/${c.id}/remove`, { version: v, reason: "Customer asked to wait" }))).toBe(403);
    v = (await supervisor<{ version: number }>("POST", `/dispatch/runs/${runId}/tasks/${c.id}/remove`, { version: v, reason: "Customer asked to wait" })).version;
    expect(await stateOf(c.id)).toBe("planning");
    expect(await audited("dispatch.run.remove_task", runId)).toHaveLength(1);

    // Move one order to another driver's new run, then the last one onto that run: the emptied run is cancelled.
    const moved = await supervisor<{ runId: string; fromVersion: number; version: number }>("POST", `/dispatch/runs/${runId}/tasks/${b.id}/move`, { version: v, toDriverId: otherDriver, reason: "Driver running late" });
    expect(await stateOf(b.id)).toBe("planning");
    expect(await audited("dispatch.task.move", runId)).toHaveLength(1);
    expect(await status(dispatcher("POST", `/dispatch/runs/${runId}/tasks/${a.id}/move`, { version: moved.fromVersion, toRunId: moved.runId, toVersion: moved.version, reason: "Same area" }))).toBe(403);
    await supervisor("POST", `/dispatch/runs/${runId}/tasks/${a.id}/move`, { version: moved.fromVersion, toRunId: moved.runId, toVersion: moved.version, reason: "Same area" });
    expect((await dispatcher<Run>("GET", `/dispatch/runs/${runId}`)).run.state).toBe("cancelled");
    const target = await dispatcher<Run>("GET", `/dispatch/runs/${moved.runId}`);
    expect(target.stops.map((s) => s.deliveryTaskId)).toEqual([null, b.id, a.id]);
    expect(target.assignments.filter((x) => x.state === "soft")).toHaveLength(2);

    // The old shapes are all still there.
    const routes = await dispatcher<{ version: number; change: string; stops: unknown[] }[]>("GET", `/dispatch/runs/${runId}/routes`);
    expect(routes.map((r) => r.change)).toEqual(["planned", "added order", "reordered", "added order", "removed order", "moved order out", "moved order out"]);
    expect(routes[2]!.stops).toHaveLength(3);
    expect(routes.at(-1)!.stops).toHaveLength(0);
  });
});
