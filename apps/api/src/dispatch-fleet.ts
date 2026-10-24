import { and, eq, inArray, notInArray, or, sql } from "drizzle-orm";
import { newId, resolveSetting, type ResolvedSetting, type SettingLevel } from "@crumb/core";
import { DISPATCH_SETTINGS, sharesFleet, type DispatchSettingKey, type DispatchSettings } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";

const { branches, brands, coreBrandGroups, coreGroups, coreSettings, dispatchDrivers, dispatchDriverBranches, dispatchShifts, dispatchRuns, dispatchFleetPools, dispatchFleetPoolBranches, dispatchFleetPoolDrivers } = schema;

/*
 * Crumb Dispatch fleet configuration (PRD sections 6, 30, 44, 45): branch settings that inherit
 * organization → group → brand → branch, shared fleet pools, and protected drivers per branch.
 */

const fail = (status: 400 | 404 | 409, message: string) => Object.assign(new Error(message), { status });
type Tx = Db;

// ---------------------------------------------------------------- settings

/** The organization, group and brand above a branch. */
async function chainOf(db: Db, organizationId: string, branchId: string) {
  const [b] = await db
    .select({ brandId: branches.brandId, groupId: coreBrandGroups.groupId })
    .from(branches)
    .innerJoin(brands, eq(brands.id, branches.brandId))
    .leftJoin(coreBrandGroups, eq(coreBrandGroups.brandId, branches.brandId))
    .where(and(eq(branches.id, branchId), eq(brands.organizationId, organizationId)));
  if (!b) throw fail(404, "Branch not found in this organization");
  return { brandId: b.brandId, groupId: b.groupId ?? null };
}

/** Every Dispatch setting as it applies at a branch, with where each value comes from. */
export async function branchSettings(db: Db, organizationId: string, branchId: string, now = new Date()): Promise<{ [K in DispatchSettingKey]: ResolvedSetting<DispatchSettings[K]> }> {
  const { brandId, groupId } = await chainOf(db, organizationId, branchId);
  const scopes = [
    and(eq(coreSettings.level, "organization"), eq(coreSettings.scopeId, organizationId)),
    and(eq(coreSettings.level, "brand"), eq(coreSettings.scopeId, brandId)),
    and(eq(coreSettings.level, "branch"), eq(coreSettings.scopeId, branchId)),
    ...(groupId ? [and(eq(coreSettings.level, "group"), eq(coreSettings.scopeId, groupId))] : []),
  ];
  const rows = await db
    .select()
    .from(coreSettings)
    .where(and(eq(coreSettings.organizationId, organizationId), inArray(coreSettings.key, Object.keys(DISPATCH_SETTINGS)), or(...scopes)));
  const out = {} as Record<string, ResolvedSetting<unknown>>;
  for (const [key, def] of Object.entries(DISPATCH_SETTINGS)) {
    const values = rows.filter((r) => r.key === key).map((r) => ({ level: r.level, value: r.value, until: r.until?.toISOString() ?? null }));
    out[key] = resolveSetting<unknown>(def.fallback, values, "branch", now);
  }
  return out as { [K in DispatchSettingKey]: ResolvedSetting<DispatchSettings[K]> };
}

export const settingValues = async (db: Db, organizationId: string, branchId: string): Promise<DispatchSettings> =>
  Object.fromEntries(Object.entries(await branchSettings(db, organizationId, branchId)).map(([k, r]) => [k, r.value])) as DispatchSettings;

/** Checks that a group belongs to the organization (brands and branches are checked by the routes). */
export async function assertGroup(db: Db, organizationId: string, groupId: string) {
  const [g] = await db.select({ id: coreGroups.id }).from(coreGroups).where(and(eq(coreGroups.id, groupId), eq(coreGroups.organizationId, organizationId)));
  if (!g) throw fail(404, "Group not found in this organization");
}

/** Sets a Dispatch setting at one level, or clears it there (value undefined) so the level above applies again. */
export async function putSetting(db: Db, organizationId: string, input: { key: DispatchSettingKey; level: SettingLevel; scopeId: string; value?: unknown; until?: string | null }, actorId: string) {
  const def = DISPATCH_SETTINGS[input.key];
  const where = and(eq(coreSettings.key, input.key), eq(coreSettings.level, input.level), eq(coreSettings.scopeId, input.scopeId));
  if (input.value === undefined) {
    await db.delete(coreSettings).where(and(where, eq(coreSettings.organizationId, organizationId)));
    return;
  }
  if (!def.valid(input.value)) throw fail(400, `That isn't a valid value for ${input.key}`);
  const until = input.until ? new Date(input.until) : null;
  if (until && (Number.isNaN(until.getTime()) || until <= new Date())) throw fail(400, "until must be a time in the future");
  await db
    .insert(coreSettings)
    .values({ organizationId, key: input.key, level: input.level, scopeId: input.scopeId, value: input.value, until, updatedBy: actorId })
    .onConflictDoUpdate({ target: [coreSettings.key, coreSettings.level, coreSettings.scopeId], set: { value: input.value, until, updatedBy: actorId, updatedAt: new Date() } });
}

