import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { newId } from "@crumb/core";
import { codHeadroom, codLimitWarning, exceptionTransition, reconcile, resolutionsFor, severityOf } from "@crumb/dispatch";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Dispatch cash on delivery (limits, ledger, shift close) and structured delivery exceptions. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dispatcher: ApiCall;
let supervisor: ApiCall;
let driverId: string;
let shiftId: string;
const pos = { kind: "integration" as const, id: "foodics" };

const invite = async (email: string, roleKey: string) => {
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roles.find((r) => r.starterKey === roleKey)!.id, scopeType: "brand", scopeId: seed.brandId }] });
  return client(api, await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD));
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
  dispatcher = await invite("dispatcher@local.test", "dispatcher");
  supervisor = await invite("supervisor@local.test", "dispatch_supervisor");
  const staffId = newId("staff");
  await dbHandle.db.insert(schema.coreStaff).values({ id: staffId, organizationId: accounts.orgId, name: "Ahmed" });
  driverId = (await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", { staffId, homeBranchId: seed.branchA.id })).id;
  shiftId = (await dispatcher<{ id: string }>("POST", `/dispatch/drivers/${driverId}/shifts`, { branchId: seed.branchA.id })).id;
});
afterAll(() => dbHandle.close());

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);
const audited = (action: string) => dbHandle.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, action));
const taskRow = async (id: string) => (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, id)))[0]!;

let ref = 0;
/** A cash delivery order at branch A: the driver collects 11000 at the door. */
const cashTask = async (paymentType: OrderInput["paymentType"] = "cash") => {
  const o: OrderInput = { source: "foodics", externalRef: `COD-${++ref}`, branchId: seed.branchA.id, channel: "delivery", state: "accepted", placedAt: "2026-10-24T19:00:00Z", subtotal: 10000, deliveryFee: 1000, total: 11000, paymentType, customer: { name: "Mona", phone: "0100 123 4567" }, address: { text: "Roushdy" }, items: [{ name: "Filetto", quantity: 1, unitPrice: 10000 }] };
  const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, o, pos);
  return (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!.id;
};

const deliver = async (taskId: string) => {
  const picked = await dispatcher<{ version: number }>("POST", `/dispatch/tasks/${taskId}/actions`, { action: "PICK_UP", version: (await taskRow(taskId)).version });
  await dispatcher("POST", `/dispatch/tasks/${taskId}/actions`, { action: "COMPLETE_DELIVERY", version: picked.version });
};

describe("COD and exception rules", () => {
  it("works out headroom, the hard-limit warning and the shift count", () => {
    expect(codHeadroom(null, 5000)).toBeNull();
    expect(codHeadroom(5000, 6000)).toBe(0);
    expect(codLimitWarning(5000, 1420, 3000)).toBeNull();
    expect(codLimitWarning(5000, 1420, 4000)).toMatch(/over their limit of 5000/);
    expect(codLimitWarning(null, 99999, 99999)).toBeNull();
    // The PRD's example: 5,740 collected, 320 returned, 5,420 handed in.
    expect(reconcile({ collected: 5740, returned: 320, deposited: 0 }, 5420)).toMatchObject({ expected: 5420, difference: 0, balanced: true });
    expect(reconcile({ collected: 5740, returned: 320, deposited: 1000 }, 4000)).toMatchObject({ expected: 4420, difference: -420, balanced: false });
  });

  it("keeps each category's alert level as a floor and only moves exceptions forward", () => {
    expect(severityOf("driver_breakdown")).toBe("critical");
    expect(severityOf("gps_lost", "information")).toBe("warning");
    expect(severityOf("gps_lost", "critical")).toBe("critical");
    expect(resolutionsFor("customer_unreachable")).toEqual(["delivered_after_wait", "retried", "returned_to_branch", "cancelled", "other"]);
    expect(exceptionTransition("open", "ACKNOWLEDGE")).toBe("acknowledged");
    expect(exceptionTransition("acknowledged", "RESOLVE")).toBe("resolved");
    expect(exceptionTransition("resolved", "ACKNOWLEDGE")).toBeNull();
  });
});

