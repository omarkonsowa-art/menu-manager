import { and, eq, inArray, isNotNull, lte, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { schema, type Db } from "@menu/db";
import { keys, photoFiles, type DishPhoto } from "@menu/core";
import { audit } from "./audit";
import type { MenuStore } from "./store";

const {
  organizations, brands, banners, branches, products, optionGroups, options, categories, placements, menus, branchMenus, promotions,
  branchProducts, branchOptionPrices, qrCodes, placeCodes, publications, importJobs, aiExtractions, auditLog, users, roles, grants, sessions,
  emailTokens, approvalPolicies, approvalRequests, notifications, notificationPreferences, featureSuggestions, supportGrants, scheduledReleases, designVersions,
  designSchedules, brandMedia, posFiles, posPriceLists, channelPrices,
  coreGroups, coreLocations, coreStaff, coreModuleActivations, coreSettings, coreEvents, coreOrders, coreOrderCounters, corePayments, coreCustomers, coreCustomerCodes, coreCustomerSessions, coreCustomerDevices,
  dispatchDrivers, dispatchRuns, dispatchDeliveryTasks, dispatchFleetPools, dispatchExceptions,
  loyaltyConfigVersions, loyaltyMembers, loyaltyOrders, loyaltyXpLedger, loyaltyTokenLedger, loyaltyTokenLots, loyaltyRedemptions, loyaltyRewards, loyaltyMemberAchievements, loyaltyAchievements, loyaltyMemberChallenges, loyaltyChallenges, loyaltyNotifications, loyaltyNoticePrefs, loyaltyExperiments, loyaltyPrograms, loyaltyProgramBrands,
} = schema;

/** How long a scheduled deletion waits before the purge, so it can still be cancelled. */
export const DELETION_DELAY_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Transaction-local setting the audit log trigger checks (migration 0013): while it names an
 * organization, that organization's audit rows, and only those, may be deleted.
 */
const AUDIT_PURGE_SETTING = "menu.audit_purge_org";

export interface PurgeResult {
  organizationId: string;
  /** Rows deleted per table. Counts only: nothing identifying is kept. */
  counts: Record<string, number>;
  /** The organization's brand and branch ids, for deleting its raw analytics events (kept outside this purge). */
  brandIds: string[];
  branchIds: string[];
}

/**
 * Purges one organization whose deletion is due. Runs in one transaction that starts by claiming the
 * organization with a conditional update (suspended, deletion due → deleted), so two runners can't
 * both purge it, and a failure part way leaves everything as it was for the next run to retry.
 * Returns null when another runner already took it, or the deletion was cancelled meanwhile.
 */
async function purge(db: Db, store: MenuStore, orgId: string, now: Date): Promise<PurgeResult | null> {
  return db.transaction(async (tx) => {
    const [org] = await tx
      .update(organizations)
      .set({ status: "deleted", purgedAt: now })
      .where(and(eq(organizations.id, orgId), eq(organizations.status, "suspended"), isNotNull(organizations.deletionScheduledFor), lte(organizations.deletionScheduledFor, now)))
      .returning();
    if (!org) return null;

    const ids = async <T extends Record<string, unknown>>(rows: Promise<T[]>, key: keyof T) => (await rows).map((r) => r[key] as string);
    const brandIds = await ids(tx.select({ id: brands.id }).from(brands).where(eq(brands.organizationId, orgId)), "id");
    const branchIds = brandIds.length ? await ids(tx.select({ id: branches.id }).from(branches).where(inArray(branches.brandId, brandIds)), "id") : [];
    const userIds = await ids(tx.select({ id: users.id }).from(users).where(eq(users.organizationId, orgId)), "id");
    const productIds = brandIds.length ? await ids(tx.select({ id: products.id }).from(products).where(inArray(products.brandId, brandIds)), "id") : [];
    const categoryIds = brandIds.length ? await ids(tx.select({ id: categories.id }).from(categories).where(inArray(categories.brandId, brandIds)), "id") : [];
    const groupIds = productIds.length ? await ids(tx.select({ id: optionGroups.id }).from(optionGroups).where(inArray(optionGroups.productId, productIds)), "id") : [];
    const placeTokens = await ids(tx.select({ token: placeCodes.token }).from(placeCodes).where(eq(placeCodes.organizationId, orgId)), "token");
    const qrTokens = branchIds.length ? await ids(tx.select({ token: qrCodes.token }).from(qrCodes).where(inArray(qrCodes.branchId, branchIds)), "token") : [];
    const photoKeys = productIds.length
      ? (await tx.select({ photo: products.photo }).from(products).where(inArray(products.id, productIds))).flatMap((r) => (r.photo ? photoFiles(r.photo as DishPhoto) : []))
      : [];
    const posFileKeys = await ids(tx.select({ key: posFiles.fileKey }).from(posFiles).where(eq(posFiles.organizationId, orgId)), "key");
    const snapshotKeys = branchIds.length ? await ids(tx.select({ key: publications.snapshotKey }).from(publications).where(inArray(publications.branchId, branchIds)), "key") : [];

    const counts: Record<string, number> = {};
    /** Deletes the rows matching `where` (skipped when it needs ids and there are none) and counts them. */
    const wipe = async (name: string, table: PgTable, counted: PgColumn, where: SQL | undefined | null) => {
      if (!where) return void (counts[name] = 0);
      counts[name] = (await tx.delete(table).where(where).returning({ x: counted })).length;
    };
    const any = (col: PgColumn, list: string[]) => (list.length ? inArray(col, list) : null);

    // Children first, so no foreign key is left pointing at a deleted row.
    await wipe("scheduledReleases", scheduledReleases, scheduledReleases.id, eq(scheduledReleases.organizationId, orgId));
    await wipe("approvalRequests", approvalRequests, approvalRequests.id, eq(approvalRequests.organizationId, orgId));
    await wipe("approvalPolicies", approvalPolicies, approvalPolicies.id, eq(approvalPolicies.organizationId, orgId));
    await wipe("supportGrants", supportGrants, supportGrants.id, eq(supportGrants.organizationId, orgId));
    await wipe("grants", grants, grants.id, eq(grants.organizationId, orgId));
    await wipe("notifications", notifications, notifications.id, userIds.length ? or(eq(notifications.organizationId, orgId), inArray(notifications.userId, userIds)) : eq(notifications.organizationId, orgId));
    await wipe("featureSuggestions", featureSuggestions, featureSuggestions.id, userIds.length ? or(eq(featureSuggestions.organizationId, orgId), inArray(featureSuggestions.userId, userIds)) : eq(featureSuggestions.organizationId, orgId));
    await wipe("notificationPreferences", notificationPreferences, notificationPreferences.userId, any(notificationPreferences.userId, userIds));
    await wipe("sessions", sessions, sessions.userId, any(sessions.userId, userIds));
    await wipe("emailTokens", emailTokens, emailTokens.userId, any(emailTokens.userId, userIds));
    await wipe("placeCodes", placeCodes, placeCodes.token, eq(placeCodes.organizationId, orgId));
    await wipe("qrCodes", qrCodes, qrCodes.token, any(qrCodes.branchId, branchIds));
    await wipe("publications", publications, publications.id, any(publications.branchId, branchIds));
    await wipe("branchMenus", branchMenus, branchMenus.branchId, any(branchMenus.branchId, branchIds));
    await wipe("branchProducts", branchProducts, branchProducts.branchId, any(branchProducts.branchId, branchIds));
    await wipe("channelPrices", channelPrices, channelPrices.branchId, any(channelPrices.branchId, branchIds));
    await wipe("posPriceLists", posPriceLists, posPriceLists.listId, eq(posPriceLists.organizationId, orgId));
    await wipe("branchOptionPrices", branchOptionPrices, branchOptionPrices.branchId, any(branchOptionPrices.branchId, branchIds));
    await wipe("placements", placements, placements.productId, any(placements.categoryId, categoryIds));
    await wipe("options", options, options.id, any(options.groupId, groupIds));
    await wipe("optionGroups", optionGroups, optionGroups.id, any(optionGroups.productId, productIds));
    await wipe("products", products, products.id, any(products.brandId, brandIds));
    await wipe("categories", categories, categories.id, any(categories.brandId, brandIds));
    await wipe("menus", menus, menus.id, any(menus.brandId, brandIds));
    await wipe("promotions", promotions, promotions.id, any(promotions.brandId, brandIds));
    await wipe("banners", banners, banners.id, any(banners.brandId, brandIds));
    await wipe("designVersions", designVersions, designVersions.id, any(designVersions.brandId, brandIds));
    await wipe("designSchedules", designSchedules, designSchedules.id, any(designSchedules.brandId, brandIds));
    await wipe("brandMedia", brandMedia, brandMedia.id, any(brandMedia.brandId, brandIds));
    await wipe("importJobs", importJobs, importJobs.id, any(importJobs.brandId, brandIds));
    // Crumb Loyalty: ledgers, lots, guest state and config point at Core customers and orders, all by program.
    const programIds = tx.select({ id: loyaltyPrograms.id }).from(loyaltyPrograms).where(eq(loyaltyPrograms.organizationId, orgId));
    await wipe("loyaltyExperiments", loyaltyExperiments, loyaltyExperiments.id, inArray(loyaltyExperiments.programId, programIds));
    await wipe("loyaltyNotifications", loyaltyNotifications, loyaltyNotifications.id, inArray(loyaltyNotifications.programId, programIds));
    await wipe("loyaltyNoticePrefs", loyaltyNoticePrefs, loyaltyNoticePrefs.customerId, inArray(loyaltyNoticePrefs.programId, programIds));
    await wipe("loyaltyRedemptions", loyaltyRedemptions, loyaltyRedemptions.id, inArray(loyaltyRedemptions.programId, programIds));
    await wipe("loyaltyRewards", loyaltyRewards, loyaltyRewards.id, inArray(loyaltyRewards.programId, programIds));
    await wipe("loyaltyMemberAchievements", loyaltyMemberAchievements, loyaltyMemberAchievements.id, inArray(loyaltyMemberAchievements.programId, programIds));
    await wipe("loyaltyAchievements", loyaltyAchievements, loyaltyAchievements.id, inArray(loyaltyAchievements.programId, programIds));
    await wipe("loyaltyMemberChallenges", loyaltyMemberChallenges, loyaltyMemberChallenges.id, inArray(loyaltyMemberChallenges.programId, programIds));
    await wipe("loyaltyChallenges", loyaltyChallenges, loyaltyChallenges.id, inArray(loyaltyChallenges.programId, programIds));
    await wipe("loyaltyXpLedger", loyaltyXpLedger, loyaltyXpLedger.id, inArray(loyaltyXpLedger.programId, programIds));
    await wipe("loyaltyTokenLedger", loyaltyTokenLedger, loyaltyTokenLedger.id, inArray(loyaltyTokenLedger.programId, programIds));
    await wipe("loyaltyTokenLots", loyaltyTokenLots, loyaltyTokenLots.id, inArray(loyaltyTokenLots.programId, programIds));
    await wipe("loyaltyOrders", loyaltyOrders, loyaltyOrders.orderId, inArray(loyaltyOrders.programId, programIds));
    await wipe("loyaltyMembers", loyaltyMembers, loyaltyMembers.customerId, inArray(loyaltyMembers.programId, programIds));
    await wipe("loyaltyConfigVersions", loyaltyConfigVersions, loyaltyConfigVersions.version, inArray(loyaltyConfigVersions.programId, programIds));
    await wipe("loyaltyProgramBrands", loyaltyProgramBrands, loyaltyProgramBrands.brandId, inArray(loyaltyProgramBrands.programId, programIds));
    await wipe("loyaltyPrograms", loyaltyPrograms, loyaltyPrograms.id, eq(loyaltyPrograms.organizationId, orgId));
    // Crumb Dispatch first, since it points at Core orders and staff. Stops and assignments go with
    // their runs, shifts, GPS points, cash ledger and counts and branch links with their drivers, pool members with their pools, all by cascade.
    await wipe("dispatchExceptions", dispatchExceptions, dispatchExceptions.id, eq(dispatchExceptions.organizationId, orgId));
    await wipe("dispatchRuns", dispatchRuns, dispatchRuns.id, eq(dispatchRuns.organizationId, orgId));
    await wipe("dispatchDeliveryTasks", dispatchDeliveryTasks, dispatchDeliveryTasks.id, eq(dispatchDeliveryTasks.organizationId, orgId));
    await wipe("dispatchFleetPools", dispatchFleetPools, dispatchFleetPools.id, eq(dispatchFleetPools.organizationId, orgId));
    await wipe("dispatchDrivers", dispatchDrivers, dispatchDrivers.id, eq(dispatchDrivers.organizationId, orgId));
    // Crumb Core (staff branch links, branch locations and brand groups go with their rows by cascade).
    // Orders first (their items go by cascade), then customers (their addresses go by cascade).
    // Online payments point at branches and orders.
    await wipe("corePayments", corePayments, corePayments.id, eq(corePayments.organizationId, orgId));
    await wipe("coreOrders", coreOrders, coreOrders.id, eq(coreOrders.organizationId, orgId));
    await wipe("coreOrderCounters", coreOrderCounters, coreOrderCounters.day, eq(coreOrderCounters.organizationId, orgId));
    // Guest app sign-ins and codes, then customers (their addresses go by cascade).
    await wipe("coreCustomerSessions", coreCustomerSessions, coreCustomerSessions.tokenHash, eq(coreCustomerSessions.organizationId, orgId));
    await wipe("coreCustomerDevices", coreCustomerDevices, coreCustomerDevices.id, eq(coreCustomerDevices.organizationId, orgId));
    await wipe("coreCustomerCodes", coreCustomerCodes, coreCustomerCodes.id, eq(coreCustomerCodes.organizationId, orgId));
    await wipe("coreCustomers", coreCustomers, coreCustomers.id, eq(coreCustomers.organizationId, orgId));
    await wipe("coreStaff", coreStaff, coreStaff.id, eq(coreStaff.organizationId, orgId));
    await wipe("coreLocations", coreLocations, coreLocations.id, eq(coreLocations.organizationId, orgId));
    await wipe("coreGroups", coreGroups, coreGroups.id, eq(coreGroups.organizationId, orgId));
    await wipe("coreSettings", coreSettings, coreSettings.key, eq(coreSettings.organizationId, orgId));
    await wipe("coreModuleActivations", coreModuleActivations, coreModuleActivations.module, eq(coreModuleActivations.organizationId, orgId));
    await wipe("coreEvents", coreEvents, coreEvents.id, eq(coreEvents.organizationId, orgId));
    await wipe("branches", branches, branches.id, any(branches.id, branchIds));
    await wipe("brands", brands, brands.id, eq(brands.organizationId, orgId));
    await wipe("posFiles", posFiles, posFiles.id, eq(posFiles.organizationId, orgId));
    await wipe("aiExtractions", aiExtractions, aiExtractions.id, eq(aiExtractions.organizationId, orgId));
    await wipe("users", users, users.id, eq(users.organizationId, orgId));
    await wipe("roles", roles, roles.id, eq(roles.organizationId, orgId));
    // The one narrow exception to the append-only audit log: this transaction, this organization.
    await tx.execute(sql`select set_config(${AUDIT_PURGE_SETTING}, ${orgId}, true)`);
    await wipe("auditLog", auditLog, auditLog.id, eq(auditLog.organizationId, orgId));
    await tx.execute(sql`select set_config(${AUDIT_PURGE_SETTING}, '', true)`);

    // The tombstone: name, when it was purged and who asked for it (deletionRequestedBy), plus ids only.
    await tx.update(organizations).set({ purgedScope: { brandIds, branchIds } }).where(eq(organizations.id, orgId));
    // Platform-level record that it happened (organizationId null, so it isn't part of any organization's log).
    await audit(tx, {
      actor: "system",
      actorKind: "system",
      organizationId: null,
      action: "org.purged",
      entity: "organization",
      entityId: orgId,
      brandId: null,
      branchId: null,
      after: { counts, requestedBy: org.deletionRequestedBy, scheduledFor: org.deletionScheduledFor, purgedAt: now },
    });

    // Guests: take the published menus and QR targets down. Done before the commit, so a store failure
    // rolls the purge back and the next run tries again (deleting a key twice is harmless).
    for (const id of branchIds) {
      await store.kv.delete(keys.live(id));
      await store.kv.delete(keys.hidden(id));
    }
    for (const token of qrTokens) {
      await store.kv.delete(keys.qr(token));
      await store.kv.delete(keys.qrTable(token));
    }
    for (const token of placeTokens) await store.kv.delete(keys.place(token));
    if (store.r2.delete) {
      // Replaced and removed photos are kept for undo and older publications, so the dish rows don't
      // name them all: sweep each brand's media folder as well.
      const files = new Set(photoKeys);
      if (store.r2.list) {
        for (const brandId of brandIds) {
          let cursor: string | undefined;
          do {
            const page = await store.r2.list({ prefix: `media/${brandId}/`, cursor });
            for (const o of page.objects) files.add(o.key);
            cursor = page.truncated ? page.cursor : undefined;
          } while (cursor);
        }
      }
      for (const key of [...snapshotKeys, ...posFileKeys, ...files]) await store.r2.delete(key);
    }

    return { organizationId: orgId, counts, brandIds, branchIds };
  });
}

/**
 * Purges every organization whose scheduled deletion is due at `now`, each exactly once (see purge).
 * Called by the scheduler through POST /api/internal/organization-deletions/run.
 */
export async function runDueDeletions(db: Db, store: MenuStore, now: Date = new Date()): Promise<PurgeResult[]> {
  const due = await db
    .select({ id: organizations.id })
    .from(organizations)
    .where(and(eq(organizations.status, "suspended"), isNotNull(organizations.deletionScheduledFor), lte(organizations.deletionScheduledFor, now)));
  const out: PurgeResult[] = [];
  for (const { id } of due) {
    const done = await purge(db, store, id, now);
    if (done) out.push(done);
  }
  return out;
}
