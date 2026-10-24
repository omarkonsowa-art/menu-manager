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

/** Crumb Dispatch fleet configuration: inherited settings, shared fleet pools and protected drivers. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dispatcher: ApiCall;
let supervisor: ApiCall;
const drivers: Record<string, string> = {};
let poolId: string;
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
  for (const [name, home] of [["Ahmed", seed.branchA.id], ["Mostafa", seed.branchA.id], ["Hany", seed.branchB.id]] as const) {
    const staffId = newId("staff");
    await dbHandle.db.insert(schema.coreStaff).values({ id: staffId, organizationId: accounts.orgId, name });
    drivers[name] = (await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", { staffId, homeBranchId: home })).id;
  }
});
afterAll(() => dbHandle.close());

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);
type Settings = Record<string, { value: unknown; from: string; state: string }>;
const settingsAt = (branchId: string) => dispatcher<Settings>("GET", `/dispatch/branches/${branchId}/settings`);
const set = (level: string, scopeId: string, key: string, value: unknown) => accounts.owner("PUT", "/dispatch/settings", { level, scopeId, key, value });
const namesAt = async (branchId: string) => (await dispatcher<{ name: string }[]>("GET", `/dispatch/branches/${branchId}/drivers`)).map((d) => d.name).sort();

let ref = 0;
const taskAt = async (branchId: string) => {
  const o: OrderInput = { source: "foodics", externalRef: `FL-${++ref}`, branchId, channel: "delivery", state: "accepted", placedAt: "2026-10-24T19:00:00Z", subtotal: 10000, deliveryFee: 1000, total: 11000, paymentType: "cash", customer: { name: "Mona", phone: "0100 123 4567" }, address: { text: "Roushdy" }, items: [{ name: "Filetto", quantity: 1, unitPrice: 10000 }] };
  const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, o, pos);
  return (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!.id;
};

describe("Dispatch fleet configuration", () => {
  it("resolves settings down organization → brand → branch, and only dispatch.policy.edit changes them", async () => {
    expect((await settingsAt(seed.branchA.id))["dispatch.fleet_mode"]).toEqual({ value: "owned", from: "default", state: "default" });
    expect((await settingsAt(seed.branchA.id))["dispatch.automation_mode"]!.value).toBe("assisted");
    expect(await status(dispatcher("PUT", "/dispatch/settings", { level: "branch", scopeId: seed.branchA.id, key: "dispatch.fleet_mode", value: "shared" }))).toBe(403);
    expect(await status(set("branch", seed.branchA.id, "dispatch.fleet_mode", "teleport"))).toBe(400);
    expect(await status(set("branch", seed.branchA.id, "dispatch.automation_mode", "automatic"))).toBe(400);
    expect(await status(set("organization", "org_someoneelse", "dispatch.fleet_mode", "shared"))).toBe(404);

    await set("organization", accounts.orgId, "dispatch.fleet_mode", "shared");
    await set("branch", seed.branchB.id, "dispatch.fleet_mode", "hybrid");
    expect((await settingsAt(seed.branchA.id))["dispatch.fleet_mode"]).toEqual({ value: "shared", from: "organization", state: "inherited" });
    expect((await settingsAt(seed.branchB.id))["dispatch.fleet_mode"]).toEqual({ value: "hybrid", from: "branch", state: "overridden" });
    await accounts.owner("PUT", "/dispatch/settings", { level: "branch", scopeId: seed.branchB.id, key: "dispatch.fleet_mode", clear: true });
    expect((await settingsAt(seed.branchB.id))["dispatch.fleet_mode"]!.from).toBe("organization");
    const [entry] = await dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "dispatch.setting.clear")));
    expect(entry).toBeDefined();
  });

  it("shares a pool's drivers with its branches while sharing is on and the branch uses a shared fleet", async () => {
    expect(await status(accounts.owner("POST", "/dispatch/fleet-pools", { name: "Alexandria", branchIds: [seed.branchA.id], driverIds: [] }))).toBe(400);
    expect(await status(dispatcher("POST", "/dispatch/fleet-pools", { name: "Alexandria", branchIds: [seed.branchA.id, seed.branchB.id], driverIds: [] }))).toBe(403);
    poolId = (await accounts.owner<{ id: string }>("POST", "/dispatch/fleet-pools", { name: "Alexandria", branchIds: [seed.branchA.id, seed.branchB.id], driverIds: [drivers.Ahmed] })).id;
    expect(await namesAt(seed.branchB.id)).toEqual(["Ahmed", "Hany"]);
    expect((await dispatcher<{ id: string }[]>("GET", "/dispatch/fleet-pools")).map((x) => x.id)).toEqual([poolId]);

    // An owned-fleet branch doesn't take pool drivers.
    await set("branch", seed.branchB.id, "dispatch.fleet_mode", "owned");
    expect(await namesAt(seed.branchB.id)).toEqual(["Hany"]);
    await accounts.owner("PUT", "/dispatch/settings", { level: "branch", scopeId: seed.branchB.id, key: "dispatch.fleet_mode", clear: true });

    const pool = await dispatcher<{ version: number }>("GET", `/dispatch/fleet-pools/${poolId}`);
    const off = { name: "Alexandria", branchIds: [seed.branchA.id, seed.branchB.id], driverIds: [drivers.Ahmed], sharingEnabled: false, version: pool.version };
    const v = (await accounts.owner<{ version: number }>("PUT", `/dispatch/fleet-pools/${poolId}`, off)).version;
    expect(await status(accounts.owner("PUT", `/dispatch/fleet-pools/${poolId}`, { ...off, sharingEnabled: true }))).toBe(409);
    expect(await namesAt(seed.branchB.id)).toEqual(["Hany"]);
    await accounts.owner("PUT", `/dispatch/fleet-pools/${poolId}`, { ...off, sharingEnabled: true, version: v });
    expect(await namesAt(seed.branchB.id)).toEqual(["Ahmed", "Hany"]);
    // A pool driver's home branch must be in the pool.
    expect(await status(accounts.owner("PUT", `/dispatch/fleet-pools/${poolId}`, { ...off, branchIds: [seed.branchB.id, seed.branchB.id], version: v + 1 }))).toBe(400);
  });

  it("keeps a branch's protected drivers unless a supervisor overrides with a reason", async () => {
    await set("branch", seed.branchA.id, "dispatch.protected_drivers", 1);
    await dispatcher("POST", `/dispatch/drivers/${drivers.Ahmed}/shifts`, { branchId: seed.branchA.id });
    const there = await taskAt(seed.branchB.id);

    // Ahmed is branch A's only free driver, so lending him to B is refused.
    expect(await status(dispatcher("POST", "/dispatch/runs", { driverId: drivers.Ahmed, taskIds: [there] }))).toBe(409);
    expect(await status(dispatcher("POST", "/dispatch/runs", { driverId: drivers.Ahmed, taskIds: [there], override: true, reason: "B is swamped" }))).toBe(403);
    expect(await status(supervisor("POST", "/dispatch/runs", { driverId: drivers.Ahmed, taskIds: [there], override: true }))).toBe(400);
    const { id: runId } = await supervisor<{ id: string }>("POST", "/dispatch/runs", { driverId: drivers.Ahmed, taskIds: [there], override: true, reason: "B is swamped" });
    const [entry] = await dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "dispatch.warning.override"), eq(schema.auditLog.entityId, drivers.Ahmed!)));
    expect(entry!.after).toMatchObject({ reason: "B is swamped", runId });
    await dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "CANCEL", version: 1 });

    // With Mostafa on shift at A as well, Ahmed can go.
    await dispatcher("POST", `/dispatch/drivers/${drivers.Mostafa}/shifts`, { branchId: seed.branchA.id });
    expect(await status(dispatcher("POST", "/dispatch/runs", { driverId: drivers.Ahmed, taskIds: [there] }))).toBe(200);
  });

  it("doesn't plan Crumb drivers for an external-only branch", async () => {
    await set("branch", seed.branchB.id, "dispatch.fleet_mode", "external");
    expect(await status(dispatcher("POST", "/dispatch/runs", { driverId: drivers.Hany, taskIds: [await taskAt(seed.branchB.id)] }))).toBe(409);
  });
});