// ---------------------------------------------------------------- fleet pools

export interface PoolInput {
  name: string;
  branchIds: string[];
  driverIds: string[];
  sharingEnabled?: boolean;
}

async function checkPool(tx: Tx, organizationId: string, input: PoolInput) {
  if (!input.name.trim()) throw fail(400, "Give the fleet pool a name");
  const branchIds = [...new Set(input.branchIds)];
  if (branchIds.length < 2) throw fail(400, "A fleet pool shares drivers between at least two branches");
  const found = await tx.select({ id: branches.id }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(and(inArray(branches.id, branchIds), eq(brands.organizationId, organizationId)));
  if (found.length !== branchIds.length) throw fail(404, "Branch not found in this organization");
  const driverIds = [...new Set(input.driverIds)];
  const drivers = driverIds.length ? await tx.select().from(dispatchDrivers).where(and(inArray(dispatchDrivers.id, driverIds), eq(dispatchDrivers.organizationId, organizationId))) : [];
  if (drivers.length !== driverIds.length) throw fail(404, "Driver not found in this organization");
  if (drivers.some((d) => !branchIds.includes(d.homeBranchId))) throw fail(400, "Each driver's home branch must be in the pool");
  return { name: input.name.trim(), branchIds, driverIds };
}

async function writeMembers(tx: Tx, poolId: string, branchIds: string[], driverIds: string[]) {
  await tx.delete(dispatchFleetPoolBranches).where(eq(dispatchFleetPoolBranches.poolId, poolId));
  await tx.delete(dispatchFleetPoolDrivers).where(eq(dispatchFleetPoolDrivers.poolId, poolId));
  await tx.insert(dispatchFleetPoolBranches).values(branchIds.map((branchId) => ({ poolId, branchId })));
  if (driverIds.length) await tx.insert(dispatchFleetPoolDrivers).values(driverIds.map((driverId) => ({ poolId, driverId })));
}

export async function createPool(db: Db, organizationId: string, input: PoolInput): Promise<string> {
  return db.transaction(async (tx) => {
    const clean = await checkPool(tx as Tx, organizationId, input);
    const id = newId("fleetPool");
    await tx.insert(dispatchFleetPools).values({ id, organizationId, name: clean.name, sharingEnabled: input.sharingEnabled ?? true });
    await writeMembers(tx as Tx, id, clean.branchIds, clean.driverIds);
    return id;
  });
}

/** Replaces a pool's name, branches, drivers and sharing switch, if nobody changed it since `expectedVersion`. */
export async function updatePool(db: Db, organizationId: string, poolId: string, input: PoolInput, expectedVersion: number): Promise<number> {
  return db.transaction(async (tx) => {
    const clean = await checkPool(tx as Tx, organizationId, input);
    const done = await tx
      .update(dispatchFleetPools)
      .set({ name: clean.name, sharingEnabled: input.sharingEnabled ?? true, version: sql`${dispatchFleetPools.version} + 1`, updatedAt: new Date() })
      .where(and(eq(dispatchFleetPools.id, poolId), eq(dispatchFleetPools.organizationId, organizationId), eq(dispatchFleetPools.version, expectedVersion)))
      .returning({ version: dispatchFleetPools.version });
    if (!done.length) {
      await getPool(tx as Tx, organizationId, poolId);
      throw fail(409, "Someone else changed this fleet pool first. Refresh and try again.");
    }
    await writeMembers(tx as Tx, poolId, clean.branchIds, clean.driverIds);
    return done[0]!.version;
  });
}

export async function getPool(db: Db, organizationId: string, poolId: string) {
  const [pool] = await db.select().from(dispatchFleetPools).where(and(eq(dispatchFleetPools.id, poolId), eq(dispatchFleetPools.organizationId, organizationId)));
  if (!pool) throw fail(404, "Fleet pool not found");
  const branchIds = (await db.select({ id: dispatchFleetPoolBranches.branchId }).from(dispatchFleetPoolBranches).where(eq(dispatchFleetPoolBranches.poolId, poolId))).map((r) => r.id);
  const driverIds = (await db.select({ id: dispatchFleetPoolDrivers.driverId }).from(dispatchFleetPoolDrivers).where(eq(dispatchFleetPoolDrivers.poolId, poolId))).map((r) => r.id);
  return { ...pool, branchIds, driverIds };
}

export async function listPools(db: Db, organizationId: string) {
  const pools = await db.select({ id: dispatchFleetPools.id }).from(dispatchFleetPools).where(eq(dispatchFleetPools.organizationId, organizationId));
  return Promise.all(pools.map((p) => getPool(db, organizationId, p.id)));
}

// ---------------------------------------------------------------- who may drive where

/** Branches that sharing pools let the driver serve, where those branches use shared or hybrid fleets. */
async function poolBranches(tx: Tx, organizationId: string, driverId: string): Promise<string[]> {
  const rows = await tx
    .select({ branchId: dispatchFleetPoolBranches.branchId })
    .from(dispatchFleetPoolDrivers)
    .innerJoin(dispatchFleetPools, and(eq(dispatchFleetPools.id, dispatchFleetPoolDrivers.poolId), eq(dispatchFleetPools.sharingEnabled, true)))
    .innerJoin(dispatchFleetPoolBranches, eq(dispatchFleetPoolBranches.poolId, dispatchFleetPools.id))
    .where(eq(dispatchFleetPoolDrivers.driverId, driverId));
  const out: string[] = [];
  for (const branchId of new Set(rows.map((r) => r.branchId))) if (sharesFleet((await settingValues(tx, organizationId, branchId))["dispatch.fleet_mode"])) out.push(branchId);
  return out;
}

/** Branches the driver may pick up from: home, extra branches, and branches shared through fleet pools. */
export async function driverBranches(tx: Tx, driver: { id: string; organizationId: string; homeBranchId: string }): Promise<Set<string>> {
  const rows = await tx.select({ branchId: dispatchDriverBranches.branchId }).from(dispatchDriverBranches).where(eq(dispatchDriverBranches.driverId, driver.id));
  return new Set([driver.homeBranchId, ...rows.map((r) => r.branchId), ...(await poolBranches(tx, driver.organizationId, driver.id))]);
}

/** Drivers who reach a branch only through a sharing pool (the branch must use a shared or hybrid fleet). */
export async function pooledDriverIds(db: Db, organizationId: string, branchId: string): Promise<string[]> {
  if (!sharesFleet((await settingValues(db, organizationId, branchId))["dispatch.fleet_mode"])) return [];
  const rows = await db
    .select({ driverId: dispatchFleetPoolDrivers.driverId })
    .from(dispatchFleetPoolBranches)
    .innerJoin(dispatchFleetPools, and(eq(dispatchFleetPools.id, dispatchFleetPoolBranches.poolId), eq(dispatchFleetPools.sharingEnabled, true)))
    .innerJoin(dispatchFleetPoolDrivers, eq(dispatchFleetPoolDrivers.poolId, dispatchFleetPools.id))
    .where(eq(dispatchFleetPoolBranches.branchId, branchId));
  return [...new Set(rows.map((r) => r.driverId))];
}

/**
 * Sending a driver away from their home branch must leave it at least its protected drivers
 * (PRD section 45): on shift there, on no committed run. Returns the warning, or null when fine.
 */
export async function protectionWarning(tx: Tx, organizationId: string, driver: { id: string; homeBranchId: string }, branchIds: string[]): Promise<string | null> {
  if (branchIds.every((b) => b === driver.homeBranchId)) return null;
  const protectedCount = (await settingValues(tx, organizationId, driver.homeBranchId))["dispatch.protected_drivers"];
  if (!protectedCount) return null;
  const busy = tx.select({ driverId: dispatchRuns.driverId }).from(dispatchRuns).where(inArray(dispatchRuns.state, ["locked", "active"]));
  const free = await tx
    .select({ id: dispatchDrivers.id })
    .from(dispatchDrivers)
    .innerJoin(dispatchShifts, and(eq(dispatchShifts.driverId, dispatchDrivers.id), eq(dispatchShifts.state, "on_shift"), eq(dispatchShifts.branchId, driver.homeBranchId)))
    .where(and(eq(dispatchDrivers.homeBranchId, driver.homeBranchId), eq(dispatchDrivers.active, true), notInArray(dispatchDrivers.id, busy)));
  // A driver who isn't one of the branch's free drivers right now doesn't change what it keeps.
  if (!free.some((d) => d.id === driver.id)) return null;
  const left = free.length - 1;
  if (left >= protectedCount) return null;
  return `This would leave the driver's home branch with ${left} of its ${protectedCount} protected driver${protectedCount === 1 ? "" : "s"}`;
}

/** External-only branches hand orders to couriers; Crumb drivers aren't planned there. */
export async function assertInternalFleet(tx: Tx, organizationId: string, branchIds: string[]) {
  for (const b of new Set(branchIds)) if ((await settingValues(tx, organizationId, b))["dispatch.fleet_mode"] === "external") throw fail(409, "This branch uses external couriers only");
}
