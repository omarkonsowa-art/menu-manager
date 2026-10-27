import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { DRIVER_COOKIE } from "../apps/api/src/dispatch-driver";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import type { LiveMessage, LiveUpdates } from "../apps/api/src/live";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** The driver app's run screens: only committed runs, ordered stops, and the driver's own pickup and delivery steps. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dispatcher: ApiCall;
const pos = { kind: "integration" as const, id: "foodics" };
const published: { topic: string; messages: LiveMessage[] }[] = [];
const connected: string[] = [];
const live: LiveUpdates = {
  publish: async (topic, messages) => void published.push({ topic, messages }),
  connect: async (topic) => {
    connected.push(topic);
    return new Response("socket");
  },
};
let ops = 0;
/** A fresh operation id, as the app makes one per tap. */
const op = () => `op-test-${++ops}-${Math.random().toString(36).slice(2, 10)}`;
const heard = (topic: string) => published.filter((p) => p.topic === topic).flatMap((p) => p.messages);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", secureCookies: false, live });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email: "dispatcher@local.test", name: "dispatcher", grants: [{ roleId: roles.find((r) => r.starterKey === "dispatcher")!.id, scopeType: "brand", scopeId: seed.brandId }] });
  dispatcher = client(api, await acceptInvite(api, tokenFromEmail(mailer, "dispatcher@local.test", "invite"), LOCAL_PASSWORD));
});
afterAll(() => dbHandle.close());

