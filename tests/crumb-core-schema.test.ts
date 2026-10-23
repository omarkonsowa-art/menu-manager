import { describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { newId, resolveSetting, type SettingValue } from "@crumb/core";

const { organizations, brands, branches, coreGroups, coreBrandGroups, coreLocations, coreBranchLocations, coreStaff, coreStaffBranches, coreModuleActivations, coreSettings, coreEvents } = schema;

describe("Crumb Core schema", () => {
  it("creates the core tables in their own schema and links them to the menu's organizations, brands and branches", async () => {
    const { db, close } = await createLocalDb();
    const orgId = newId("organization");
    const brandId = newId("brand");
    const branchId = newId("branch");
    await db.insert(organizations).values({ id: orgId, name: "TFG" });
    await db.insert(brands).values({ id: brandId, organizationId: orgId, slug: "mabroom-core-test", nameEn: "Mabroom", nameAr: "مبروم", theme: {} });
    await db.insert(branches).values({ id: branchId, brandId, slug: "smouha", nameEn: "Smouha", nameAr: "سموحة" });

    const groupId = newId("group");
    const locationId = newId("location");
    const staffId = newId("staff");
    await db.insert(coreGroups).values({ id: groupId, organizationId: orgId, nameEn: "Alexandria", nameAr: "الإسكندرية" });
    await db.insert(coreBrandGroups).values({ brandId, groupId });
    await db.insert(coreLocations).values({ id: locationId, organizationId: orgId, groupId, nameEn: "Smouha site", nameAr: "موقع سموحة", lat: 31.2, lng: 29.95 });
    await db.insert(coreBranchLocations).values({ branchId, locationId });
    await db.insert(coreStaff).values({ id: staffId, organizationId: orgId, name: "Ahmed", phone: "+20100000000" });
    await db.insert(coreStaffBranches).values({ staffId, branchId });
    await db.insert(coreModuleActivations).values({ organizationId: orgId, module: "dispatch" });

    const values: SettingValue<number>[] = [];
    await db.insert(coreSettings).values([
      { organizationId: orgId, key: "dispatch.sla_minutes", level: "organization", scopeId: orgId, value: 40, updatedBy: "test" },
      { organizationId: orgId, key: "dispatch.sla_minutes", level: "branch", scopeId: branchId, value: 35, updatedBy: "test" },
    ]);
    for (const r of await db.select().from(coreSettings).where(eq(coreSettings.key, "dispatch.sla_minutes"))) values.push({ level: r.level, value: r.value as number, until: r.until?.toISOString() ?? null });
    expect(resolveSetting(45, values)).toEqual({ value: 35, from: "branch", state: "overridden" });

    await db.insert(coreEvents).values({ id: newId("event"), organizationId: orgId, branchId, type: "ORDER_CREATED", entityId: newId("order"), source: "core", actorKind: "integration", actorId: "foodics", occurredAt: new Date() });
    const unrelayed = await db.select().from(coreEvents).where(sql`${coreEvents.relayedAt} is null`);
    expect(unrelayed).toHaveLength(1);
    expect(unrelayed[0]!.metadata).toEqual({});

    const tables = await db.execute<{ table_name: string }>(sql`select table_name from information_schema.tables where table_schema = 'core' order by table_name collate "C"`);
    expect((tables as unknown as { rows: { table_name: string }[] }).rows.map((r) => r.table_name)).toEqual(
      ["addresses", "audit_log", "branch_locations", "branches", "brand_groups", "brands", "customers", "events", "grants", "groups", "locations", "module_activations", "order_items", "orders", "organizations", "roles", "sessions", "settings", "staff", "staff_branches", "users"].sort(),
    );
    // Step 6 left a view under each moved table's old name, for a Worker still on the previous release.
    const views = await db.execute<{ table_name: string }>(sql`select table_name from information_schema.views where table_schema = 'public' order by table_name`);
    expect((views as unknown as { rows: { table_name: string }[] }).rows.map((r) => r.table_name)).toEqual(["audit_log", "branches", "brands", "grants", "organizations", "roles", "sessions", "users"]);

    // Removing a branch removes its links, not the shared location or the staff member.
    await db.delete(branches).where(eq(branches.id, branchId));
    expect(await db.select().from(coreBranchLocations)).toHaveLength(0);
    expect(await db.select().from(coreStaffBranches)).toHaveLength(0);
    expect(await db.select().from(coreLocations)).toHaveLength(1);
    expect(await db.select().from(coreStaff)).toHaveLength(1);
    await close();
  });
});
