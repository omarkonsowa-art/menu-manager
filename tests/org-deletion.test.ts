import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { createLocalDb } from "@menu/db/local";
import { schema } from "@menu/db";
import { keys, photoFiles, type DishPhoto } from "@menu/core";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { runDueDeletions } from "../apps/api/src/org-deletion";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Organization deletion (super admin only): scheduled on a suspended organization with its exact name
 * typed, cancellable for 7 days, then purged once by the runner. Only a tombstone and a counts-only
 * platform audit entry remain, and the audit log stays append-only for everything but the purge.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
const INTERNAL = "internal-test-token";
const DAY = 24 * 60 * 60 * 1000;

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let store: ReturnType<typeof memoryStore>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let platformAdmin: ApiCall;
let orgId: string;
let orgName: string;
let other: { orgId: string; brandId: string; ownerToken: string };
/** Ids of everything the organization had, captured before the purge. */
let scope: { brandIds: string[]; branchIds: string[]; userIds: string[]; productIds: string[]; categoryIds: string[]; qrTokens: string[]; snapshotKeys: string[]; photoKeys: string[] };

const db = () => dbHandle.db;
const admin: ApiCall = (method, path, body) => accounts.admin(method, path, body);
const statusOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 200;
  } catch (e) {
    return (e as { status: number }).status;
  }
};
const org = async (id = orgId) => (await db().select().from(schema.organizations).where(eq(schema.organizations.id, id)))[0]!;
const login = (email: string) => api.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: LOCAL_PASSWORD }) });
/** The error text of a refused query, including the driver's cause. */
const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
    return "";
  } catch (e) {
    const err = e as Error & { cause?: Error };
    return `${err.message} ${err.cause?.message ?? ""}`;
  }
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", internalToken: INTERNAL });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  orgId = accounts.orgId;
  orgName = "TFG & Mabroom";
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  const owner = accounts.owner;

  // A platform admin who is not a super admin.
  await admin("POST", "/platform/admins", { email: "padmin@platform.test", name: "Plain Admin", platformRole: "platform_admin" });
  platformAdmin = client(api, await acceptInvite(api, tokenFromEmail(mailer, "padmin@platform.test", "invite"), LOCAL_PASSWORD));

  // Spread data over every kind of org-scoped row: team, menus, promotions, banners, approvals,
  // scheduled releases, support access, notification preferences, one-time tokens.
  const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await owner("POST", "/team/members", { email: "brand-manager@local.test", name: "Brand Manager", grants: [{ roleId: roles.find((r) => r.starterKey === "brand_manager")!.id, scopeType: "brand", scopeId: seed.brandId }] });
  const brandMgr = client(api, await acceptInvite(api, tokenFromEmail(mailer, "brand-manager@local.test", "invite"), LOCAL_PASSWORD));
  const catalog = await owner<{ categories: { id: string }[]; products: { id: string }[] }>("GET", `/brands/${seed.brandId}/catalog`);
  const menu = await owner<{ id: string }>("POST", `/brands/${seed.brandId}/menus`, { nameEn: "Breakfast", nameAr: "الإفطار", categoryIds: [catalog.categories[0]!.id] });
  await owner("PUT", `/branches/${seed.branchA.id}/menus/${menu.id}`, { fallback: true });
  await owner("POST", `/brands/${seed.brandId}/promotions`, { nameEn: "Lunch deal", nameAr: "عرض الغداء", kind: "percent_off", value: 10, branchIds: [seed.branchA.id], productIds: [catalog.products[0]!.id] });
  await owner("POST", `/brands/${seed.brandId}/banners`, { kicker: { en: "New", ar: "جديد" }, headline: { en: "Mixed Grill", ar: "مشويات" }, meta: { en: "", ar: "" } });
  await brandMgr("PATCH", `/products/${catalog.products[1]!.id}`, { price: 65400 });
  await brandMgr("POST", `/branches/${seed.branchB.id}/approval-requests`);
  await owner("PUT", `/branches/${seed.branchA.id}/products/${catalog.products[2]!.id}`, { priceOverride: 12300 });
  const [opt] = await dbHandle.db
    .select({ id: schema.options.id })
    .from(schema.options)
    .innerJoin(schema.optionGroups, eq(schema.optionGroups.id, schema.options.groupId))
    .innerJoin(schema.products, eq(schema.products.id, schema.optionGroups.productId))
    .where(eq(schema.products.brandId, seed.brandId))
    .limit(1);
  await owner("PUT", `/branches/${seed.branchA.id}/options/${opt!.id}/price`, { price: 999 });
  await owner("POST", `/branches/${seed.branchA.id}/schedule-publish`, { at: new Date(Date.now() + 2 * DAY).toISOString() });
  await owner("POST", "/team/support", { email: "padmin@platform.test", days: 3, note: "Help with the menu" });
  await owner("PUT", "/notifications/preferences", { email: { "release.published": false } });
  await api.request("/api/auth/forgot-password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "owner2@local.test" }) });

  // A second organization that must come through untouched.
  const o2 = await admin<{ id: string }>("POST", "/platform/organizations", { name: "Other Kitchen Co" });
  await admin("POST", `/platform/organizations/${o2.id}/owners`, { email: "owner3@other.test", name: "Other Owner" });
  const ownerToken = await acceptInvite(api, tokenFromEmail(mailer, "owner3@other.test", "invite"), LOCAL_PASSWORD);
  const otherBrand = await client(api, ownerToken)<{ id: string }>("POST", "/brands", { slug: "zz-other-grill", nameEn: "ZZ Other Grill", nameAr: "شواية" });
  other = { orgId: o2.id, brandId: otherBrand.id, ownerToken };
}, 60_000);

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("super admin export", () => {
  it("gives a super admin the same export an Owner downloads, audited with the platform actor", async () => {
    const owner = await api.request("/api/organization/export", { headers: { authorization: `Bearer ${accounts.owners[0]!.token}` } });
    const res = await api.request(`/api/platform/organizations/${orgId}/export`, { headers: { authorization: `Bearer ${accounts.adminToken}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="tfg-mabroom-export-\d{4}-\d{2}-\d{2}\.json"/);
    const [a, b] = [(await owner.json()) as Record<string, unknown>, (await res.json()) as Record<string, unknown>];
    expect(Object.keys(b)).toEqual(Object.keys(a));
    expect(b.counts).toMatchObject({ ...(a.counts as object), auditLog: (a.counts as { auditLog: number }).auditLog + 1 });
    expect((b.brands as { id: string }[]).map((x) => x.id)).toEqual([seed.brandId]);
    expect((b.exportedBy as { email: string }).email).toBe("admin@local.test");
    const [entry] = await db()
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.organizationId, orgId), eq(schema.auditLog.action, "data.export"), eq(schema.auditLog.actorKind, "platform")));
    expect(entry).toBeTruthy();
  });

  it("refuses platform admins who aren't super admins", async () => {
    expect(await statusOf(platformAdmin("GET", `/platform/organizations/${orgId}/export`))).toBe(403);
  });
});

describe("scheduling", () => {
  it("is for super admins only", async () => {
    expect(await statusOf(platformAdmin("POST", `/platform/organizations/${orgId}/deletion`, { confirmName: orgName, reason: "Contract ended" }))).toBe(403);
    expect(await statusOf(accounts.owner("POST", `/platform/organizations/${orgId}/deletion`, { confirmName: orgName, reason: "Contract ended" }))).toBe(403);
  });

  it("needs the organization to be suspended first", async () => {
    const res = await api.request(`/api/platform/organizations/${orgId}/deletion`, {
      method: "POST",
      headers: { authorization: `Bearer ${accounts.adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ confirmName: orgName, reason: "Contract ended" }),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/suspend/i);
    expect((await org()).deletionScheduledFor).toBeNull();
  });

  it("needs the exact name and a reason", async () => {
    await admin("POST", `/platform/organizations/${orgId}/suspend`, { reason: "Contract ended" });
    for (const confirmName of ["tfg & mabroom", "TFG & Mabroom ", "", undefined]) {
      expect(await statusOf(admin("POST", `/platform/organizations/${orgId}/deletion`, { confirmName, reason: "Contract ended" }))).toBe(400);
    }
    expect(await statusOf(admin("POST", `/platform/organizations/${orgId}/deletion`, { confirmName: orgName }))).toBe(400);
    expect(await statusOf(admin("POST", `/platform/organizations/${orgId}/deletion`, { confirmName: orgName, reason: "   " }))).toBe(400);
    expect((await org()).deletionScheduledFor).toBeNull();
  });

  it("schedules the purge 7 days out, audits it and tells the Owners", async () => {
    const before = Date.now();
    const res = await admin<{ deletionScheduledFor: string; deletionRequestedBy: string; deletionReason: string }>("POST", `/platform/organizations/${orgId}/deletion`, { confirmName: orgName, reason: "Contract ended" });
    const when = new Date(res.deletionScheduledFor).getTime();
    expect(when).toBeGreaterThanOrEqual(before + 7 * DAY);
    expect(when).toBeLessThanOrEqual(Date.now() + 7 * DAY);
    const row = await org();
    expect(row.status).toBe("suspended");
    expect(row.deletionReason).toBe("Contract ended");
    const [superAdmin] = await db().select().from(schema.users).where(eq(schema.users.email, "admin@local.test"));
    expect(row.deletionRequestedBy).toBe(superAdmin!.id);

    const entries = await db().select().from(schema.auditLog).where(and(eq(schema.auditLog.organizationId, orgId), eq(schema.auditLog.action, "org.delete_scheduled")));
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actor).toBe(superAdmin!.id);

    const notices = await db().select().from(schema.notifications).where(and(eq(schema.notifications.organizationId, orgId), eq(schema.notifications.event, "org.deletion_scheduled")));
    const owners = await db().select().from(schema.users).where(inArray(schema.users.email, ["owner1@local.test", "owner2@local.test"]));
    expect(notices.map((n) => n.userId).sort()).toEqual(owners.map((o) => o.id).sort());
    expect(mailer.last("owner1@local.test", "org_deletion_scheduled")?.subject).toBeTruthy();
    // The brand manager is not an Owner, so isn't told.
    expect(mailer.last("brand-manager@local.test", "org_deletion_scheduled")).toBeUndefined();
    // Detail shows it to the console.
    const detail = await admin<{ deletionScheduledFor: string; deletionRequestedByName: string }>("GET", `/platform/organizations/${orgId}`);
    expect(detail.deletionScheduledFor).toBe(res.deletionScheduledFor);
    expect(detail.deletionRequestedByName).toBe("Super Admin");
  });

  it("refuses scheduling twice", async () => {
    expect(await statusOf(admin("POST", `/platform/organizations/${orgId}/deletion`, { confirmName: orgName, reason: "Again" }))).toBe(409);
  });

  it("blocks reactivation while the deletion is pending", async () => {
    const res = await api.request(`/api/platform/organizations/${orgId}/reactivate`, {
      method: "POST",
      headers: { authorization: `Bearer ${accounts.adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ reason: "Paid after all" }),
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/cancel the deletion/i);
    expect((await org()).status).toBe("suspended");
  });

  it("cancels while pending (super admin only), and then reactivation works again", async () => {
    expect(await statusOf(platformAdmin("DELETE", `/platform/organizations/${orgId}/deletion`))).toBe(403);
    await admin("DELETE", `/platform/organizations/${orgId}/deletion`);
    const row = await org();
    expect(row.deletionScheduledFor).toBeNull();
    expect(row.deletionRequestedBy).toBeNull();
    expect(row.status).toBe("suspended");
    const entries = await db().select().from(schema.auditLog).where(and(eq(schema.auditLog.organizationId, orgId), eq(schema.auditLog.action, "org.delete_cancelled")));
    expect(entries).toHaveLength(1);
    expect(await statusOf(admin("DELETE", `/platform/organizations/${orgId}/deletion`))).toBe(409);

    await admin("POST", `/platform/organizations/${orgId}/reactivate`, { reason: "Paid after all" });
    expect((await org()).status).toBe("active");
  });
});

describe("purge runner", () => {
  let scheduledFor: Date;

  beforeAll(async () => {
    await admin("POST", `/platform/organizations/${orgId}/suspend`, { reason: "Contract ended" });
    const res = await admin<{ deletionScheduledFor: string }>("POST", `/platform/organizations/${orgId}/deletion`, { confirmName: orgName, reason: "Contract ended" });
    scheduledFor = new Date(res.deletionScheduledFor);

    const brandIds = (await db().select({ id: schema.brands.id }).from(schema.brands).where(eq(schema.brands.organizationId, orgId))).map((r) => r.id);
    const branchIds = (await db().select({ id: schema.branches.id }).from(schema.branches).where(inArray(schema.branches.brandId, brandIds))).map((r) => r.id);
    scope = {
      brandIds,
      branchIds,
      userIds: (await db().select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.organizationId, orgId))).map((r) => r.id),
      productIds: (await db().select({ id: schema.products.id }).from(schema.products).where(inArray(schema.products.brandId, brandIds))).map((r) => r.id),
      categoryIds: (await db().select({ id: schema.categories.id }).from(schema.categories).where(inArray(schema.categories.brandId, brandIds))).map((r) => r.id),
      qrTokens: (await db().select({ t: schema.qrCodes.token }).from(schema.qrCodes).where(inArray(schema.qrCodes.branchId, branchIds))).map((r) => r.t),
      snapshotKeys: (await db().select({ k: schema.publications.snapshotKey }).from(schema.publications).where(inArray(schema.publications.branchId, branchIds))).map((r) => r.k),
      photoKeys: [],
    };
    // A dish photo, stored the way the upload route stores it.
    const photo: DishPhoto = { id: "a".repeat(32), brandId: brandIds[0]!, original: "jpeg", format: "webp", widths: [320, 640], width: 640, height: 480, focal: null };
    await db().update(schema.products).set({ photo }).where(eq(schema.products.id, scope.productIds[0]!));
    scope.photoKeys = photoFiles(photo);
    // Plus a photo that was since replaced (no dish row names it), and one of the other organization's.
    scope.photoKeys.push(`media/${brandIds[0]}/${"b".repeat(32)}-320.webp`);
    for (const k of scope.photoKeys) await store.r2.put(k, new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: "image/webp" } });
    await store.r2.put(otherPhoto(), new Uint8Array([1]), { httpMetadata: { contentType: "image/webp" } });
  });
  const otherPhoto = () => `media/${other.brandId}/${"c".repeat(32)}-320.webp`;

  /** Rows still linked to the purged organization, per table. */
  const leftovers = async () => {
    const { brandIds, branchIds, userIds, productIds, categoryIds } = scope;
    const count = async (q: Promise<unknown[]>) => (await q).length;
    const s = schema;
    return {
      brands: await count(db().select().from(s.brands).where(eq(s.brands.organizationId, orgId))),
      branches: await count(db().select().from(s.branches).where(inArray(s.branches.id, branchIds))),
      products: await count(db().select().from(s.products).where(inArray(s.products.brandId, brandIds))),
      optionGroups: await count(db().select().from(s.optionGroups).where(inArray(s.optionGroups.productId, productIds))),
      categories: await count(db().select().from(s.categories).where(inArray(s.categories.brandId, brandIds))),
      placements: await count(db().select().from(s.placements).where(or(inArray(s.placements.categoryId, categoryIds), inArray(s.placements.productId, productIds)))),
      menus: await count(db().select().from(s.menus).where(inArray(s.menus.brandId, brandIds))),
      branchMenus: await count(db().select().from(s.branchMenus).where(inArray(s.branchMenus.branchId, branchIds))),
      promotions: await count(db().select().from(s.promotions).where(inArray(s.promotions.brandId, brandIds))),
      banners: await count(db().select().from(s.banners).where(inArray(s.banners.brandId, brandIds))),
      branchProducts: await count(db().select().from(s.branchProducts).where(inArray(s.branchProducts.branchId, branchIds))),
      branchOptionPrices: await count(db().select().from(s.branchOptionPrices).where(inArray(s.branchOptionPrices.branchId, branchIds))),
      qrCodes: await count(db().select().from(s.qrCodes).where(inArray(s.qrCodes.branchId, branchIds))),
      publications: await count(db().select().from(s.publications).where(inArray(s.publications.branchId, branchIds))),
      importJobs: await count(db().select().from(s.importJobs).where(inArray(s.importJobs.brandId, brandIds))),
      aiExtractions: await count(db().select().from(s.aiExtractions).where(eq(s.aiExtractions.organizationId, orgId))),
      auditLog: await count(db().select().from(s.auditLog).where(eq(s.auditLog.organizationId, orgId))),
      users: await count(db().select().from(s.users).where(or(eq(s.users.organizationId, orgId), inArray(s.users.id, userIds)))),
      roles: await count(db().select().from(s.roles).where(eq(s.roles.organizationId, orgId))),
      grants: await count(db().select().from(s.grants).where(or(eq(s.grants.organizationId, orgId), inArray(s.grants.userId, userIds)))),
      sessions: await count(db().select().from(s.sessions).where(inArray(s.sessions.userId, userIds))),
      emailTokens: await count(db().select().from(s.emailTokens).where(inArray(s.emailTokens.userId, userIds))),
      approvalPolicies: await count(db().select().from(s.approvalPolicies).where(eq(s.approvalPolicies.organizationId, orgId))),
      approvalRequests: await count(db().select().from(s.approvalRequests).where(eq(s.approvalRequests.organizationId, orgId))),
      notifications: await count(db().select().from(s.notifications).where(or(eq(s.notifications.organizationId, orgId), inArray(s.notifications.userId, userIds)))),
      notificationPreferences: await count(db().select().from(s.notificationPreferences).where(inArray(s.notificationPreferences.userId, userIds))),
      supportGrants: await count(db().select().from(s.supportGrants).where(eq(s.supportGrants.organizationId, orgId))),
      scheduledReleases: await count(db().select().from(s.scheduledReleases).where(eq(s.scheduledReleases.organizationId, orgId))),
    };
  };

  it("has real data in every table to begin with", async () => {
    const before = await leftovers();
    for (const [table, n] of Object.entries(before)) if (!["aiExtractions", "approvalPolicies"].includes(table)) expect(n, table).toBeGreaterThan(0);
    expect(store.kvKeys()).toEqual(expect.arrayContaining(scope.branchIds.map(keys.live)));
    expect(store.kvKeys()).toEqual(expect.arrayContaining(scope.qrTokens.map(keys.qr)));
  });

  it("is behind the internal bearer token", async () => {
    expect((await api.request("/api/internal/organization-deletions/run", { method: "POST" })).status).toBe(401);
    expect((await api.request("/api/internal/organization-deletions/run", { method: "POST", headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    const res = await api.request("/api/internal/organization-deletions/run", { method: "POST", headers: { authorization: `Bearer ${INTERNAL}` } });
    expect(res.status).toBe(200);
    // Not due yet (it's 7 days out).
    expect(await res.json()).toEqual({ ran: 0, results: [] });
  });

  it("does nothing before the scheduled time", async () => {
    expect(await runDueDeletions(db(), store, new Date(scheduledFor.getTime() - 60_000))).toEqual([]);
    expect((await org()).status).toBe("suspended");
    expect((await leftovers()).brands).toBe(1);
  });

  it("purges everything once due", async () => {
    const [superAdmin] = await db().select().from(schema.users).where(eq(schema.users.email, "admin@local.test"));
    const otherAuditBefore = (await db().select().from(schema.auditLog).where(eq(schema.auditLog.organizationId, other.orgId))).length;
    const ownerSession = accounts.owners[0]!.token;
    const at = new Date(scheduledFor.getTime() + 60_000);

    const results = await runDueDeletions(db(), store, at);
    expect(results).toHaveLength(1);
    expect(results[0]!.organizationId).toBe(orgId);
    expect(results[0]!.counts.users).toBe(scope.userIds.length);
    expect(results[0]!.branchIds.sort()).toEqual([...scope.branchIds].sort());

    // No org-scoped rows remain.
    for (const [table, n] of Object.entries(await leftovers())) expect(n, table).toBe(0);

    // Published menus and QR targets are gone from the store; the other organization's keys aren't touched.
    const kv = store.kvKeys();
    for (const id of scope.branchIds) expect(kv).not.toContain(keys.live(id));
    for (const t of scope.qrTokens) expect(kv).not.toContain(keys.qr(t));
    for (const k of scope.snapshotKeys) expect(store.r2Keys()).not.toContain(k);
    expect(scope.photoKeys).toHaveLength(4);
    for (const k of scope.photoKeys) expect(store.r2Keys()).not.toContain(k);
    expect(store.r2Keys()).toContain(otherPhoto());

    // Its people can't sign in, and old sessions are dead.
    for (const email of ["owner1@local.test", "owner2@local.test", "brand-manager@local.test"]) expect((await login(email)).status).toBe(401);
    expect((await api.request("/api/auth/me", { headers: { authorization: `Bearer ${ownerSession}` } })).status).toBe(401);

    // Tombstone.
    const t = await org();
    expect(t.status).toBe("deleted");
    expect(t.name).toBe(orgName);
    expect(t.purgedAt?.getTime()).toBe(at.getTime());
    expect(t.deletionRequestedBy).toBe(superAdmin!.id);
    expect(t.purgedScope).toEqual({ brandIds: scope.brandIds, branchIds: expect.arrayContaining(scope.branchIds) });

    // One platform-level entry with counts only.
    const purged = await db().select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "org.purged"), eq(schema.auditLog.entityId, orgId)));
    expect(purged).toHaveLength(1);
    expect(purged[0]!.organizationId).toBeNull();
    expect(purged[0]!.actorKind).toBe("system");
    const after = purged[0]!.after as { counts: Record<string, number> };
    expect(Object.values(after.counts).every((n) => typeof n === "number")).toBe(true);
    expect(after.counts.auditLog).toBeGreaterThan(0);
    const text = JSON.stringify(purged[0]);
    for (const pii of ["owner1@local.test", "Owner One", "Brand Manager", "Seekh Mashwy", "Contract ended"]) expect(text).not.toContain(pii);

    // The other organization is untouched and its people still sign in.
    expect((await db().select().from(schema.brands).where(eq(schema.brands.id, other.brandId))).length).toBe(1);
    expect((await db().select().from(schema.auditLog).where(eq(schema.auditLog.organizationId, other.orgId))).length).toBeGreaterThanOrEqual(otherAuditBefore);
    expect((await login("owner3@other.test")).status).toBe(200);
    // Platform accounts stay.
    expect((await login("admin@local.test")).status).toBe(200);
    expect((await login("padmin@platform.test")).status).toBe(200);
  });

  it("does nothing on a second run", async () => {
    expect(await runDueDeletions(db(), store, new Date(scheduledFor.getTime() + 2 * DAY))).toEqual([]);
    expect(await db().select().from(schema.auditLog).where(eq(schema.auditLog.action, "org.purged"))).toHaveLength(1);
  });

  it("leaves a tombstone the console can show but not change", async () => {
    const detail = await admin<{ status: string; name: string; owners: unknown[]; brands: unknown[] }>("GET", `/platform/organizations/${orgId}`);
    expect(detail).toMatchObject({ status: "deleted", name: orgName, owners: [], brands: [] });
    expect(await statusOf(admin("POST", `/platform/organizations/${orgId}/suspend`, { reason: "x" }))).toBe(409);
    expect(await statusOf(admin("POST", `/platform/organizations/${orgId}/owners`, { email: "new@local.test" }))).toBe(409);
    expect(await statusOf(admin("POST", `/platform/organizations/${orgId}/deletion`, { confirmName: orgName, reason: "x" }))).toBe(409);
    expect(await statusOf(admin("GET", `/platform/organizations/${orgId}/export`))).toBe(409);
  });
});

describe("audit log outside the purge", () => {
  it("still refuses deleting, changing or truncating entries", async () => {
    expect(await refusal(db().execute(sql`delete from core.audit_log where organization_id = ${other.orgId}`))).toMatch(/append-only/);
    expect(await refusal(db().execute(sql`update core.audit_log set action = 'x' where organization_id = ${other.orgId}`))).toMatch(/append-only/);
    expect(await refusal(db().execute(sql`delete from core.audit_log where action = 'org.purged'`))).toMatch(/append-only/);
    expect(await refusal(db().execute(sql`truncate core.audit_log`))).toMatch(/append-only/);
  });

  it("only lets the purge setting delete the named organization's rows, never update them, and only in its transaction", async () => {
    // Named for one organization, rows of another (or platform-level ones) still can't go.
    expect(
      await refusal(
        db().transaction(async (tx) => {
          await tx.execute(sql`select set_config('menu.audit_purge_org', ${"org_does_not_exist"}, true)`);
          await tx.execute(sql`delete from core.audit_log where organization_id = ${other.orgId}`);
        }),
      ),
    ).toMatch(/append-only/);
    expect(
      await refusal(
        db().transaction(async (tx) => {
          await tx.execute(sql`select set_config('menu.audit_purge_org', ${other.orgId}, true)`);
          await tx.execute(sql`delete from core.audit_log where organization_id is null`);
        }),
      ),
    ).toMatch(/append-only/);
    // Named for this organization: updates are still refused.
    expect(
      await refusal(
        db().transaction(async (tx) => {
          await tx.execute(sql`select set_config('menu.audit_purge_org', ${other.orgId}, true)`);
          await tx.execute(sql`update core.audit_log set action = 'x' where organization_id = ${other.orgId}`);
        }),
      ),
    ).toMatch(/append-only/);
    // The setting ends with its transaction.
    await db().transaction(async (tx) => {
      await tx.execute(sql`select set_config('menu.audit_purge_org', ${other.orgId}, true)`);
    });
    expect(await refusal(db().execute(sql`delete from core.audit_log where organization_id = ${other.orgId}`))).toMatch(/append-only/);
    expect((await db().select().from(schema.auditLog).where(eq(schema.auditLog.organizationId, other.orgId))).length).toBeGreaterThan(0);
    expect((await db().select().from(schema.auditLog).where(isNull(schema.auditLog.organizationId))).length).toBeGreaterThan(0);
  });
});