describe("Dispatch cash on delivery", () => {
  it("changes a driver's cash limit only with dispatch.cod.limit, and audits it", async () => {
    expect(await status(supervisor("PUT", `/dispatch/drivers/${driverId}/cod-limit`, { codLimit: 15000 }))).toBe(403);
    expect(await status(accounts.owner("PUT", `/dispatch/drivers/${driverId}/cod-limit`, { codLimit: -1 }))).toBe(400);
    await accounts.owner("PUT", `/dispatch/drivers/${driverId}/cod-limit`, { codLimit: 15000 });
    const [entry] = await audited("dispatch.cod.limit");
    expect(entry).toMatchObject({ entityId: driverId, before: { codLimit: null }, after: { codLimit: 15000 } });
    expect(await dispatcher("GET", `/dispatch/drivers/${driverId}/cod`)).toMatchObject({ limit: 15000, held: 0, pending: 0, exposure: 0, headroom: 15000 });
  });

  it("refuses to commit COD over the hard limit unless a supervisor overrides with a reason", async () => {
    const a = await cashTask();
    const b = await cashTask();
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: [a, b] });
    // 22000 of cash against a 15000 limit.
    expect(await status(dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: 1 }))).toBe(409);
    expect(await status(dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: 1, override: true, reason: "Rush hour" }))).toBe(403);
    expect(await status(supervisor("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: 1, override: true }))).toBe(400);
    await supervisor("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: 1, override: true, reason: "Rush hour" });
    const [entry] = await audited("dispatch.cod.override");
    expect(entry!.after).toMatchObject({ reason: "Rush hour", runId });
    expect(await dispatcher("GET", `/dispatch/drivers/${driverId}/cod`)).toMatchObject({ held: 0, pending: 22000, exposure: 22000, headroom: 0 });

    // A prepaid order carries no cash, so it can still join the locked run.
    const card = await cashTask("card");
    const run = await dispatcher<{ run: { version: number } }>("GET", `/dispatch/runs/${runId}`);
    expect(await status(dispatcher("POST", `/dispatch/runs/${runId}/tasks`, { taskId: card, version: run.run.version }))).toBe(200);
    // Another cash order can't.
    const more = await cashTask();
    const again = await dispatcher<{ run: { version: number } }>("GET", `/dispatch/runs/${runId}`);
    expect(await status(dispatcher("POST", `/dispatch/runs/${runId}/tasks`, { taskId: more, version: again.run.version }))).toBe(409);

    // Cash is collected as each COD order is delivered.
    await deliver(a);
    expect(await dispatcher("GET", `/dispatch/drivers/${driverId}/cod`)).toMatchObject({ held: 11000, pending: 11000 });
    await deliver(b);
    await deliver(card);
    expect(await dispatcher("GET", `/dispatch/drivers/${driverId}/cod`)).toMatchObject({ held: 22000, pending: 0 });
    expect((await dispatcher<{ driverId: string; held: number }[]>("GET", `/dispatch/branches/${seed.branchA.id}/cod`)).find((d) => d.driverId === driverId)!.held).toBe(22000);
  });

  it("records cash returned and dropped at the branch, never more than the driver holds", async () => {
    expect(await status(dispatcher("POST", `/dispatch/drivers/${driverId}/cod/entries`, { kind: "returned", amount: 320 }))).toBe(400);
    expect(await status(dispatcher("POST", `/dispatch/drivers/${driverId}/cod/entries`, { kind: "deposited", amount: 999999 }))).toBe(409);
    expect(await status(dispatcher("POST", `/dispatch/drivers/${driverId}/cod/entries`, { kind: "collected", amount: 100 }))).toBe(400);
    await dispatcher("POST", `/dispatch/drivers/${driverId}/cod/entries`, { kind: "returned", amount: 320, reason: "Missing drink refunded" });
    await dispatcher("POST", `/dispatch/drivers/${driverId}/cod/entries`, { kind: "deposited", amount: 10000 });
    expect(await dispatcher("GET", `/dispatch/drivers/${driverId}/cod`)).toMatchObject({ held: 11680 });
    expect(await audited("dispatch.cod.returned")).toHaveLength(1);
  });

  it("ends a shift that handled cash only after a balanced or approved count", async () => {
    expect(await status(dispatcher("POST", `/dispatch/shifts/${shiftId}/actions`, { action: "END_SHIFT" }))).toBe(409);
    const cod = await dispatcher<{ totals: unknown; expected: number; entries: unknown[] }>("GET", `/dispatch/shifts/${shiftId}/cod`);
    expect(cod).toMatchObject({ totals: { collected: 22000, returned: 320, deposited: 10000 }, expected: 11680 });
    expect(cod.entries).toHaveLength(4);

    // Handed in 11,000 of 11,680: a difference needs notes, then approval with dispatch.cod.close.
    expect(await status(dispatcher("POST", `/dispatch/shifts/${shiftId}/reconciliation`, { submitted: 11000 }))).toBe(400);
    const counted = await dispatcher<{ state: string; difference: number; version: number }>("POST", `/dispatch/shifts/${shiftId}/reconciliation`, { submitted: 11000, notes: "Driver says a customer was short" });
    expect(counted).toMatchObject({ state: "discrepancy", difference: -680, expected: 11680 });
    expect(await status(dispatcher("POST", `/dispatch/shifts/${shiftId}/actions`, { action: "END_SHIFT" }))).toBe(409);
    expect(await status(supervisor("POST", `/dispatch/shifts/${shiftId}/reconciliation/approve`, { version: counted.version, notes: "Accepted" }))).toBe(403);
    expect(await status(accounts.owner("POST", `/dispatch/shifts/${shiftId}/reconciliation/approve`, { version: counted.version }))).toBe(400);
    expect(await status(accounts.owner("POST", `/dispatch/shifts/${shiftId}/reconciliation/approve`, { version: counted.version + 5, notes: "Accepted" }))).toBe(409);
    expect(await accounts.owner("POST", `/dispatch/shifts/${shiftId}/reconciliation/approve`, { version: counted.version, notes: "Accepted, deducted from pay" })).toMatchObject({ state: "approved" });
    expect(await status(dispatcher("POST", `/dispatch/shifts/${shiftId}/reconciliation`, { submitted: 11680 }))).toBe(409);
    expect(await dispatcher("POST", `/dispatch/shifts/${shiftId}/actions`, { action: "END_SHIFT" })).toEqual({ state: "ended" });
    expect(await audited("dispatch.cod.reconcile")).toHaveLength(1);
    expect(await audited("dispatch.cod.close")).toHaveLength(1);
  });

  it("ends a balanced shift at once, and one with no cash without a count", async () => {
    const s = (await dispatcher<{ id: string }>("POST", `/dispatch/drivers/${driverId}/shifts`, { branchId: seed.branchA.id })).id;
    expect(await dispatcher("POST", `/dispatch/shifts/${s}/actions`, { action: "END_SHIFT" })).toEqual({ state: "ended" });
    const s2 = (await dispatcher<{ id: string }>("POST", `/dispatch/drivers/${driverId}/shifts`, { branchId: seed.branchA.id })).id;
    const t = await cashTask();
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: [t] });
    await dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: 1 });
    await deliver(t);
    expect(await dispatcher("POST", `/dispatch/shifts/${s2}/reconciliation`, { submitted: 11000 })).toMatchObject({ state: "balanced", difference: 0 });
    expect(await dispatcher("POST", `/dispatch/shifts/${s2}/actions`, { action: "END_SHIFT" })).toEqual({ state: "ended" });
  });
});

