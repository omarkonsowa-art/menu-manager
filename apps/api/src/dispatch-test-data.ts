import { and, asc, desc, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import type { Actor } from "@crumb/core";
import { schema, type Db } from "@menu/db";
import { createDriver, createRun, kitchenAction, recordLocations, runAction, shiftAction, startShift, taskAction } from "./dispatch";
import { branchPoints } from "./dispatch-recommend";
import { ingestOrder } from "./orders";

const { coreOrders, coreCustomers, coreAddresses, coreStaff, dispatchDrivers, dispatchShifts, dispatchDriverLocations, dispatchDeliveryTasks, dispatchRuns, dispatchStops, dispatchAssignments, dispatchTestRecords } = schema;

/*
 * Staging's test mode for Crumb Dispatch: made-up orders and drivers around a branch, so every
 * console feature can be tried without a POS or phones on the road. Everything goes through the
 * same functions real data does (order ingestion, shifts, GPS, runs, task actions), so tasks, runs
 * and assignments sit in real states. Each record made is listed in dispatch.test_records, and only
 * those are ever cleared.
 *
 * Production can never reach this: the API registers these routes only when test mode is on, and
 * test mode needs DISPATCH_TEST_MODE = "on" (set for staging alone in apps/api/wrangler.toml) and a
 * dashboard address that isn't production's (testModeOn below).
 */

/** Dashboard addresses of production. Test mode stays off on them whatever the flag says. */
const PRODUCTION_HOSTS = ["admin.crumblabs.app", "dispatch.crumblabs.app"];

export function testModeOn(env: { DISPATCH_TEST_MODE?: unknown; APP_BASE_URL?: unknown }): boolean {
  return stagingFlagOn(env.DISPATCH_TEST_MODE, env.APP_BASE_URL);
}

/** A test-only switch: on only when set to "on" and the dashboard address isn't production's. */
export function stagingFlagOn(flag: unknown, appBaseUrl: unknown): boolean {
  if (flag !== "on") return false;
  if (typeof appBaseUrl !== "string") return false;
  try {
    return !PRODUCTION_HOSTS.includes(new URL(appBaseUrl).hostname);
  } catch {
    return false;
  }
}

const fail = (status: 400 | 409, message: string) => Object.assign(new Error(message), { status });

/** Test names start with this, so a test record is plain to see wherever it shows. */
export const TEST_PREFIX = "TEST";
/** Test customers' phones: 0199… is no Egyptian mobile prefix, so it can't be a real customer. */
const TEST_PHONE_PREFIX = "0199";
const TEST_PHONE_KEY = "20199";

export const MAX_ORDERS = 40;
export const MAX_DRIVERS = 15;

/** A random source; tests pass a seeded one. */
export type Random = () => number;

const DRIVER_NAMES = ["Karim", "Mostafa", "Hassan", "Youssef", "Omar", "Ahmed", "Mahmoud", "Islam", "Tarek", "Amr", "Sherif", "Hany", "Waleed", "Ibrahim", "Mina"];
const CUSTOMER_NAMES = ["Mona", "Nour", "Salma", "Yasmin", "Laila", "Dina", "Hoda", "Farida", "Reem", "Aya", "Khaled", "Ziad", "Sameh", "Adel", "Nada"];
const STREETS = ["Tahrir St", "Mosadak St", "Gameat El Dowal St", "Shehab St", "Lebanon St", "Syria St", "Mohy El Din Abu El Ezz St", "El Batal Ahmed Abd El Aziz St", "Nile St", "Wadi El Nil St"];
const DISHES = [
  { name: "Mixed grill", price: 32000 },
  { name: "Kofta plate", price: 18500 },
  { name: "Shish tawook", price: 16000 },
  { name: "Fattah", price: 14000 },
  { name: "Koshary", price: 6500 },
  { name: "Hawawshi", price: 9500 },
  { name: "Molokhia with rice", price: 8000 },
  { name: "Tahini salad", price: 3500 },
];
const VEHICLES = ["motorbike", "motorbike", "motorbike", "car", "bicycle"] as const;

const pick = <T>(rnd: Random, list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;
const between = (rnd: Random, min: number, max: number) => min + rnd() * (max - min);
const whole = (rnd: Random, min: number, max: number) => Math.floor(between(rnd, min, max + 1));
const digits = (rnd: Random, n: number) => Array.from({ length: n }, () => whole(rnd, 0, 9)).join("");

interface Point {
  lat: number;
  lng: number;
}

/** A point `meters` from `from` in a random direction. */
function around(rnd: Random, from: Point, minM: number, maxM: number): Point {
  const d = between(rnd, minM, maxM);
  const a = rnd() * 2 * Math.PI;
  return { lat: from.lat + (d * Math.cos(a)) / 111_320, lng: from.lng + (d * Math.sin(a)) / (111_320 * Math.cos((from.lat * Math.PI) / 180)) };
}
const toward = (from: Point, to: Point, share: number): Point => ({ lat: from.lat + (to.lat - from.lat) * share, lng: from.lng + (to.lng - from.lng) * share });
const metersBetween = (a: Point, b: Point) => Math.hypot((a.lat - b.lat) * 111_320, (a.lng - b.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180));

async function branchPoint(db: Db, branchId: string): Promise<Point> {
  const at = (await branchPoints(db, [branchId])).get(branchId);
  if (!at) throw fail(409, "Pin the branch on the map first (Brand > Branches > Location): test orders and drivers are placed around it");
  return at;
}

async function mark(db: Db, organizationId: string, branchId: string, kind: "order" | "customer" | "staff" | "driver", entityId: string) {
  await db.insert(dispatchTestRecords).values({ kind, entityId, organizationId, branchId }).onConflictDoNothing();
}

async function ids(db: Db, branchId: string, kind: "order" | "customer" | "staff" | "driver"): Promise<string[]> {
  return (await db.select({ id: dispatchTestRecords.entityId }).from(dispatchTestRecords).where(and(eq(dispatchTestRecords.branchId, branchId), eq(dispatchTestRecords.kind, kind)))).map((r) => r.id);
}

/** What test data the branch has now. */
export async function testDataSummary(db: Db, branchId: string) {
  const rows = await db
    .select({ kind: dispatchTestRecords.kind, n: sql<number>`count(*)::int` })
    .from(dispatchTestRecords)
    .where(eq(dispatchTestRecords.branchId, branchId))
    .groupBy(dispatchTestRecords.kind);
  const n = (k: string) => rows.find((r) => r.kind === k)?.n ?? 0;
  const pinned = (await branchPoints(db, [branchId])).has(branchId);
  return { orders: n("order"), drivers: n("driver"), branchPinned: pinned };
}

type DriverPlan = "on_shift" | "on_break" | "gps_stale" | "off";

/**
 * Each test driver's state: mostly on shift, with one on a break from three drivers, one whose GPS
 * went quiet from four and one off shift from five (more of each in bigger fleets). The first is
 * always on shift; the rest are shuffled.
 */
export function driverPlans(n: number, rnd: Random): DriverPlan[] {
  const some = (from: number, share: number) => (n >= from ? Math.max(1, Math.floor(n * share)) : 0);
  const rest: DriverPlan[] = [...Array<DriverPlan>(some(3, 0.15)).fill("on_break"), ...Array<DriverPlan>(some(4, 0.1)).fill("gps_stale"), ...Array<DriverPlan>(some(5, 0.15)).fill("off")];
  while (rest.length < n - 1) rest.push("on_shift");
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [rest[i], rest[j]] = [rest[j]!, rest[i]!];
  }
  return n ? ["on_shift", ...rest.slice(0, n - 1)] : [];
}

/**
 * Makes `drivers` test drivers and `orders` test delivery orders around the branch, with random
 * states: drivers on shift, on a break, with old GPS or off; orders new, preparing or ready, some
 * late and some scheduled ahead. Some orders are then planned on runs for test drivers on shift:
 * draft (soft), locked, picked up or at the customer. The rest wait in the queue for assignment.
 */
export async function generateTestData(db: Db, organizationId: string, branchId: string, input: { orders: number; drivers: number }, actor: Actor, rnd: Random = Math.random, now = new Date()) {
  const orders = Math.floor(input.orders);
  const drivers = Math.floor(input.drivers);
  if (!(orders >= 0 && orders <= MAX_ORDERS) || !(drivers >= 0 && drivers <= MAX_DRIVERS)) throw fail(400, `Make up to ${MAX_ORDERS} orders and ${MAX_DRIVERS} drivers at a time`);
  if (!orders && !drivers) throw fail(400, "Ask for at least one order or driver");
  const home = await branchPoint(db, branchId);
  // The whole time in base 36, so references never repeat between batches (ingestion would update the old order).
  const stamp = now.getTime().toString(36).toUpperCase();

  // Drivers: the first is always on shift, so there is someone to assign to.
  const plans = driverPlans(drivers, rnd);
  for (let i = 0; i < drivers; i++) {
    const plan = plans[i]!;
    const driverId = await createDriver(db, organizationId, {
      staff: { name: `${TEST_PREFIX} · ${pick(rnd, DRIVER_NAMES)} ${i + 1}`, phone: "" },
      homeBranchId: branchId,
      capacityUnits: whole(rnd, 2, 4),
      vehicle: pick(rnd, VEHICLES),
    });
    const [d] = await db.select({ staffId: dispatchDrivers.staffId }).from(dispatchDrivers).where(eq(dispatchDrivers.id, driverId));
    await mark(db, organizationId, branchId, "staff", d!.staffId);
    await mark(db, organizationId, branchId, "driver", driverId);
    if (plan === "off") continue;
    const shiftId = await startShift(db, organizationId, driverId, branchId);
    const at = around(rnd, home, 50, 2500);
    const seen = plan === "gps_stale" ? new Date(now.getTime() - whole(rnd, 5, 20) * 60_000) : now;
    await recordLocations(db, organizationId, driverId, [{ ...at, accuracyM: whole(rnd, 5, 25), recordedAt: seen.toISOString() }]);
    if (plan === "on_break") await shiftAction(db, organizationId, shiftId, "START_BREAK");
  }

  // Orders: placed up to an hour ago, so some are already late, and a few scheduled for later.
  const made: { taskId: string; scheduled: boolean; drop: Point }[] = [];
  for (let i = 0; i < orders; i++) {
    const scheduled = rnd() < 0.15;
    const r = rnd();
    const ageMin = scheduled ? whole(rnd, 0, 30) : r < 0.4 ? whole(rnd, 0, 10) : r < 0.7 ? whole(rnd, 10, 25) : r < 0.9 ? whole(rnd, 25, 40) : whole(rnd, 40, 60);
    const lines = Array.from({ length: whole(rnd, 1, 3) }, () => ({ dish: pick(rnd, DISHES), quantity: whole(rnd, 1, 2) }));
    const subtotal = lines.reduce((n, l) => n + l.dish.price * l.quantity, 0);
    const deliveryFee = 1500;
    const drop = around(rnd, home, 400, 5000);
    const name = pick(rnd, CUSTOMER_NAMES);
    const { orderId } = await ingestOrder(
      db,
      organizationId,
      {
        source: "manual",
        externalRef: `${TEST_PREFIX}-${stamp}-${String(i + 1).padStart(2, "0")}`,
        branchId,
        channel: "delivery",
        state: "accepted",
        placedAt: new Date(now.getTime() - ageMin * 60_000).toISOString(),
        scheduledFor: scheduled ? new Date(now.getTime() + whole(rnd, 60, 150) * 60_000).toISOString() : null,
        subtotal,
        deliveryFee,
        total: subtotal + deliveryFee,
        paymentType: pick(rnd, ["cash", "cash", "card", "online"] as const),
        notes: "Test order from staging test mode",
        customer: { name: `${TEST_PREFIX} · ${name}`, phone: `${TEST_PHONE_PREFIX}${digits(rnd, 7)}` },
        address: { text: `${TEST_PREFIX} · ${whole(rnd, 1, 120)} ${pick(rnd, STREETS)}`, lat: drop.lat, lng: drop.lng },
        items: lines.map((l) => ({ name: l.dish.name, quantity: l.quantity, unitPrice: l.dish.price })),
      },
      actor,
    );
    await mark(db, organizationId, branchId, "order", orderId);
    const [order] = await db.select({ customerId: coreOrders.customerId, phoneKey: coreCustomers.phoneKey }).from(coreOrders).leftJoin(coreCustomers, eq(coreCustomers.id, coreOrders.customerId)).where(eq(coreOrders.id, orderId));
    if (order?.customerId && order.phoneKey?.startsWith(TEST_PHONE_KEY)) await mark(db, organizationId, branchId, "customer", order.customerId);
    const [task] = await db.select().from(dispatchDeliveryTasks).where(eq(dispatchDeliveryTasks.orderId, orderId));
    if (!task) continue;
    // The kitchen moves on with the order's age: new ones queued, older ones cooking or ready.
    if (!scheduled && ageMin >= 5) {
      const k = rnd();
      if (ageMin >= 15 && k < 0.6) await kitchenAction(db, organizationId, task.id, "MARK_READY", task.version);
      else if (k < 0.8) await kitchenAction(db, organizationId, task.id, "START_PREPARATION", task.version);
    }
    made.push({ taskId: task.id, scheduled, drop });
  }

  // Runs: some waiting orders go to free test drivers on shift, one or two orders each.
  const free = await freeTestDrivers(db, branchId, now);
  const waiting = made.filter((m) => !m.scheduled);
  // About four in ten orders stay in the queue, to try recommendations, batching and manual assignment.
  const keep = Math.ceil(waiting.length * 0.4);
  let runs = 0;
  for (const [i, driver] of free.entries()) {
    if (waiting.length <= keep) break;
    if (i > 0 && rnd() < 0.35) continue; // some free drivers stay idle
    const take = waiting.splice(0, waiting.length - keep >= 2 && rnd() < 0.4 ? 2 : 1);
    const stage = rnd();
    try {
      const runId = await createRun(db, organizationId, { driverId: driver.id, taskIds: take.map((t) => t.taskId) }, actor);
      runs++;
      if (stage < 0.25) continue; // a soft plan: a draft run nobody committed yet
      await runAction(db, organizationId, runId, "LOCK", 1, actor);
      if (stage < 0.6) continue;
      for (const t of take) {
        const [task] = await db.select().from(dispatchDeliveryTasks).where(eq(dispatchDeliveryTasks.id, t.taskId));
        const { version } = await taskAction(db, organizationId, t.taskId, "PICK_UP", task!.version, actor);
        if (stage >= 0.85 && t === take[0]) await taskAction(db, organizationId, t.taskId, "ARRIVE_CUSTOMER", version, actor);
      }
      // On the road: the driver is somewhere between the branch and the first customer.
      const first = take[0]!.drop;
      await recordLocations(db, organizationId, driver.id, [{ ...(stage >= 0.85 ? first : toward(home, first, between(rnd, 0.3, 0.8))), accuracyM: 10, recordedAt: now.toISOString() }]);
    } catch {
      // A branch rule (external-only fleet, protected drivers) can refuse a run: the orders stay in the queue.
    }
  }
  return { ...(await testDataSummary(db, branchId)), made: { orders, drivers, runs } };
}

/** Test drivers on shift, not on a break, without a live run. */
async function freeTestDrivers(db: Db, branchId: string, now: Date) {
  const driverIds = await ids(db, branchId, "driver");
  if (!driverIds.length) return [];
  const onShift = await db.select({ id: dispatchShifts.driverId }).from(dispatchShifts).where(and(inArray(dispatchShifts.driverId, driverIds), eq(dispatchShifts.state, "on_shift")));
  const busy = new Set((await db.select({ id: dispatchRuns.driverId }).from(dispatchRuns).where(and(inArray(dispatchRuns.driverId, driverIds), inArray(dispatchRuns.state, ["draft", "locked", "active"])))).map((r) => r.id));
  const out: { id: string }[] = [];
  for (const { id } of onShift) {
    if (busy.has(id)) continue;
    const [last] = await db.select({ at: dispatchDriverLocations.recordedAt }).from(dispatchDriverLocations).where(eq(dispatchDriverLocations.driverId, id)).orderBy(desc(dispatchDriverLocations.recordedAt)).limit(1);
    if (last && now.getTime() - last.at.getTime() < 2 * 60_000) out.push({ id });
  }
  return out;
}

/**
 * One GPS step for every test driver on shift, so they stay live on the map (GPS goes stale after
 * two minutes) and drive their runs: towards the next stop that isn't done, or a short wander
 * near the branch without one. Drivers on a break keep their place. Answers the points recorded.
 */
export async function moveTestDrivers(db: Db, organizationId: string, branchId: string, rnd: Random = Math.random, now = new Date()) {
  const driverIds = await ids(db, branchId, "driver");
  if (!driverIds.length) return [];
  const home = await branchPoint(db, branchId);
  const shifts = await db.select({ driverId: dispatchShifts.driverId, state: dispatchShifts.state }).from(dispatchShifts).where(and(inArray(dispatchShifts.driverId, driverIds), ne(dispatchShifts.state, "ended")));
  const moved: { driverId: string; point: { lat: number; lng: number; heading: number | null; speedKmh: number | null; accuracyM: number; recordedAt: string } }[] = [];
  for (const shift of shifts) {
    const [last] = await db.select({ lat: dispatchDriverLocations.lat, lng: dispatchDriverLocations.lng }).from(dispatchDriverLocations).where(eq(dispatchDriverLocations.driverId, shift.driverId)).orderBy(desc(dispatchDriverLocations.recordedAt)).limit(1);
    const from: Point = last ?? around(rnd, home, 50, 500);
    let to: Point | null = null;
    if (shift.state === "on_shift") {
      const target = await nextStop(db, shift.driverId, home);
      to = target ? (metersBetween(from, target) < 40 ? target : toward(from, target, between(rnd, 0.25, 0.45))) : metersBetween(from, home) > 4000 ? toward(from, home, 0.3) : around(rnd, from, 30, 150);
    }
    const at = to ?? from;
    const heading = to ? Math.round(((Math.atan2(at.lng - from.lng, at.lat - from.lat) * 180) / Math.PI + 360) % 360) : null;
    const point = { lat: at.lat, lng: at.lng, heading, speedKmh: to ? whole(rnd, 15, 40) : 0, accuracyM: whole(rnd, 5, 20), recordedAt: now.toISOString() };
    await recordLocations(db, organizationId, shift.driverId, [point]);
    moved.push({ driverId: shift.driverId, point });
  }
  return moved;
}

/** Where the driver's live run goes next: the branch for a pickup, the customer for a drop-off. */
async function nextStop(db: Db, driverId: string, home: Point): Promise<Point | null> {
  const [run] = await db.select({ id: dispatchRuns.id }).from(dispatchRuns).where(and(eq(dispatchRuns.driverId, driverId), inArray(dispatchRuns.state, ["locked", "active"]))).limit(1);
  if (!run) return null;
  const stops = await db
    .select({ kind: dispatchStops.kind, completedAt: dispatchStops.completedAt, pickedUpAt: dispatchDeliveryTasks.pickedUpAt, lat: coreAddresses.lat, lng: coreAddresses.lng })
    .from(dispatchStops)
    .leftJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchStops.deliveryTaskId))
    .leftJoin(coreOrders, eq(coreOrders.id, dispatchDeliveryTasks.orderId))
    .leftJoin(coreAddresses, eq(coreAddresses.id, coreOrders.addressId))
    .where(eq(dispatchStops.runId, run.id))
    .orderBy(asc(dispatchStops.sequence));
  const pickedUp = stops.some((s) => s.kind === "dropoff" && s.pickedUpAt);
  if (!pickedUp) return home;
  const next = stops.find((s) => s.kind === "dropoff" && !s.completedAt && s.lat != null && s.lng != null);
  return next ? { lat: next.lat!, lng: next.lng! } : home;
}

