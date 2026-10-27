import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { predictedDeliveryAt, queueOf, readyWaitMinutes, rescueCause, slaSnapshot, slaStatus } from "@crumb/dispatch";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { openTasks } from "../apps/api/src/dispatch";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Dispatch SLA, readiness and rescue (PRD sections 11, 13, 14, 32, 57). */
const at = (hhmm: string) => new Date(`2026-10-24T${hhmm}:00Z`);
const timing = { deliveryState: "planning", kitchenState: "preparing", predictedReadyAt: at("19:15"), readyAt: null, pickedUpAt: null };

describe("SLA rules", () => {
  const snap = slaSnapshot(at("19:00"), { targetMinutes: 40, warningMinutes: 10, criticalMinutes: 5 });

  it("counts time remaining to the target through warning, critical and late", () => {
    expect(snap).toEqual({ targetAt: at("19:40"), warningAt: at("19:30"), criticalAt: at("19:35") });
    expect(slaStatus(snap, at("19:10"))).toEqual({ state: "healthy", remainingMinutes: 30 });
    expect(slaStatus(snap, at("19:32"))).toEqual({ state: "warning", remainingMinutes: 8 });
    expect(slaStatus(snap, at("19:38"))).toEqual({ state: "critical", remainingMinutes: 2 });
    expect(slaStatus(snap, at("19:43"))).toEqual({ state: "late", remainingMinutes: -3 });
    // A delivered order keeps the state it was delivered in.
    expect(slaStatus(snap, at("21:00"), at("19:20")).state).toBe("healthy");
    // Critical never comes before Warning, even if the settings say so.
    const odd = slaSnapshot(at("19:00"), { targetMinutes: 40, warningMinutes: 2, criticalMinutes: 8 });
    expect(odd.warningAt <= odd.criticalAt).toBe(true);
  });

  it("predicts delivery from readiness and flags orders that need rescuing", () => {
    expect(predictedDeliveryAt(timing, at("19:05"), 15)).toEqual(at("19:30"));
    // A late kitchen pushes delivery; a prediction in the past counts from now.
    expect(predictedDeliveryAt(timing, at("19:20"), 15)).toEqual(at("19:35"));
    expect(predictedDeliveryAt({ ...timing, pickedUpAt: at("19:25") }, at("19:26"), 15)).toEqual(at("19:40"));

    expect(rescueCause(slaStatus(snap, at("19:05")), at("19:30"), snap, null, 10)).toBeNull();
    expect(rescueCause(slaStatus(snap, at("19:05")), at("19:45"), snap, null, 10)).toBe("predicted_late");
    expect(rescueCause(slaStatus(snap, at("19:36")), at("19:39"), snap, null, 10)).toBe("sla_critical");
    const ready = { ...timing, kitchenState: "ready", readyAt: at("19:10") };
    expect(readyWaitMinutes(ready, at("19:22"))).toBe(12);
    expect(rescueCause(slaStatus(snap, at("19:22")), at("19:37"), snap, 12, 10)).toBe("ready_wait");
  });

  it("puts each order in its most urgent console queue", () => {
    expect(queueOf(timing, null)).toBe("preparing");
    expect(queueOf({ ...timing, kitchenState: "ready" }, null)).toBe("ready_unassigned");
    expect(queueOf({ ...timing, deliveryState: "assigned", kitchenState: "ready" }, null)).toBe("assigned");
    expect(queueOf({ ...timing, deliveryState: "picked_up" }, null)).toBe("on_route");
    expect(queueOf({ ...timing, deliveryState: "assigned" }, "predicted_late")).toBe("at_risk");
    // A scheduled order not yet due waits in Scheduled, unless a driver already has it.
    expect(queueOf({ ...timing, kitchenState: "queued" }, null, true)).toBe("scheduled");
    expect(queueOf({ ...timing, deliveryState: "assigned" }, null, true)).toBe("assigned");
  });
});

const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
const pos = { kind: "integration" as const, id: "foodics" };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
});
afterAll(() => dbHandle.close());

const order = (externalRef: string): OrderInput => ({ source: "foodics", externalRef, branchId: seed.branchA.id, channel: "delivery", state: "accepted", placedAt: "2026-10-24T19:00:00Z", subtotal: 10000, deliveryFee: 1000, total: 11000, paymentType: "cash", customer: { name: "Mona", phone: "0100 123 4567" }, address: { text: "Roushdy" }, items: [{ name: "Filetto", quantity: 1, unitPrice: 10000 }] });
const taskOf = async (ref: string) => {
  const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, order(ref), pos);
  return (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!;
};

