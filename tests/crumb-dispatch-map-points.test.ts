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

/** The Dispatcher Console's map points over HTTP: branches, drop-offs and runs, planned dashed or committed solid. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dispatcher: ApiCall;
const drivers: Record<string, string> = {};
let onRun: string;
const pos = { kind: "integration" as const, id: "foodics" };
const branch = { lat: 31.22, lng: 29.95 };
const east1 = { lat: 31.226, lng: 29.965 };
const east2 = { lat: 31.23, lng: 29.975 };
const west = { lat: 31.2, lng: 29.91 };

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

type MapPoints = {
  branches: { id: string; point: { lat: number; lng: number } }[];
  tasks: { id: string; point: { lat: number; lng: number } }[];
  runs: { id: string; driverId: string; state: string; stops: { kind: string; id: string; done: boolean }[] }[];
};

describe("Dispatch map points", () => {
  it("shows the branch, each order with a known drop-off, and the runs carrying them in stop order", async () => {
    const a = await taskAt("M1", east1);
    const b = await taskAt("M2", east2);
    const c = await taskAt("M3", west);
    const nowhere = await taskAt("M4", null);
    const ahmed = await addDriver("Ahmed", branch);
    const karim = await addDriver("Karim", west);
    const locked = (await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId: ahmed, taskIds: [a.id, b.id] })).id;
    await dispatcher("POST", `/dispatch/runs/${locked}/actions`, { action: "LOCK", version: 1 });
    const draft = (await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId: karim, taskIds: [c.id] })).id;

    const m = await dispatcher<MapPoints>("GET", `/dispatch/branches/${seed.branchA.id}/map/points`);
    expect(m.branches).toEqual([{ id: seed.branchA.id, point: branch }]);
    expect(m.tasks.map((t) => t.id).sort()).toEqual([a.id, b.id, c.id].sort());
    expect(m.tasks.find((t) => t.id === nowhere.id)).toBeUndefined();
    expect(m.tasks.find((t) => t.id === a.id)!.point).toEqual(east1);
    const run = (id: string) => m.runs.find((r) => r.id === id)!;
    expect(run(locked)).toMatchObject({ driverId: ahmed, state: "locked" });
    expect(run(locked).stops).toEqual([
      { kind: "pickup", id: seed.branchA.id, done: false },
      { kind: "dropoff", id: a.id, done: false },
      { kind: "dropoff", id: b.id, done: false },
    ]);
    expect(run(draft)).toMatchObject({ driverId: karim, state: "draft", stops: [{ kind: "pickup" }, { kind: "dropoff", id: c.id }] });
  });

  it("uses the customer's corrected drop-off point", async () => {
    const t = await taskAt("M5", east1);
    await dbHandle.db.update(schema.dispatchDeliveryTasks).set({ dropoffLat: 31.3, dropoffLng: 30.1 }).where(eq(schema.dispatchDeliveryTasks.id, t.id));
    const m = await dispatcher<MapPoints>("GET", `/dispatch/branches/${seed.branchA.id}/map/points`);
    expect(m.tasks.find((x) => x.id === t.id)!.point).toEqual({ lat: 31.3, lng: 30.1 });
  });

  it("marks a free driver as on the way back after a run, until they reach the branch", async () => {
    const t = await taskAt("M6", east2);
    const sami = await addDriver("Sami", branch);
    const run = (await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId: sami, taskIds: [t.id] })).id;
    await dispatcher("POST", `/dispatch/runs/${run}/actions`, { action: "LOCK", version: 1 });
    const version = async () => (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, t.id)))[0]!.version;
    await dispatcher("POST", `/dispatch/tasks/${t.id}/actions`, { action: "PICK_UP", version: await version() });
    await dispatcher("POST", `/dispatch/tasks/${t.id}/actions`, { action: "COMPLETE_DELIVERY", version: await version() });
    const at = (p: { lat: number; lng: number }, s: number) => dispatcher("POST", `/dispatch/drivers/${sami}/locations`, { points: [{ ...p, recordedAt: new Date(Date.now() + s * 1000).toISOString() }] });
    type Row = { driver: { id: string }; status: string; returning: boolean };
    const row = async (id: string) => (await dispatcher<Row[]>("GET", `/dispatch/branches/${seed.branchA.id}/drivers`)).find((d) => d.driver.id === id)!;

    await at(east2, 1);
    expect(await row(sami)).toMatchObject({ status: "available", returning: true });
    await at(branch, 2);
    expect(await row(sami)).toMatchObject({ status: "available", returning: false });
    // Waiting at the branch without a finished run is just free.
    expect(await row(drivers.Ahmed!)).toMatchObject({ returning: false });
  });

  it("needs dispatch access to the branch", async () => {
    expect(await status(dispatcher("GET", `/dispatch/branches/${seed.branchB.id}/map/points`))).toBe(403);
  });
});
