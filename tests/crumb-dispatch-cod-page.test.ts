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

/** The COD page's shifts and the new-branch setup checklist over HTTP. */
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

type Shift = { shiftId: string; driverId: string; name: string; state: string; endedAt: string | null; totals: { collected: number; returned: number; deposited: number }; expected: number; reconciliation: { submitted: number; difference: number; state: string; version: number } | null };
type Setup = { location: boolean; orders: boolean; drivers: boolean };
const midnight = () => new Date(new Date().setHours(0, 0, 0, 0)).toISOString();
const shifts = (since = midnight(), branchId = seed.branchA.id) => dispatcher<Shift[]>("GET", `/dispatch/branches/${branchId}/cod/shifts?since=${encodeURIComponent(since)}`);

const deliver = async (driverId: string, refs: string[]) => {
  const tasks = [];
  for (const ref of refs) tasks.push(await taskAt(ref, east1, { paymentType: "cash" }));
  const run = (await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: tasks.map((t) => t.id) })).id;
  await dispatcher("POST", `/dispatch/runs/${run}/actions`, { action: "LOCK", version: 1 });
  const version = async (id: string) => (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, id)))[0]!.version;
  for (const t of tasks) await dispatcher("POST", `/dispatch/tasks/${t.id}/actions`, { action: "PICK_UP", version: await version(t.id) });
  for (const t of tasks) await dispatcher("POST", `/dispatch/tasks/${t.id}/actions`, { action: "COMPLETE_DELIVERY", version: await version(t.id) });
  return tasks;
};

describe("New-branch setup", () => {
  it("says what a branch still needs: its map pin, orders arriving and drivers", async () => {
    expect(await accounts.owner<Setup>("GET", `/dispatch/branches/${seed.branchB.id}/setup`)).toEqual({ location: false, orders: false, drivers: false });
    expect(await dispatcher<Setup>("GET", `/dispatch/branches/${seed.branchA.id}/setup`)).toEqual({ location: true, orders: false, drivers: false });
    await addDriver("Ahmed", branch);
    await taskAt("S1", east1);
    expect(await dispatcher<Setup>("GET", `/dispatch/branches/${seed.branchA.id}/setup`)).toEqual({ location: true, orders: true, drivers: true });
  });
});

describe("The COD page's shifts", () => {
  it("lists each shift with the cash the driver should hand in and how the count went", async () => {
    const ahmed = drivers.Ahmed!;
    const karim = await addDriver("Karim", branch);
    const [task] = await deliver(ahmed, ["C1"]);
    const cash = task!.codAmount;
    expect(cash).toBeGreaterThan(0);
    // Karim handled no cash, so his shift ends without a count.
    const karimShift = (await shifts()).find((s) => s.driverId === karim)!;
    await dispatcher("POST", `/dispatch/shifts/${karimShift.shiftId}/actions`, { action: "END_SHIFT" });

    const ahmedShift = (await shifts()).find((s) => s.driverId === ahmed)!;
    expect(ahmedShift).toMatchObject({ name: "Ahmed", state: "on_shift", expected: cash, totals: { collected: cash, returned: 0, deposited: 0 }, reconciliation: null });
    await dispatcher("POST", `/dispatch/shifts/${ahmedShift.shiftId}/reconciliation`, { submitted: cash - 500, notes: "Short by 5" });

    const list = await shifts();
    expect(list.find((s) => s.driverId === ahmed)!.reconciliation).toMatchObject({ submitted: cash - 500, difference: -500, state: "discrepancy", version: 1 });
    expect(list.find((s) => s.driverId === karim)).toMatchObject({ state: "ended", expected: 0, reconciliation: null });
  });

  it("leaves out shifts that ended before the day began, but keeps open ones", async () => {
    const later = new Date(Date.now() + 60_000).toISOString();
    expect((await shifts(later)).map((s) => s.name)).toEqual(["Ahmed"]);
  });

  it("needs a date and dispatch access to the branch", async () => {
    expect(await status(dispatcher("GET", `/dispatch/branches/${seed.branchA.id}/cod/shifts?since=soon`))).toBe(400);
    expect(await status(shifts(midnight(), seed.branchB.id))).toBe(403);
    expect(await status(dispatcher("GET", `/dispatch/branches/${seed.branchB.id}/setup`))).toBe(403);
  });
});