/** A signed-in driver app on shift at branch A, keeping its cookie like the phone's browser. */
async function driverOnShift(name: string, phone: string) {
  const made = await accounts.owner<{ id: string; pin: string }>("POST", "/dispatch/drivers", { staff: { name, phone }, homeBranchId: seed.branchA.id });
  let cookie = "";
  const app = async (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) => {
    const res = await api.request(`/api${path}`, { method, headers: { "content-type": "application/json", cookie: `${DRIVER_COOKIE}=${cookie}`, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get("set-cookie")?.match(new RegExp(`${DRIVER_COOKIE}=([^;]*)`));
    if (set) cookie = set[1]!;
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  await app("POST", "/driver/auth/login", { phone, pin: made.pin });
  expect((await app("POST", "/driver/shift", {})).status).toBe(201);
  return { id: made.id, app };
}

let ref = 0;
const order = async (paymentType: OrderInput["paymentType"]) => {
  const o: OrderInput = { source: "foodics", externalRef: `RUN-${++ref}`, branchId: seed.branchA.id, channel: "delivery", state: "accepted", placedAt: new Date().toISOString(), subtotal: 10000, deliveryFee: 1000, total: 11000, paymentType, customer: { name: "Mona", phone: "0100 555 6666" }, address: { text: "12 Roushdy St", area: "Roushdy", lat: 31.22, lng: 29.94 }, items: [{ name: "Filetto", quantity: 1, unitPrice: 10000 }] };
  const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, o, pos);
  return (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!;
};

describe("Driver run screens", () => {
  it("shows only locked runs, with ordered stops and just what each stop needs", async () => {
    const driver = await driverOnShift("Ahmed", "01011112222");
    const a = await order("cash");
    const b = await order("online");
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId: driver.id, taskIds: [a.id, b.id] });

    // Planned (soft) work never reaches the driver.
    expect((await driver.app("GET", "/driver/runs")).json).toEqual({ runs: [] });
    expect((await driver.app("POST", `/driver/tasks/${a.id}/actions`, { action: "PICK_UP", opId: op() })).status).toBe(404);

    await dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: 1 });
    const { runs } = (await driver.app("GET", "/driver/runs")).json as { runs: any[] };
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ id: runId, state: "locked" });
    const stops = runs[0].stops;
    expect(stops.map((s: { kind: string }) => s.kind)).toEqual(["pickup", "dropoff", "dropoff"]);
    expect(stops[0].branch.id).toBe(seed.branchA.id);
    expect(stops[0].tasks.map((t: { id: string }) => t.id).sort()).toEqual([a.id, b.id].sort());
    const cash = stops.find((s: any) => s.task?.id === a.id);
    expect(cash).toMatchObject({ task: { codAmount: 11000, paymentType: "cash", state: "assigned", pinNeeded: false }, customer: { name: "Mona" }, address: { text: "12 Roushdy St", area: "Roushdy", lat: 31.22 } });
    expect(stops.find((s: any) => s.task?.id === b.id).task.codAmount).toBe(0);

    // Another driver can't see or touch these orders.
    const other = await driverOnShift("Karim", "01033334444");
    expect((await other.app("GET", "/driver/runs")).json).toEqual({ runs: [] });
    expect((await other.app("POST", `/driver/tasks/${a.id}/actions`, { action: "PICK_UP", opId: op() })).status).toBe(404);
  });

  it("takes the driver from pickup to delivered, refusing stale screens and wrong PINs", async () => {
    await accounts.owner("PUT", "/dispatch/settings", { key: "dispatch.pin_rule", level: "branch", scopeId: seed.branchA.id, value: "always" });
    const driver = await driverOnShift("Hossam", "01055556666");
    const t = await order("cash");
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId: driver.id, taskIds: [t.id] });
    await dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: 1 });
    const step = (action: string, pin?: string) => driver.app("POST", `/driver/tasks/${t.id}/actions`, { action, pin, opId: op() });

    expect((await step("FAIL_DELIVERY")).status).toBe(400);
    expect((await driver.app("POST", `/driver/tasks/${t.id}/actions`, { action: "ARRIVE_PICKUP" })).status).toBe(400);
    const arrived = await step("ARRIVE_PICKUP");
    expect(arrived.json).toMatchObject({ state: "at_pickup" });
    // A step that no longer fits the order is refused.
    expect((await step("ARRIVE_CUSTOMER")).status).toBe(409);
    const picked = await step("PICK_UP");
    expect(picked.json.state).toBe("picked_up");

    const run = ((await driver.app("GET", "/driver/runs")).json.runs as any[])[0];
    expect(run.state).toBe("active");
    const drop = run.stops.find((s: any) => s.kind === "dropoff");
    expect(drop.task.pinNeeded).toBe(true);
    const row = (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, t.id)))[0]!;
    // The driver never sees the PIN itself.
    expect(JSON.stringify(run)).not.toContain(`"${row.deliveryPin}"`);

    const there = await step("ARRIVE_CUSTOMER");
    expect(there.json.state).toBe("at_customer");
    expect((await step("COMPLETE_DELIVERY")).status).toBe(422);
    const wrong = row.deliveryPin === "0000" ? "1111" : "0000";
    expect((await step("COMPLETE_DELIVERY", wrong)).status).toBe(422);
    const done = await step("COMPLETE_DELIVERY", row.deliveryPin!);
    expect(done.json.state).toBe("delivered");

    // The run is finished and leaves the driver's screen; the cash is on their shift; the driver is the actor.
    expect((await driver.app("GET", "/driver/runs")).json).toEqual({ runs: [] });
    const cod = await dbHandle.db.select().from(schema.dispatchCodEntries).where(eq(schema.dispatchCodEntries.deliveryTaskId, t.id));
    expect(cod).toMatchObject([{ kind: "collected", amount: 11000, driverId: driver.id }]);
    const events = await dbHandle.db.select().from(schema.coreEvents).where(eq(schema.coreEvents.entityId, t.orderId));
    expect(events.find((e) => e.type === "DELIVERY_COMPLETED")!.actorKind).toBe("staff");
    await accounts.owner("PUT", "/dispatch/settings", { key: "dispatch.pin_rule", level: "branch", scopeId: seed.branchA.id, value: "never" });
  });

  it("lets the driver report problems from a fixed list, once, about their own orders or themselves", async () => {
    const driver = await driverOnShift("Tamer", "01077778888");
    const t = await order("cash");
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId: driver.id, taskIds: [t.id] });
    await dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: 1 });

    expect((await driver.app("GET", "/driver/cash")).json).toEqual({ held: 0, pending: 11000 });
    expect((await driver.app("POST", "/driver/issues", { issue: "flat_tyre" })).status).toBe(400);
    expect((await driver.app("POST", "/driver/issues", { issue: "customer_unreachable" })).status).toBe(400);

    const first = await driver.app("POST", "/driver/issues", { issue: "customer_unreachable", deliveryTaskId: t.id, note: "  Rang twice  " });
    expect(first.status).toBe(201);
    expect(first.json).toMatchObject({ category: "customer_unreachable", state: "open" });
    // Tapping again doesn't put a second one on the board.
    const again = await driver.app("POST", "/driver/issues", { issue: "customer_unreachable", deliveryTaskId: t.id });
    expect(again).toMatchObject({ status: 200, json: { id: first.json.id } });
    const board = await dispatcher<{ id: number; category: string; deliveryTaskId: string | null; driverId: string | null; details: string | null }[]>("GET", `/dispatch/branches/${seed.branchA.id}/exceptions`);
    expect(board.find((e) => e.id === first.json.id)).toMatchObject({ deliveryTaskId: t.id, driverId: driver.id, details: "Rang twice" });

    // Someone else's order is out of reach.
    const other = await driverOnShift("Yasser", "01099990000");
    expect((await other.app("POST", "/driver/issues", { issue: "order_damaged", deliveryTaskId: t.id })).status).toBe(404);

    const crash = await driver.app("POST", "/driver/issues", { issue: "accident" });
    expect(crash.status).toBe(201);
    const row = (await dbHandle.db.select().from(schema.dispatchExceptions).where(eq(schema.dispatchExceptions.id, crash.json.id)))[0]!;
    expect(row).toMatchObject({ category: "driver_breakdown", severity: "critical", driverId: driver.id, details: "Accident or safety problem" });
  });

  it("tells the driver's app live when dispatch commits, changes or takes away their work, and never about plans", async () => {
    const driver = await driverOnShift("Nader", "01012121212");
    const topic = `driver:${driver.id}`;
    // Only the signed-in driver, and only as a WebSocket, on their own topic.
    expect((await driver.app("GET", "/driver/live")).status).toBe(426);
    expect((await driver.app("GET", "/driver/live", undefined, { upgrade: "websocket" })).status).toBe(200);
    expect(connected.at(-1)).toBe(topic);

    const a = await order("cash");
    const b = await order("online");
    published.length = 0;
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId: driver.id, taskIds: [a.id, b.id] });
    expect(heard(topic)).toEqual([]);

    await dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: 1 });
    expect(heard(topic)).toEqual([{ type: "changed" }]);

    published.length = 0;
    const run = await dispatcher<{ run: { version: number } }>("GET", `/dispatch/runs/${runId}`);
    await accounts.owner("POST", `/dispatch/runs/${runId}/tasks/${b.id}/remove`, { version: run.run.version, reason: "Customer cancelled" });
    expect(heard(topic)).toEqual([{ type: "changed" }]);
    // Nothing on it about other drivers or customers.
    expect(published.filter((p) => p.topic.startsWith("driver:")).map((p) => p.topic)).toEqual([topic]);

    // A break or clock-out from the console reaches the app too.
    const shift = (await dbHandle.db.select().from(schema.dispatchShifts).where(eq(schema.dispatchShifts.driverId, driver.id)))[0]!;
    published.length = 0;
    await dispatcher("POST", `/dispatch/shifts/${shift.id}/actions`, { action: "START_BREAK" });
    expect(heard(topic)).toEqual([{ type: "changed" }]);
  });

  it("does a step sent twice once, keeps the time it was taken offline, and puts late clashes on the board", async () => {
    const driver = await driverOnShift("Sameh", "01014141414");
    const t = await order("online");
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId: driver.id, taskIds: [t.id] });
    await dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: 1 });
    const send = (action: string, opId: string, occurredAt?: string) => driver.app("POST", `/driver/tasks/${t.id}/actions`, { action, opId, occurredAt });

    // Taken offline four minutes ago, sent twice when the signal came back.
    const pickedAt = new Date(Date.now() - 4 * 60_000).toISOString();
    const once = op();
    const first = await send("PICK_UP", once, pickedAt);
    expect(first).toMatchObject({ status: 200, json: { state: "picked_up" } });
    const second = await send("PICK_UP", once, pickedAt);
    expect(second).toMatchObject({ status: 200, json: { state: "picked_up", version: first.json.version, replayed: true } });
    const row = (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, t.id)))[0]!;
    expect(row.pickedUpAt!.toISOString()).toBe(pickedAt);
    const events = await dbHandle.db.select().from(schema.coreEvents).where(eq(schema.coreEvents.entityId, t.orderId));
    expect(events.filter((e) => e.type === "ORDER_PICKED_UP").map((e) => e.occurredAt.toISOString())).toEqual([pickedAt]);
    const kept = await dbHandle.db.select().from(schema.dispatchDriverOperations).where(eq(schema.dispatchDriverOperations.opId, once));
    expect(kept).toHaveLength(1);
    expect(kept[0]!.occurredAt.toISOString()).toBe(pickedAt);

    // Too old, or from the future, is refused outright.
    expect((await send("ARRIVE_CUSTOMER", op(), new Date(Date.now() - 13 * 3_600_000).toISOString())).status).toBe(400);
    expect((await send("ARRIVE_CUSTOMER", op(), new Date(Date.now() + 10 * 60_000).toISOString())).status).toBe(400);

    // Dispatch cancelled the order while the phone was offline: the late step isn't dropped silently.
    await dbHandle.db.update(schema.dispatchDeliveryTasks).set({ deliveryState: "cancelled" }).where(eq(schema.dispatchDeliveryTasks.id, t.id));
    await dbHandle.db.update(schema.dispatchAssignments).set({ state: "cancelled" }).where(eq(schema.dispatchAssignments.deliveryTaskId, t.id));
    const late = await send("COMPLETE_DELIVERY", op(), new Date(Date.now() - 3 * 60_000).toISOString());
    expect(late).toMatchObject({ status: 202, json: { applied: false, conflict: true } });
    const board = await dbHandle.db.select().from(schema.dispatchExceptions).where(eq(schema.dispatchExceptions.deliveryTaskId, t.id));
    expect(board).toMatchObject([{ category: "offline_conflict", driverId: driver.id, state: "open" }]);
    // A fresh tap on a stale screen is just refused, nothing on the board.
    expect((await send("COMPLETE_DELIVERY", op())).status).toBe(404);
    expect(await dbHandle.db.select().from(schema.dispatchExceptions).where(eq(schema.dispatchExceptions.deliveryTaskId, t.id))).toHaveLength(1);
  });
});