describe("Dispatch exceptions", () => {
  let taskId: string;
  let runId: string;

  it("opens a structured exception against an order, filled in with its run and driver, once", async () => {
    await dispatcher("POST", `/dispatch/drivers/${driverId}/shifts`, { branchId: seed.branchA.id });
    taskId = await cashTask();
    runId = (await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: [taskId] })).id;
    expect(await status(dispatcher("POST", "/dispatch/exceptions", { category: "teleport_failed", deliveryTaskId: taskId }))).toBe(400);
    expect(await status(dispatcher("POST", "/dispatch/exceptions", { category: "customer_unreachable" }))).toBe(400);
    expect(await status(dispatcher("POST", "/dispatch/exceptions", { category: "customer_unreachable", deliveryTaskId: "dtk_doesnotexist" }))).toBe(404);
    const first = await dispatcher<{ id: number; severity: string; runId: string; driverId: string; branchId: string; recommendedAction: string; state: string }>("POST", "/dispatch/exceptions", { category: "customer_unreachable", deliveryTaskId: taskId, details: "No answer at the door" });
    expect(first).toMatchObject({ severity: "action_required", runId, driverId, branchId: seed.branchA.id, state: "open" });
    expect(first.recommendedAction).toMatch(/Call the customer/);
    const again = await dispatcher<{ id: number }>("POST", "/dispatch/exceptions", { category: "customer_unreachable", deliveryTaskId: taskId });
    expect(again.id).toBe(first.id);
    expect(await audited("dispatch.exception.open")).toHaveLength(1);
  });

  it("lists the branch's exceptions most severe first", async () => {
    await dispatcher("POST", "/dispatch/exceptions", { category: "driver_breakdown", driverId, details: "Flat tyre" });
    const list = await dispatcher<{ category: string; severity: string }[]>("GET", `/dispatch/branches/${seed.branchA.id}/exceptions`);
    expect(list.map((e) => e.category)).toEqual(["driver_breakdown", "customer_unreachable"]);
    expect(await dispatcher<unknown[]>("GET", `/dispatch/branches/${seed.branchB.id}/exceptions`)).toHaveLength(0);
    expect(await status(dispatcher("GET", "/dispatch/exceptions/999999"))).toBe(404);
  });

  it("acknowledges and resolves with a known resolution; critical ones need a supervisor", async () => {
    const list = await dispatcher<{ id: number; category: string; version: number }[]>("GET", `/dispatch/branches/${seed.branchA.id}/exceptions`);
    const breakdown = list.find((e) => e.category === "driver_breakdown")!;
    const unreachable = list.find((e) => e.category === "customer_unreachable")!;

    const acked = await dispatcher<{ state: string; version: number }>("POST", `/dispatch/exceptions/${breakdown.id}/actions`, { action: "ACKNOWLEDGE", version: breakdown.version });
    expect(acked.state).toBe("acknowledged");
    expect(await status(dispatcher("POST", `/dispatch/exceptions/${breakdown.id}/actions`, { action: "ACKNOWLEDGE", version: acked.version }))).toBe(409);
    expect(await status(dispatcher("POST", `/dispatch/exceptions/${breakdown.id}/actions`, { action: "RESOLVE", version: acked.version, resolution: "reassigned" }))).toBe(403);
    expect(await status(supervisor("POST", `/dispatch/exceptions/${breakdown.id}/actions`, { action: "RESOLVE", version: acked.version, resolution: "teleported" }))).toBe(400);
    expect(await status(supervisor("POST", `/dispatch/exceptions/${breakdown.id}/actions`, { action: "RESOLVE", version: breakdown.version, resolution: "reassigned" }))).toBe(409);
    expect(await supervisor("POST", `/dispatch/exceptions/${breakdown.id}/actions`, { action: "RESOLVE", version: acked.version, resolution: "reassigned", note: "Mostafa took the order" })).toMatchObject({ state: "resolved", resolution: "reassigned" });

    expect(await status(dispatcher("POST", `/dispatch/exceptions/${unreachable.id}/actions`, { action: "RESOLVE", version: unreachable.version, resolution: "other" }))).toBe(400);
    await dispatcher("POST", `/dispatch/exceptions/${unreachable.id}/actions`, { action: "RESOLVE", version: unreachable.version, resolution: "delivered_after_wait" });

    expect(await dispatcher<unknown[]>("GET", `/dispatch/branches/${seed.branchA.id}/exceptions`)).toHaveLength(0);
    expect(await dispatcher<unknown[]>("GET", `/dispatch/branches/${seed.branchA.id}/exceptions?all=1`)).toHaveLength(2);
    const [resolved] = await dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "dispatch.exception.resolve"), eq(schema.auditLog.entityId, String(breakdown.id))));
    expect(resolved!.before).toEqual({ state: "acknowledged" });
    // Once resolved, the same problem can be reported again as a new exception.
    const fresh = await dispatcher<{ id: number }>("POST", "/dispatch/exceptions", { category: "customer_unreachable", deliveryTaskId: taskId });
    expect(fresh.id).not.toBe(unreachable.id);
  });
});