/**
 * Deletes the branch's test data and nothing else: test drivers' runs (real orders on them go back
 * to the queue), test orders with their delivery tasks, test customers, drivers and their staff.
 * The event log keeps what happened, as it does for everything.
 */
export async function clearTestData(db: Db, organizationId: string, branchId: string) {
  return db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    const orderIds = await ids(t, branchId, "order");
    const customerIds = await ids(t, branchId, "customer");
    const staffIds = await ids(t, branchId, "staff");
    const driverIds = await ids(t, branchId, "driver");
    const taskIds = orderIds.length ? (await t.select({ id: dispatchDeliveryTasks.id }).from(dispatchDeliveryTasks).where(inArray(dispatchDeliveryTasks.orderId, orderIds))).map((r) => r.id) : [];

    // Runs of test drivers go entirely. A real order a dispatcher put on one returns to the queue.
    const runIds = driverIds.length ? (await t.select({ id: dispatchRuns.id }).from(dispatchRuns).where(inArray(dispatchRuns.driverId, driverIds))).map((r) => r.id) : [];
    if (runIds.length) {
      const realOnRuns = await t
        .select({ id: dispatchAssignments.deliveryTaskId })
        .from(dispatchAssignments)
        .where(and(inArray(dispatchAssignments.runId, runIds), inArray(dispatchAssignments.state, ["proposed", "soft", "locked", "active"]), taskIds.length ? notInArray(dispatchAssignments.deliveryTaskId, taskIds) : sql`true`));
      if (realOnRuns.length) {
        // A real order already on the road with a test driver can't go back to the queue: finish it first.
        const [onRoad] = await t
          .select({ ref: coreOrders.externalRef })
          .from(dispatchDeliveryTasks)
          .innerJoin(coreOrders, eq(coreOrders.id, dispatchDeliveryTasks.orderId))
          .where(and(inArray(dispatchDeliveryTasks.id, realOnRuns.map((r) => r.id)), inArray(dispatchDeliveryTasks.deliveryState, ["picked_up", "at_customer"])));
        if (onRoad) throw fail(409, `Real order ${onRoad.ref} is on the road with a test driver. Complete or fail it, then clear the test data`);
        await t
          .update(dispatchDeliveryTasks)
          .set({ deliveryState: "planning", version: sql`${dispatchDeliveryTasks.version} + 1`, updatedAt: new Date() })
          .where(and(inArray(dispatchDeliveryTasks.id, realOnRuns.map((r) => r.id)), inArray(dispatchDeliveryTasks.deliveryState, ["assigned", "at_pickup"])));
      }
      await t.delete(dispatchRuns).where(inArray(dispatchRuns.id, runIds));
    }
    // Real drivers' runs that only carried test orders end up empty: they go too.
    const touched = taskIds.length ? [...new Set((await t.select({ runId: dispatchStops.runId }).from(dispatchStops).where(inArray(dispatchStops.deliveryTaskId, taskIds))).map((r) => r.runId))] : [];
    if (orderIds.length) await t.delete(coreOrders).where(inArray(coreOrders.id, orderIds));
    for (const runId of touched) {
      const [left] = await t.select({ n: sql<number>`count(*)::int` }).from(dispatchStops).where(and(eq(dispatchStops.runId, runId), eq(dispatchStops.kind, "dropoff")));
      if (!left?.n) await t.delete(dispatchRuns).where(eq(dispatchRuns.id, runId));
    }
    if (customerIds.length) await t.delete(coreCustomers).where(and(inArray(coreCustomers.id, customerIds), eq(coreCustomers.organizationId, organizationId)));
    // Deleting the staff member deletes the driver, their shifts, GPS and cash records with it.
    if (staffIds.length) await t.delete(coreStaff).where(and(inArray(coreStaff.id, staffIds), eq(coreStaff.organizationId, organizationId)));
    await t.delete(dispatchTestRecords).where(eq(dispatchTestRecords.branchId, branchId));
    return { orders: orderIds.length, drivers: driverIds.length };
  });
}
