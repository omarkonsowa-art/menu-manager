import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { newId } from "@crumb/core";
import { ASSIGNMENT, DELIVERY, KITCHEN, RUN, SHIFT, canTransition, driverStatus, isReturning, transition } from "@crumb/dispatch";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { createDriver, createRun, getRun, kitchenAction, openTasks, recordLocations, runAction, shiftAction, startShift, taskAction } from "../apps/api/src/dispatch";
import { runDueDeletions } from "../apps/api/src/org-deletion";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Dispatch phase 1: drivers, shifts, GPS, delivery tasks, runs, stops and their state machines. */
describe("Dispatch state machines", () => {
  it("keeps delivery, kitchen, assignment, run and shift states apart and refuses impossible moves", () => {
    expect(transition(DELIVERY, "planning", "ASSIGN")).toBe("assigned");
    expect(transition(DELIVERY, "assigned", "PICK_UP")).toBe("picked_up");
    expect(transition(DELIVERY, "at_customer", "COMPLETE_DELIVERY")).toBe("delivered");
    expect(() => transition(DELIVERY, "planning", "COMPLETE_DELIVERY")).toThrow(/isn't allowed/);
    // Food that left the branch can't be cancelled, only delivered or failed.
    expect(canTransition(DELIVERY, "picked_up", "CANCEL")).toBe(false);
    expect(transition(KITCHEN, "preparing", "MARK_READY")).toBe("ready");
    expect(canTransition(KITCHEN, "handed_off", "CANCEL")).toBe(false);
    expect(transition(ASSIGNMENT, "soft", "LOCK")).toBe("locked");
    expect(canTransition(ASSIGNMENT, "active", "SUPERSEDE")).toBe(false);
    expect(transition(RUN, "locked", "START")).toBe("active");
    expect(transition(SHIFT, "on_break", "END_SHIFT")).toBe("ended");
  });

  it("derives a driver's map status from shift, run and GPS freshness", () => {
    const now = new Date("2026-10-23T20:00:00Z");
    const fresh = new Date("2026-10-23T19:59:30Z");
    expect(driverStatus({ shift: null, run: null, lastLocationAt: null }, now)).toBe("unavailable");
    expect(driverStatus({ shift: "on_break", run: null, lastLocationAt: fresh }, now)).toBe("on_break");
    expect(driverStatus({ shift: "on_shift", run: null, lastLocationAt: new Date("2026-10-23T19:50:00Z") }, now)).toBe("gps_stale");
    expect(driverStatus({ shift: "on_shift", run: null, lastLocationAt: fresh }, now)).toBe("available");
    expect(driverStatus({ shift: "on_shift", run: "locked", lastLocationAt: fresh }, now)).toBe("reserved");
    expect(driverStatus({ shift: "on_shift", run: "active", lastLocationAt: fresh }, now)).toBe("on_run");
    expect(driverStatus({ shift: "on_shift", run: "active", atPickup: true, lastLocationAt: fresh }, now)).toBe("at_pickup");
  });

  it("calls a free driver returning when they finished a run lately and aren't at the branch yet", () => {
    const now = new Date("2026-10-27T10:00:00Z");
    const branch = { lat: 31.22, lng: 29.95 };
    const away = { lat: 31.23, lng: 29.975 };
    const back = { lat: 31.2201, lng: 29.9502 };
    const lately = new Date("2026-10-27T09:50:00Z");
    expect(isReturning({ status: "available", lastRunCompletedAt: lately, location: away, branch }, now)).toBe(true);
    expect(isReturning({ status: "available", lastRunCompletedAt: lately, location: back, branch }, now)).toBe(false);
    expect(isReturning({ status: "available", lastRunCompletedAt: new Date("2026-10-27T08:30:00Z"), location: away, branch }, now)).toBe(false);
    expect(isReturning({ status: "available", lastRunCompletedAt: null, location: away, branch }, now)).toBe(false);
    expect(isReturning({ status: "reserved", lastRunCompletedAt: lately, location: away, branch }, now)).toBe(false);
    expect(isReturning({ status: "available", lastRunCompletedAt: lately, location: away, branch: null }, now)).toBe(false);
  });
});

const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let orgId: string;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
const pos = { kind: "integration" as const, id: "foodics" };
const dispatcher = { kind: "user" as const, id: "usr_dispatcher" };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  orgId = accounts.orgId;
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
});
afterAll(() => dbHandle.close());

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

async function staff(name: string) {
  const id = newId("staff");
  await dbHandle.db.insert(schema.coreStaff).values({ id, organizationId: orgId, name });
  return id;
}

const taskFor = async (orderId: string) => (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0];
const events = async (type: string) => dbHandle.db.select().from(schema.coreEvents).where(and(eq(schema.coreEvents.organizationId, orgId), eq(schema.coreEvents.type, type)));

