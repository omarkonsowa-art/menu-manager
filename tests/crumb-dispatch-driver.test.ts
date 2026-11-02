import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { newId } from "@crumb/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import type { LiveMessage, LiveUpdates } from "../apps/api/src/live";
import { chosenPin, DRIVER_COOKIE, MAX_FAILED_PINS, newPin, normalizePhone } from "../apps/api/src/dispatch-driver";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Driver app sign-in by phone and PIN, and the driver's own shift start, break and end. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dispatcher: ApiCall;
let driverId: string;
let staffId: string;
let pin: string;
const published: { topic: string; messages: LiveMessage[] }[] = [];
const live: LiveUpdates = { publish: async (topic, messages) => void published.push({ topic, messages }), connect: async () => new Response("socket") };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", secureCookies: false, live });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email: "dispatcher@local.test", name: "dispatcher", grants: [{ roleId: roles.find((r) => r.starterKey === "dispatcher")!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
  dispatcher = client(api, await acceptInvite(api, tokenFromEmail(mailer, "dispatcher@local.test", "invite"), LOCAL_PASSWORD));
  staffId = newId("staff");
  await dbHandle.db.insert(schema.coreStaff).values({ id: staffId, organizationId: accounts.orgId, name: "Ahmed", phone: "0100 123 4567" });
  driverId = (await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", { staffId, homeBranchId: seed.branchA.id, branchIds: [seed.branchB.id] })).id;
});
afterAll(() => dbHandle.close());

/** A driver app: keeps the cookie the API sets, like the phone's browser. */
function driverApp() {
  let cookie: string | null = null;
  return async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (cookie) headers.cookie = `${DRIVER_COOKIE}=${cookie}`;
    const res = await api.request(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get("set-cookie")?.match(new RegExp(`${DRIVER_COOKIE}=([^;]*)`));
    if (set) cookie = set[1] || null;
    return { status: res.status, json: (await res.json()) as Record<string, any> };
  };
}

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