describe("SLA on delivery tasks", () => {
  it("snapshots the branch's SLA when the task is created, and later policy changes leave it alone", async () => {
    await accounts.owner("PUT", "/dispatch/settings", { level: "branch", scopeId: seed.branchA.id, key: "dispatch.sla_target_minutes", value: 30 });
    const first = await taskOf("S-1");
    expect(first.slaTargetAt).toEqual(at("19:30"));
    expect(first.predictedReadyAt).toEqual(at("19:15"));

    await accounts.owner("PUT", "/dispatch/settings", { level: "branch", scopeId: seed.branchA.id, key: "dispatch.sla_target_minutes", value: 60 });
    const second = await taskOf("S-2");
    expect(second.slaTargetAt).toEqual(at("20:00"));
    // Re-sending the first order doesn't move its SLA.
    expect((await taskOf("S-1")).slaTargetAt).toEqual(at("19:30"));
  });

  it("shows SLA state, predicted delivery and queue in the live queue", async () => {
    const rows = await openTasks(dbHandle.db, accounts.orgId, seed.branchA.id, at("19:20"));
    const byRef = Object.fromEntries(rows.map((r) => [r.order.externalRef, r]));
    // Due 19:30 but predicted 19:35 (ready 19:20 + 15 min travel): at risk.
    expect(byRef["S-1"]).toMatchObject({ sla: { state: "warning", remainingMinutes: 10 }, rescue: "predicted_late", queue: "at_risk" });
    expect(byRef["S-1"]!.predictedDeliveryAt).toEqual(at("19:35"));
    expect(byRef["S-2"]).toMatchObject({ sla: { state: "healthy", remainingMinutes: 40 }, rescue: null, queue: "preparing" });
  });

  it("takes the kitchen's predicted-ready time while the food is still being prepared", async () => {
    const t = (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).innerJoin(schema.coreOrders, eq(schema.coreOrders.id, schema.dispatchDeliveryTasks.orderId)).where(eq(schema.coreOrders.externalRef, "S-2")))[0]!.delivery_tasks;
    const v = await accounts.owner<{ version: number }>("POST", `/dispatch/tasks/${t.id}/predicted-ready`, { at: "2026-10-24T19:50:00Z", version: t.version });
    const rows = await openTasks(dbHandle.db, accounts.orgId, seed.branchA.id, at("19:20"));
    // Ready 19:50 + 15 min travel misses the 20:00 target.
    expect(rows.find((r) => r.task.id === t.id)).toMatchObject({ rescue: "predicted_late", queue: "at_risk" });
    await accounts.owner("POST", `/dispatch/tasks/${t.id}/kitchen`, { action: "MARK_READY", version: v.version });
    await expect(accounts.owner("POST", `/dispatch/tasks/${t.id}/predicted-ready`, { at: "2026-10-24T19:55:00Z", version: v.version + 1 })).rejects.toMatchObject({ status: 409 });
  });

  it("times a scheduled order from when it's wanted, and keeps it in Scheduled until it's due", async () => {
    // Target 60 min (set above), prep 15: wanted at 22:00, so due 22:00, ready 21:15, and live from 20:45.
    const scheduled = async (when: string) => {
      const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, { ...order("S-3"), scheduledFor: `2026-10-24T${when}:00Z` }, pos);
      return (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!;
    };
    const t = await scheduled("22:00");
    expect(t).toMatchObject({ slaTargetAt: at("22:00"), predictedReadyAt: at("21:15") });
    const row = async (now: Date) => (await openTasks(dbHandle.db, accounts.orgId, seed.branchA.id, now)).find((r) => r.task.id === t.id)!;
    expect(await row(at("19:20"))).toMatchObject({ queue: "scheduled", rescue: null, order: { scheduledFor: at("22:00") } });
    expect(await row(at("20:44"))).toMatchObject({ queue: "scheduled" });
    expect(await row(at("20:46"))).toMatchObject({ queue: "preparing", rescue: null });

    // Moved to 23:00 before the kitchen starts on it: its timing moves too.
    const moved = await scheduled("23:00");
    expect(moved).toMatchObject({ slaTargetAt: at("23:00"), predictedReadyAt: at("22:15"), version: t.version + 1 });
    await expect(ingestOrder(dbHandle.db, accounts.orgId, { ...order("S-4"), scheduledFor: "tomorrow" }, pos)).rejects.toMatchObject({ status: 400 });
  });
});