describe("Crumb Dispatch", () => {
  it("creates delivery tasks from delivery orders only once the organization has Dispatch on", async () => {
    const before = await ingestOrder(dbHandle.db, orgId, order("F-1"), pos);
    expect(await taskFor(before.orderId)).toBeUndefined();

    await dbHandle.db.insert(schema.coreModuleActivations).values([{ organizationId: orgId, module: "menu" }, { organizationId: orgId, module: "dispatch" }]).onConflictDoNothing();
    const delivery = await ingestOrder(dbHandle.db, orgId, order("F-2"), pos);
    const pickup = await ingestOrder(dbHandle.db, orgId, order("F-3", { channel: "pickup" }), pos);
    const task = await taskFor(delivery.orderId);
    expect(task).toMatchObject({ deliveryState: "planning", kitchenState: "queued", codAmount: 21500, branchId: seed.branchA.id });
    expect(await taskFor(pickup.orderId)).toBeUndefined();
    // A prepaid order collects nothing at the door.
    const card = await ingestOrder(dbHandle.db, orgId, order("F-4", { paymentType: "online" }), pos);
    expect((await taskFor(card.orderId))!.codAmount).toBe(0);
    // Re-sending the same order doesn't make a second task; cancelling it cancels the task.
    await ingestOrder(dbHandle.db, orgId, order("F-4", { paymentType: "online", state: "cancelled" }), pos);
    expect(await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, card.orderId))).toHaveLength(1);
    expect(await taskFor(card.orderId)).toMatchObject({ deliveryState: "cancelled", kitchenState: "cancelled" });
  });

  it("only records GPS during an open shift, one open shift at a time, at an authorized branch", async () => {
    const driverId = await createDriver(dbHandle.db, orgId, { staffId: await staff("Ahmed"), homeBranchId: seed.branchA.id, capacityUnits: 3 });
    await expect(recordLocations(dbHandle.db, orgId, driverId, [{ lat: 31.2, lng: 29.9, recordedAt: "2026-10-23T19:00:00Z" }])).rejects.toMatchObject({ status: 409 });
    await expect(startShift(dbHandle.db, orgId, driverId, seed.branchB.id)).rejects.toThrow(/authorized/);
    const shiftId = await startShift(dbHandle.db, orgId, driverId, seed.branchA.id);
    await expect(startShift(dbHandle.db, orgId, driverId, seed.branchA.id)).rejects.toThrow(/open shift/);
    expect(await recordLocations(dbHandle.db, orgId, driverId, [{ lat: 31.2, lng: 29.9, recordedAt: "2026-10-23T19:00:00Z" }, { lat: 999, lng: 0, recordedAt: "2026-10-23T19:00:05Z" }])).toBe(1);
    expect(await shiftAction(dbHandle.db, orgId, shiftId, "START_BREAK")).toBe("on_break");
    await expect(shiftAction(dbHandle.db, orgId, shiftId, "START_BREAK")).rejects.toMatchObject({ status: 409 });
    expect(await shiftAction(dbHandle.db, orgId, shiftId, "END_BREAK")).toBe("on_shift");
  });

  it("runs a batch: plan, lock, pick up, deliver, with version checks and events", async () => {
    const [driver] = await dbHandle.db.select().from(schema.dispatchDrivers).where(eq(schema.dispatchDrivers.organizationId, orgId));
    const a = (await taskFor((await ingestOrder(dbHandle.db, orgId, order("F-10"), pos)).orderId))!;
    const b = (await taskFor((await ingestOrder(dbHandle.db, orgId, order("F-11"), pos)).orderId))!;

    const runId = await createRun(dbHandle.db, orgId, { driverId: driver!.id, taskIds: [a.id, b.id] }, dispatcher);
    const planned = await getRun(dbHandle.db, orgId, runId);
    expect(planned.run.state).toBe("draft");
    expect(planned.stops.map((s) => s.kind)).toEqual(["pickup", "dropoff", "dropoff"]);
    expect(planned.assignments.every((x) => x.state === "soft")).toBe(true);
    // The same order can't be planned on two runs at once.
    await expect(createRun(dbHandle.db, orgId, { driverId: driver!.id, taskIds: [a.id] }, dispatcher)).rejects.toMatchObject({ status: 409 });

    // Two dispatchers acting on the same version: the second one is refused.
    const locked = await runAction(dbHandle.db, orgId, runId, "LOCK", planned.run.version, dispatcher);
    await expect(runAction(dbHandle.db, orgId, runId, "CANCEL", planned.run.version, dispatcher)).rejects.toThrow(/Someone else/);
    expect((await taskFor(a.orderId))!.deliveryState).toBe("assigned");
    expect(await events("DRIVER_ASSIGNED")).toHaveLength(2);
    // The driver can't end the shift with a committed run.
    const [shift] = await dbHandle.db.select().from(schema.dispatchShifts).where(eq(schema.dispatchShifts.driverId, driver!.id));
    await expect(shiftAction(dbHandle.db, orgId, shift!.id, "END_SHIFT")).rejects.toThrow(/committed run/);

    let ta = (await taskFor(a.orderId))!;
    await kitchenAction(dbHandle.db, orgId, ta.id, "MARK_READY", ta.version);
    ta = (await taskFor(a.orderId))!;
    await expect(taskAction(dbHandle.db, orgId, ta.id, "COMPLETE_DELIVERY", ta.version, dispatcher)).rejects.toMatchObject({ status: 409 });
    const picked = await taskAction(dbHandle.db, orgId, ta.id, "PICK_UP", ta.version, dispatcher);
    expect(picked.state).toBe("picked_up");
    expect((await taskFor(a.orderId))!.kitchenState).toBe("handed_off");
    expect((await getRun(dbHandle.db, orgId, runId)).run.state).toBe("active");
    expect(await events("ORDER_PICKED_UP")).toHaveLength(1);

    await taskAction(dbHandle.db, orgId, ta.id, "COMPLETE_DELIVERY", picked.version, dispatcher);
    expect((await getRun(dbHandle.db, orgId, runId)).run.state).toBe("active");
    const tb = (await taskFor(b.orderId))!;
    const pb = await taskAction(dbHandle.db, orgId, tb.id, "PICK_UP", tb.version, dispatcher);
    const arrived = await taskAction(dbHandle.db, orgId, tb.id, "ARRIVE_CUSTOMER", pb.version, dispatcher);
    await taskAction(dbHandle.db, orgId, tb.id, "FAIL_DELIVERY", arrived.version, dispatcher, "Customer unreachable");
    const done = await getRun(dbHandle.db, orgId, runId);
    expect(done.run.state).toBe("completed");
    expect(done.assignments.every((x) => x.state === "completed")).toBe(true);
    const completed = await events("DELIVERY_COMPLETED");
    expect(completed.map((e) => (e.after as { outcome: string }).outcome).sort()).toEqual(["delivered", "failed"]);
    expect(completed.find((e) => e.reason)!.reason).toBe("Customer unreachable");
    expect(locked).toBeGreaterThan(planned.run.version);
    expect((await openTasks(dbHandle.db, orgId, seed.branchA.id)).map((r) => r.task.id)).not.toContain(a.id);
  });

  it("cancelling a locked run sends its orders back to planning, and capacity is enforced", async () => {
    const [driver] = await dbHandle.db.select().from(schema.dispatchDrivers).where(eq(schema.dispatchDrivers.organizationId, orgId));
    const t = (await taskFor((await ingestOrder(dbHandle.db, orgId, order("F-20"), pos)).orderId))!;
    const runId = await createRun(dbHandle.db, orgId, { driverId: driver!.id, taskIds: [t.id] }, dispatcher);
    const v = await runAction(dbHandle.db, orgId, runId, "LOCK", 1, dispatcher);
    await runAction(dbHandle.db, orgId, runId, "CANCEL", v, dispatcher, "Driver breakdown");
    expect((await taskFor(t.orderId))!.deliveryState).toBe("planning");
    // Planned again on a new run once released.
    await createRun(dbHandle.db, orgId, { driverId: driver!.id, taskIds: [t.id] }, dispatcher);

    const many = [];
    for (const ref of ["F-30", "F-31", "F-32", "F-33"]) many.push((await taskFor((await ingestOrder(dbHandle.db, orgId, order(ref), pos)).orderId))!.id);
    await expect(createRun(dbHandle.db, orgId, { driverId: driver!.id, taskIds: many }, dispatcher)).rejects.toThrow(/more than the driver can carry/);
  });

  it("is wiped with the organization", async () => {
    const at = new Date();
    await dbHandle.db.update(schema.organizations).set({ status: "suspended", deletionScheduledFor: new Date(at.getTime() - 1000) }).where(eq(schema.organizations.id, orgId));
    const [result] = await runDueDeletions(dbHandle.db, memoryStore(), at);
    expect(result!.organizationId).toBe(orgId);
    const s = schema;
    for (const t of [s.dispatchDrivers, s.dispatchShifts, s.dispatchRuns, s.dispatchDeliveryTasks, s.dispatchAssignments]) {
      expect(await dbHandle.db.select().from(t).where(eq(t.organizationId, orgId))).toHaveLength(0);
    }
    expect(await dbHandle.db.select().from(s.dispatchDriverLocations)).toHaveLength(0);
    expect(await dbHandle.db.select().from(s.dispatchStops)).toHaveLength(0);
  });
});