describe("Driver sign-in", () => {
  it("normalizes Egyptian phone numbers and makes 6-digit PINs", () => {
    expect(normalizePhone("0100 123 4567")).toBe("01001234567");
    expect(normalizePhone("+20 100 123 4567")).toBe("01001234567");
    expect(normalizePhone("00201001234567")).toBe("01001234567");
    expect(normalizePhone("12")).toBeNull();
    expect(newPin()).toMatch(/^\d{6}$/);
  });

  it("accepts a chosen 6-digit PIN unless it's too easy to guess", () => {
    expect(chosenPin("482915")).toBe("482915");
    expect(chosenPin(" 120034 ")).toBe("120034");
    for (const bad of ["12345", "1234567", "12a456", "", 482915]) expect(() => chosenPin(bad)).toThrow(/6 digits/);
    for (const easy of ["000000", "777777", "123456", "654321", "890123", "345678", "121212", "112211", "101010", "123123", "907907"]) expect(() => chosenPin(easy)).toThrow(/too easy/);
  });

  it("lets only fleet managers issue a PIN, audited without the PIN", async () => {
    expect(await status(dispatcher("POST", `/dispatch/drivers/${driverId}/pin`, {}))).toBe(403);
    const issued = await accounts.owner<{ pin: string; phone: string }>("POST", `/dispatch/drivers/${driverId}/pin`, {});
    expect(issued.phone).toBe("01001234567");
    expect(issued.pin).toMatch(/^\d{6}$/);
    pin = issued.pin;
    const [entry] = await dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "dispatch.driver.pin_issued"), eq(schema.auditLog.entityId, driverId)));
    expect(JSON.stringify(entry!.after)).not.toContain(pin);

    // One driver per phone number.
    const other = newId("staff");
    await dbHandle.db.insert(schema.coreStaff).values({ id: other, organizationId: accounts.orgId, name: "Karim" });
    const otherDriver = (await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", { staffId: other, homeBranchId: seed.branchA.id })).id;
    expect(await status(accounts.owner("POST", `/dispatch/drivers/${otherDriver}/pin`, {}))).toBe(400);
    expect(await status(accounts.owner("POST", `/dispatch/drivers/${otherDriver}/pin`, { phone: "+20 100 123 4567" }))).toBe(409);
  });

  it("signs a driver in with phone and PIN, and refuses wrong ones alike", async () => {
    const app = driverApp();
    expect((await app("GET", "/driver/me")).status).toBe(401);
    const wrongPin = await app("POST", "/driver/auth/login", { phone: "01001234567", pin: pin === "000000" ? "111111" : "000000" });
    const unknown = await app("POST", "/driver/auth/login", { phone: "01999999999", pin });
    expect([wrongPin.status, unknown.status]).toEqual([400, 400]);
    expect(wrongPin.json.error).toBe(unknown.json.error);

    expect((await app("POST", "/driver/auth/login", { phone: "+20 100 123 4567", pin })).status).toBe(200);
    const me = await app("GET", "/driver/me");
    expect(me.json).toMatchObject({ driver: { id: driverId, name: "Ahmed" }, shift: null });
    expect(me.json.branches.map((b: { id: string }) => b.id)).toEqual([seed.branchA.id, seed.branchB.id]);

    // A dashboard session is not a driver session.
    expect(await status(accounts.owner("GET", "/driver/me"))).toBe(401);

    await app("POST", "/driver/auth/logout");
    expect((await app("GET", "/driver/me")).status).toBe(401);
  });

  it("pauses sign-in after too many wrong PINs", async () => {
    const app = driverApp();
    const wrong = pin === "000000" ? "111111" : "000000";
    for (let i = 0; i < MAX_FAILED_PINS; i++) expect((await app("POST", "/driver/auth/login", { phone: "01001234567", pin: wrong })).status).toBe(400);
    expect((await app("POST", "/driver/auth/login", { phone: "01001234567", pin })).status).toBe(429);
    // A new PIN from the manager lifts the pause.
    pin = (await accounts.owner<{ pin: string }>("POST", `/dispatch/drivers/${driverId}/pin`, {})).pin;
    expect((await app("POST", "/driver/auth/login", { phone: "01001234567", pin })).status).toBe(200);
  });

  it("lets the driver start a shift, take a break and clock out, only at their branches", async () => {
    const app = driverApp();
    await app("POST", "/driver/auth/login", { phone: "01001234567", pin });
    expect((await app("POST", "/driver/shift/actions", { action: "END_SHIFT" })).status).toBe(409);
    expect((await app("POST", "/driver/shift", { branchId: "brn_elsewhere" })).status).toBe(409);

    const started = await app("POST", "/driver/shift", {});
    expect(started.status).toBe(201);
    expect(started.json.shift).toMatchObject({ state: "on_shift", branchId: seed.branchA.id });
    expect((await app("POST", "/driver/shift", {})).status).toBe(409);

    // The dispatcher sees the driver on shift.
    const drivers = await dispatcher<{ driver: { id: string }; shift: { state: string } | null }[]>("GET", `/dispatch/branches/${seed.branchA.id}/drivers`);
    expect(drivers.find((d) => d.driver.id === driverId)?.shift?.state).toBe("on_shift");

    expect((await app("POST", "/driver/shift/actions", { action: "NAP" })).status).toBe(400);
    expect((await app("POST", "/driver/shift/actions", { action: "START_BREAK" })).json.shift.state).toBe("on_break");
    expect((await app("POST", "/driver/shift/actions", { action: "END_BREAK" })).json.shift.state).toBe("on_shift");
    const ended = await app("POST", "/driver/shift/actions", { action: "END_SHIFT" });
    expect(ended.status).toBe(200);
    expect(ended.json.shift).toBeNull();

    // Another approved branch works too.
    expect((await app("POST", "/driver/shift", { branchId: seed.branchB.id })).json.shift.branchId).toBe(seed.branchB.id);
    await app("POST", "/driver/shift/actions", { action: "END_SHIFT" });
  });

  it("ends sessions when the manager signs the driver out, or the driver stops working", async () => {
    const app = driverApp();
    await app("POST", "/driver/auth/login", { phone: "01001234567", pin });
    expect((await app("GET", "/driver/me")).status).toBe(200);
    expect(await accounts.owner<{ ended: number }>("POST", `/dispatch/drivers/${driverId}/sign-out`)).toMatchObject({ ended: expect.any(Number) });
    expect((await app("GET", "/driver/me")).status).toBe(401);

    await app("POST", "/driver/auth/login", { phone: "01001234567", pin });
    await dbHandle.db.update(schema.coreStaff).set({ status: "inactive" }).where(eq(schema.coreStaff.id, staffId));
    expect((await app("GET", "/driver/me")).status).toBe(401);
    expect((await app("POST", "/driver/auth/login", { phone: "01001234567", pin })).status).toBe(409);
    await dbHandle.db.update(schema.coreStaff).set({ status: "active" }).where(eq(schema.coreStaff.id, staffId));

    // Dispatch switched off for the organization: drivers can't work.
    await app("POST", "/driver/auth/login", { phone: "01001234567", pin });
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: false });
    expect((await app("GET", "/driver/me")).status).toBe(401);
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
  });
});

