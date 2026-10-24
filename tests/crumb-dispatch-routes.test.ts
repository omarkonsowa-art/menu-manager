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

type Run = { run: { id: string; state: string; version: number }; stops: { kind: string }[]; assignments: { state: string }[] };

describe("Dispatch routes", () => {
  it("don't exist for organizations without Dispatch", async () => {
    expect(await status(accounts.owner("GET", `/dispatch/branches/${seed.branchA.id}/tasks`))).toBe(404);
  });

  it("let the fleet be set up only with dispatch.policy.edit, and shifts and GPS by dispatchers", async () => {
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
});
