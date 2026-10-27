import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { newId } from "@crumb/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** The Drivers page's day so far over HTTP: deliveries, average time and SLA per driver. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dispatcher: ApiCall;
const drivers: Record<string, string> = {};
const pos = { kind: "integration" as const, id: "foodics" };
const branch = { lat: 31.22, lng: 29.95 };
const east1 = { lat: 31.226, lng: 29.965 };

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

const taskAt = async (externalRef: string, point: { lat: number; lng: number } | null, o: Partial<OrderInput> = {}) => {
  const input: OrderInput = {
    source: "foodics",
    externalRef,
    branchId: seed.branchA.id,
    channel: "delivery",
    state: "accepted",
    placedAt: new Date().toISOString(),
    subtotal: 20000,
    deliveryFee: 1500,
    total: 21500,
    paymentType: "card",
    customer: { name: `Guest ${externalRef}`, phone: `0100 000 ${externalRef.replace(/\D/g, "").padStart(4, "0")}` },
    address: { text: `${externalRef} street`, lat: point?.lat ?? null, lng: point?.lng ?? null },
    items: [{ name: "Filetto", quantity: 1, unitPrice: 20000 }],
    ...o,
  };
  const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, input, pos);
  return (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!;
};

const addDriver = async (name: string, at: { lat: number; lng: number } | null) => {
  const staffId = newId("staff");
  await dbHandle.db.insert(schema.coreStaff).values({ id: staffId, organizationId: accounts.orgId, name });
  const id = (await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", { staffId, homeBranchId: seed.branchA.id })).id;
  await dispatcher("POST", `/dispatch/drivers/${id}/shifts`, { branchId: seed.branchA.id });
  if (at) await dispatcher("POST", `/dispatch/drivers/${id}/locations`, { points: [{ ...at, recordedAt: new Date().toISOString() }] });
  drivers[name] = id;
  return id;
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email: "dispatcher@local.test", name: "dispatcher", grants: [{ roleId: roles.find((r) => r.starterKey === "dispatcher")!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
  dispatcher = client(api, await acceptInvite(api, tokenFromEmail(mailer, "dispatcher@local.test", "invite"), LOCAL_PASSWORD));
  const locationId = newId("location");
  await dbHandle.db.insert(schema.coreLocations).values({ id: locationId, organizationId: accounts.orgId, nameEn: "Roushdy", nameAr: "رشدي", ...branch });
  await dbHandle.db.insert(schema.coreBranchLocations).values({ branchId: seed.branchA.id, locationId });
});
afterAll(() => dbHandle.close());

type Day = { driverId: string; delivered: number; avgMinutes: number | null; onTimePct: number | null };
const midnight = () => new Date(new Date().setHours(0, 0, 0, 0)).toISOString();
const days = (since = midnight(), branchId = seed.branchA.id) => dispatcher<Day[]>("GET", `/dispatch/branches/${branchId}/driver-stats?since=${encodeURIComponent(since)}`);

const deliver = async (driverId: string, refs: string[], placedMinutesAgo: number) => {
  const tasks = [];
  for (const ref of refs) tasks.push(await taskAt(ref, east1, { placedAt: new Date(Date.now() - placedMinutesAgo * 60_000).toISOString() }));
  const run = (await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: tasks.map((t) => t.id) })).id;
  await dispatcher("POST", `/dispatch/runs/${run}/actions`, { action: "LOCK", version: 1 });
  const version = async (id: string) => (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, id)))[0]!.version;
  for (const t of tasks) await dispatcher("POST", `/dispatch/tasks/${t.id}/actions`, { action: "PICK_UP", version: await version(t.id) });
  for (const t of tasks) await dispatcher("POST", `/dispatch/tasks/${t.id}/actions`, { action: "COMPLETE_DELIVERY", version: await version(t.id) });
  return tasks;
};

describe("Drivers' day so far", () => {
  it("counts each driver's deliveries since midnight, their average time and how many were inside the SLA", async () => {
    const ahmed = await addDriver("Ahmed", branch);
    const karim = await addDriver("Karim", branch);
    const [late] = await deliver(ahmed, ["D1", "D2"], 30);
    // One of Ahmed's two arrived after its target.
    await dbHandle.db.update(schema.dispatchDeliveryTasks).set({ slaTargetAt: new Date(Date.now() - 60_000) }).where(eq(schema.dispatchDeliveryTasks.id, late!.id));

    const list = await days();
    expect(list.find((d) => d.driverId === ahmed)).toEqual({ driverId: ahmed, delivered: 2, avgMinutes: 30, onTimePct: 50 });
    expect(list.find((d) => d.driverId === karim)).toEqual({ driverId: karim, delivered: 0, avgMinutes: null, onTimePct: null });
  });

  it("leaves out deliveries before the day began", async () => {
    const ahmed = drivers.Ahmed!;
    expect((await days(new Date(Date.now() + 60_000).toISOString())).find((d) => d.driverId === ahmed)!.delivered).toBe(0);
  });

  it("needs a date and dispatch access to the branch", async () => {
    expect(await status(dispatcher("GET", `/dispatch/branches/${seed.branchA.id}/driver-stats?since=soon`))).toBe(400);
    expect(await status(days(midnight(), seed.branchB.id))).toBe(403);
  });
});