describe("Driver GPS on shift", () => {
  it("keeps the phone's points only while the driver is on shift, and shows them on the console live", async () => {
    const made = await accounts.owner<{ id: string; pin: string }>("POST", "/dispatch/drivers", { staff: { name: "Walid", phone: "01009998888" }, homeBranchId: seed.branchA.id });
    const app = driverApp();
    await app("POST", "/driver/auth/login", { phone: "01009998888", pin: made.pin });
    const point = (lat: number, recordedAt: string) => ({ lat, lng: 29.95, accuracyM: 12, heading: 90, speedKmh: 20, recordedAt });
    const t1 = new Date(Date.now() - 60_000).toISOString();
    const t2 = new Date().toISOString();

    // Off shift: nothing kept.
    expect((await app("POST", "/driver/locations", { points: [point(31.2, t1)] })).status).toBe(409);
    expect(await dbHandle.db.select().from(schema.dispatchDriverLocations).where(eq(schema.dispatchDriverLocations.driverId, made.id))).toEqual([]);

    // Clocking in reaches the branch's console.
    published.length = 0;
    expect((await app("POST", "/driver/shift", {})).status).toBe(201);
    expect(published).toEqual([{ topic: `branch:${seed.branchA.id}`, messages: [{ type: "changed", branchId: seed.branchA.id, events: [] }] }]);

    expect((await app("POST", "/driver/locations", { points: [] })).status).toBe(400);
    published.length = 0;
    const sent = await app("POST", "/driver/locations", { points: [point(31.2, t1), point(31.21, t2), point(200, t2)] });
    expect(sent).toEqual({ status: 200, json: { recorded: 2 } });
    // Only the newest point goes to the map, and a GPS post isn't a change worth a reload.
    expect(published).toEqual([{ topic: `branch:${seed.branchA.id}`, messages: [expect.objectContaining({ type: "driver.location", ephemeral: true, driverId: made.id, lat: 31.21, recordedAt: t2 })] }]);
    const kept = await dbHandle.db.select().from(schema.dispatchDriverLocations).where(eq(schema.dispatchDriverLocations.driverId, made.id));
    expect(kept.map((r) => r.recordedAt.toISOString()).sort()).toEqual([t1, t2]);

    // The console sees it as the driver's last position.
    const drivers = await accounts.owner<{ driver: { id: string }; location: { lat: number } | null }[]>("GET", `/dispatch/branches/${seed.branchA.id}/drivers`);
    expect(drivers.find((d) => d.driver.id === made.id)?.location?.lat).toBe(31.21);

    published.length = 0;
    expect((await app("POST", "/driver/shift/actions", { action: "END_SHIFT" })).status).toBe(200);
    expect(published.map((p) => p.topic)).toEqual([`branch:${seed.branchA.id}`]);
    expect((await app("POST", "/driver/locations", { points: [point(31.22, new Date().toISOString())] })).status).toBe(409);

    // Signed out: no GPS at all.
    expect((await driverApp()("POST", "/driver/locations", { points: [point(31.2, t2)] })).status).toBe(401);
  });
});

describe("Setting drivers up from the Dispatcher Console", () => {
  it("adds a new person as a driver with their PIN, for fleet managers only", async () => {
    const fresh = { staff: { name: "Mostafa", phone: "+20 111 222 3333" }, homeBranchId: seed.branchA.id, branchIds: [seed.branchB.id], vehicle: "car" };
    expect(await status(dispatcher("POST", "/dispatch/drivers", fresh))).toBe(403);
    expect(await status(dispatcher("GET", `/dispatch/branches/${seed.branchA.id}/fleet`))).toBe(403);
    expect(await status(accounts.owner("POST", "/dispatch/drivers", { ...fresh, staff: { name: "No phone" } }))).toBe(400);
    expect(await status(accounts.owner("POST", "/dispatch/drivers", { ...fresh, staff: { name: "Taken", phone: "01001234567" } }))).toBe(409);

    const made = await accounts.owner<{ id: string; pin: string; phone: string }>("POST", "/dispatch/drivers", fresh);
    expect(made.phone).toBe("01112223333");
    expect(made.pin).toMatch(/^\d{6}$/);
    const [staff] = await dbHandle.db.select().from(schema.coreStaff).where(eq(schema.coreStaff.name, "Mostafa"));
    expect(staff!.phone).toBe("01112223333");
    expect((await dbHandle.db.select().from(schema.coreStaffBranches).where(eq(schema.coreStaffBranches.staffId, staff!.id))).map((r) => r.branchId).sort()).toEqual([seed.branchA.id, seed.branchB.id].sort());
    const audits = await dbHandle.db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, made.id));
    expect(audits.map((a) => a.action).sort()).toEqual(["dispatch.driver.create", "dispatch.driver.pin_issued"]);
    expect(JSON.stringify(audits.map((a) => a.after))).not.toContain(made.pin);

    // The new driver can sign in straight away.
    const app = driverApp();
    expect((await app("POST", "/driver/auth/login", { phone: "01112223333", pin: made.pin })).status).toBe(200);

    const fleet = await accounts.owner<{ driver: { id: string; vehicle: string }; name: string; branchIds: string[]; login: { phone: string } | null }[]>("GET", `/dispatch/branches/${seed.branchB.id}/fleet`);
    const row = fleet.find((d) => d.driver.id === made.id)!;
    expect(row).toMatchObject({ name: "Mostafa", branchIds: [seed.branchB.id], login: { phone: "01112223333" } });
    expect(row.driver.vehicle).toBe("car");
    expect(JSON.stringify(fleet)).not.toContain("pinHash");
  });

  it("lets a fleet manager choose the PIN when adding a driver and when changing it", async () => {
    const fresh = { staff: { name: "Custom PIN driver", phone: "01556667777" }, homeBranchId: seed.branchA.id };
    // A bad PIN is refused before anyone is made.
    expect(await status(accounts.owner("POST", "/dispatch/drivers", { ...fresh, pin: "111111" }))).toBe(400);
    expect(await status(accounts.owner("POST", "/dispatch/drivers", { ...fresh, pin: "12ab" }))).toBe(400);
    expect(await dbHandle.db.select().from(schema.coreStaff).where(eq(schema.coreStaff.name, "Custom PIN driver"))).toHaveLength(0);

    const made = await accounts.owner<{ id: string; pin: string }>("POST", "/dispatch/drivers", { ...fresh, pin: "482915" });
    expect(made.pin).toBe("482915");
    const app = driverApp();
    expect((await app("POST", "/driver/auth/login", { phone: "01556667777", pin: "482915" })).status).toBe(200);

    expect(await status(dispatcher("POST", `/dispatch/drivers/${made.id}/pin`, { pin: "730261" }))).toBe(403);
    expect(await status(accounts.owner("POST", `/dispatch/drivers/${made.id}/pin`, { pin: "123456" }))).toBe(400);
    // The refused change left the old PIN and session alone.
    expect((await app("GET", "/driver/me")).status).toBe(200);

    const changed = await accounts.owner<{ pin: string }>("POST", `/dispatch/drivers/${made.id}/pin`, { pin: "730261" });
    expect(changed.pin).toBe("730261");
    expect((await app("GET", "/driver/me")).status).toBe(401);
    expect((await driverApp()("POST", "/driver/auth/login", { phone: "01556667777", pin: "482915" })).status).toBe(400);
    expect((await driverApp()("POST", "/driver/auth/login", { phone: "01556667777", pin: "730261" })).status).toBe(200);

    const audits = await dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.entityId, made.id), eq(schema.auditLog.action, "dispatch.driver.pin_issued")));
    expect(audits.map((a) => (a.after as { chosen: boolean }).chosen)).toEqual([true, true]);
    const logged = JSON.stringify(audits.map((a) => a.after)) + JSON.stringify((await dbHandle.db.select().from(schema.auditLog).where(eq(schema.auditLog.entityId, made.id))).map((a) => a.after));
    expect(logged).not.toContain("482915");
    expect(logged).not.toContain("730261");
  });

  it("changes branches, vehicle and capacity, and takes a driver off the fleet once their shift is over", async () => {
    const made = await accounts.owner<{ id: string; pin: string }>("POST", "/dispatch/drivers", { staff: { name: "Hany", phone: "01223334444" }, homeBranchId: seed.branchA.id });
    expect(await status(dispatcher("PATCH", `/dispatch/drivers/${made.id}`, { capacityUnits: 2 }))).toBe(403);
    expect(await status(accounts.owner("PATCH", `/dispatch/drivers/${made.id}`, { capacityUnits: 0 }))).toBe(400);
    expect(await status(accounts.owner("PATCH", `/dispatch/drivers/${made.id}`, { vehicle: "boat" }))).toBe(400);
    const changed = await accounts.owner<{ capacityUnits: number; vehicle: string; branchIds: string[] }>("PATCH", `/dispatch/drivers/${made.id}`, { capacityUnits: 2, vehicle: "bicycle", branchIds: [seed.branchB.id] });
    expect(changed).toMatchObject({ capacityUnits: 2, vehicle: "bicycle", branchIds: [seed.branchB.id] });

    const app = driverApp();
    expect((await app("POST", "/driver/auth/login", { phone: "01223334444", pin: made.pin })).status).toBe(200);
    expect((await app("POST", "/driver/shift", { branchId: seed.branchB.id })).status).toBe(201);
    expect(await status(accounts.owner("PATCH", `/dispatch/drivers/${made.id}`, { branchIds: [] }))).toBe(409);
    expect(await status(accounts.owner("PATCH", `/dispatch/drivers/${made.id}`, { active: false }))).toBe(409);
    expect((await app("POST", "/driver/shift/actions", { action: "END_SHIFT" })).status).toBe(200);

    const off = await accounts.owner<{ active: boolean }>("PATCH", `/dispatch/drivers/${made.id}`, { active: false });
    expect(off.active).toBe(false);
    expect((await app("GET", "/driver/me")).status).toBe(401);
    const fleet = await accounts.owner<{ driver: { id: string; active: boolean } }[]>("GET", `/dispatch/branches/${seed.branchA.id}/fleet`);
    expect(fleet.find((d) => d.driver.id === made.id)!.driver.active).toBe(false);
    const [entry] = await dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "dispatch.driver.update"), eq(schema.auditLog.entityId, made.id)));
    expect(entry).toBeTruthy();
  });
});

describe("Driver management permission", () => {
  it("is its own permission any role can be given, held by Owners and the Dispatch supervisor preset", async () => {
    const roles = await accounts.owner<{ id: string; starterKey: string | null; capabilities: string[] }[]>("GET", "/team/roles");
    expect(roles.find((r) => r.starterKey === "owner")!.capabilities).toContain("dispatch.drivers.manage");
    expect(roles.find((r) => r.starterKey === "dispatch_supervisor")!.capabilities).toContain("dispatch.drivers.manage");
    expect(roles.find((r) => r.starterKey === "dispatcher")!.capabilities).not.toContain("dispatch.drivers.manage");

    const role = await accounts.owner<{ id: string }>("POST", "/team/roles", { name: "Fleet clerk", capabilities: ["dispatch.view", "dispatch.drivers.manage"] });
    await accounts.owner("POST", "/team/members", { email: "fleet-clerk@local.test", name: "clerk", grants: [{ roleId: role.id, scopeType: "branch", scopeId: seed.branchA.id }] });
    const clerk = client(api, await acceptInvite(api, tokenFromEmail(mailer, "fleet-clerk@local.test", "invite"), LOCAL_PASSWORD));
    const made = await clerk<{ id: string; pin: string }>("POST", "/dispatch/drivers", { staff: { name: "Sherif", phone: "01554445555" }, homeBranchId: seed.branchA.id });
    expect(made.pin).toMatch(/^\d{6}$/);
    // Only at the branches the role was granted on.
    expect(await status(clerk("POST", "/dispatch/drivers", { staff: { name: "Ola", phone: "01556667777" }, homeBranchId: seed.branchB.id }))).toBe(403);
  });
});
