import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { schema } from "@menu/db";
import { revokeAllSessions } from "../auth/sessions";
import { ensureStarterRoles, findOrCreateMember, insertGrants, normalizeEmail, publicUser, resolveGrantInput, sendInvite } from "../accounts";
import { createBrand, type BrandInput } from "../brands";
import { audit } from "../audit";
import { actorOf, platform, type ApiDeps, type AppEnv } from "../env";
import { newId } from "../ids";
import { notifyOwnerChange } from "../notify";

const { organizations, brands, branches, users, grants } = schema;

/**
 * Platform console (super admin and platform admins). It sets up organizations and Owner accounts and
 * manages admins. It never edits menus, prices, branding or releases, and it does not manage restaurant
 * staff: Owners add everyone else from the Team screen.
 */
export function registerPlatformRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  const orgOr404 = async (orgId: string) => {
    const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId));
    if (!org) throw new HTTPException(404, { message: "Organization not found" });
    return org;
  };

  /** Owner grants of one organization, grouped by person. */
  const ownersOf = async (orgId: string) => {
    const roles = await ensureStarterRoles(db, orgId);
    const ownerRoleId = roles.get("owner")!.id;
    const rows = await db
      .select({ user: users, grant: grants })
      .from(grants)
      .innerJoin(users, eq(users.id, grants.userId))
      .where(and(eq(grants.organizationId, orgId), eq(grants.roleId, ownerRoleId)))
      .orderBy(asc(users.createdAt));
    const byUser = new Map<string, { user: ReturnType<typeof publicUser>; scope: "all_brands" | string[] }>();
    for (const { user, grant } of rows) {
      const entry = byUser.get(user.id) ?? { user: publicUser(user), scope: [] as string[] };
      if (grant.scopeType === "organization") entry.scope = "all_brands";
      else if (entry.scope !== "all_brands") (entry.scope as string[]).push(grant.scopeId);
      byUser.set(user.id, entry);
    }
    return { ownerRoleId, owners: [...byUser.values()] };
  };

  /** Replaces a person's Owner grants: whole organization when brandIds is empty or missing, otherwise those brands. */
  const setOwnerScope = async (orgId: string, userId: string, brandIds: string[] | undefined | null, by: ReturnType<typeof actorOf>) => {
    const ownerRoleId = (await ensureStarterRoles(db, orgId)).get("owner")!.id;
    const wanted = brandIds?.length
      ? await Promise.all([...new Set(brandIds)].map((id) => resolveGrantInput(db, orgId, { roleId: ownerRoleId, scopeType: "brand", scopeId: id })))
      : [await resolveGrantInput(db, orgId, { roleId: ownerRoleId, scopeType: "organization", scopeId: orgId })];
    const removed = await db.delete(grants).where(and(eq(grants.userId, userId), eq(grants.roleId, ownerRoleId))).returning();
    for (const r of removed) await audit(db, { ...by, organizationId: orgId, action: "grant.remove", entity: "user", entityId: userId, before: r });
    await insertGrants(db, userId, orgId, wanted, { ...by, organizationId: orgId });
  };

  /* ----- organizations ----- */

  app.get("/platform/organizations", async (c) => {
    platform(c);
    const orgs = await db.select().from(organizations).orderBy(asc(organizations.createdAt));
    const brandRows = await db.select({ id: brands.id, organizationId: brands.organizationId, nameEn: brands.nameEn, nameAr: brands.nameAr, slug: brands.slug }).from(brands);
    return c.json(orgs.map((o) => ({ ...o, brands: brandRows.filter((b) => b.organizationId === o.id) })));
  });

  app.post("/platform/organizations", async (c) => {
    const p = platform(c);
    const { name } = await c.req.json<{ name?: string }>();
    if (!name?.trim()) throw new HTTPException(400, { message: "Give the organization a name" });
    const org = { id: newId("org"), name: name.trim() };
    await db.insert(organizations).values(org);
    await ensureStarterRoles(db, org.id);
    await audit(db, { ...actorOf(p), organizationId: org.id, action: "create", entity: "organization", entityId: org.id, after: org });
    return c.json(org, 201);
  });

  app.get("/platform/organizations/:orgId", async (c) => {
    platform(c);
    const org = await orgOr404(c.req.param("orgId"));
    const brandRows = await db.select().from(brands).where(eq(brands.organizationId, org.id)).orderBy(asc(brands.createdAt));
    const branchRows = brandRows.length ? await db.select().from(branches).where(inArray(branches.brandId, brandRows.map((b) => b.id))) : [];
    const { owners } = await ownersOf(org.id);
    return c.json({
      ...org,
      brands: brandRows.map((b) => ({ id: b.id, slug: b.slug, nameEn: b.nameEn, nameAr: b.nameAr, branches: branchRows.filter((x) => x.brandId === b.id).map((x) => ({ id: x.id, slug: x.slug, nameEn: x.nameEn, nameAr: x.nameAr })) })),
      owners,
    });
  });

  /** Brand shells for onboarding. Content (catalog, prices, branding) is then the Owners' job. */
  app.post("/platform/organizations/:orgId/brands", async (c) => {
    const p = platform(c);
    const org = await orgOr404(c.req.param("orgId"));
    const b = await c.req.json<BrandInput>();
    return c.json(await createBrand(db, org.id, b, { ...actorOf(p), organizationId: org.id }), 201);
  });

  /* ----- Owner accounts ----- */

  app.get("/platform/organizations/:orgId/owners", async (c) => {
    platform(c);
    const org = await orgOr404(c.req.param("orgId"));
    return c.json((await ownersOf(org.id)).owners);
  });

  /**
   * Create an Owner account (or make an existing member an Owner) and connect it to the whole
   * organization or to chosen brands. New accounts get an invitation email to set their password.
   */
  app.post("/platform/organizations/:orgId/owners", async (c) => {
    const p = platform(c);
    const org = await orgOr404(c.req.param("orgId"));
    const { email, name, brandIds } = await c.req.json<{ email?: string; name?: string; brandIds?: string[] }>();
    const { user, created } = await findOrCreateMember(db, org.id, normalizeEmail(email), name ?? "");
    const by = { ...actorOf(p), organizationId: org.id };
    if (created) await audit(db, { ...by, action: "create", entity: "user", entityId: user.id, after: publicUser(user) });
    const wasOwner = (await ownersOf(org.id)).owners.some((o) => o.user.id === user.id);
    await setOwnerScope(org.id, user.id, brandIds, by);
    const invited = await sendInvite(db, deps, user, p.user.name || "The platform admin");
    if (!wasOwner) await notifyOwnerChange(db, deps, { orgId: org.id, userId: user.id, added: true, actor: p.user.id, actorName: p.user.name || p.user.email });
    return c.json({ user: publicUser(user), invited }, created ? 201 : 200);
  });

  /** Change which brands an Owner is connected to. Empty or missing brandIds = all brands. */
  app.put("/platform/organizations/:orgId/owners/:userId", async (c) => {
    const p = platform(c);
    const org = await orgOr404(c.req.param("orgId"));
    const userId = c.req.param("userId");
    const { owners } = await ownersOf(org.id);
    if (!owners.some((o) => o.user.id === userId)) throw new HTTPException(404, { message: "Owner not found" });
    const { brandIds } = await c.req.json<{ brandIds?: string[] | null }>();
    await setOwnerScope(org.id, userId, brandIds, { ...actorOf(p), organizationId: org.id });
    return c.json((await ownersOf(org.id)).owners.find((o) => o.user.id === userId));
  });

  /** Remove Owner access. Any other roles the person holds stay. */
  app.delete("/platform/organizations/:orgId/owners/:userId", async (c) => {
    const p = platform(c);
    const org = await orgOr404(c.req.param("orgId"));
    const { ownerRoleId } = await ownersOf(org.id);
    const removed = await db.delete(grants).where(and(eq(grants.userId, c.req.param("userId")), eq(grants.roleId, ownerRoleId))).returning();
    if (!removed.length) throw new HTTPException(404, { message: "Owner not found" });
    for (const r of removed) await audit(db, { ...actorOf(p), organizationId: org.id, action: "grant.remove", entity: "user", entityId: r.userId, before: r });
    await notifyOwnerChange(db, deps, { orgId: org.id, userId: removed[0]!.userId, added: false, actor: p.user.id, actorName: p.user.name || p.user.email });
    return c.json({ ok: true });
  });

  /* ----- account actions (Owners and platform admins only) ----- */

  /** The console may act on Owner accounts and platform accounts, not on restaurant staff. */
  const managedAccount = async (p: ReturnType<typeof platform>, userId: string) => {
    const [user] = await db.select().from(users).where(eq(users.id, userId));
    if (!user) throw new HTTPException(404, { message: "Account not found" });
    if (user.kind === "platform" && p.user.platformRole !== "super_admin") throw new HTTPException(403, { message: "Only a super admin can manage admin accounts" });
    if (user.kind === "merchant") {
      const isOwner = (await ownersOf(user.organizationId!)).owners.some((o) => o.user.id === userId);
      if (!isOwner) throw new HTTPException(403, { message: "Only Owner accounts are managed here. Owners manage their own team." });
    }
    return user;
  };

  app.post("/platform/users/:userId/resend-invite", async (c) => {
    const p = platform(c);
    const user = await managedAccount(p, c.req.param("userId"));
    if (!(await sendInvite(db, deps, user, p.user.name || "The platform admin"))) throw new HTTPException(400, { message: "This person has already set a password" });
    return c.json({ ok: true });
  });

  app.post("/platform/users/:userId/disable", async (c) => {
    const p = platform(c);
    const user = await managedAccount(p, c.req.param("userId"));
    if (user.id === p.user.id) throw new HTTPException(400, { message: "You can't disable your own account" });
    if (user.platformRole === "super_admin") await assertAnotherSuperAdmin(user.id);
    await db.update(users).set({ status: "disabled", updatedAt: new Date() }).where(eq(users.id, user.id));
    await revokeAllSessions(db, user.id);
    await audit(db, { ...actorOf(p), organizationId: user.organizationId, action: "user.disable", entity: "user", entityId: user.id });
    return c.json({ ok: true });
  });

  app.post("/platform/users/:userId/enable", async (c) => {
    const p = platform(c);
    const user = await managedAccount(p, c.req.param("userId"));
    if (user.status !== "disabled") return c.json({ ok: true });
    const status = user.passwordHash ? "active" : "invited";
    await db.update(users).set({ status, updatedAt: new Date() }).where(eq(users.id, user.id));
    await audit(db, { ...actorOf(p), organizationId: user.organizationId, action: "user.enable", entity: "user", entityId: user.id });
    return c.json({ ok: true, status });
  });

  /** Signs the person out on every device. */
  app.post("/platform/users/:userId/sign-out", async (c) => {
    const p = platform(c);
    const user = await managedAccount(p, c.req.param("userId"));
    await revokeAllSessions(db, user.id);
    await audit(db, { ...actorOf(p), organizationId: user.organizationId, action: "user.sign_out_all", entity: "user", entityId: user.id });
    return c.json({ ok: true });
  });

  /* ----- platform admins ----- */

  const assertAnotherSuperAdmin = async (excludingId: string) => {
    const others = await db.select({ id: users.id }).from(users).where(and(eq(users.platformRole, "super_admin"), eq(users.status, "active"), ne(users.id, excludingId)));
    if (!others.length) throw new HTTPException(400, { message: "There must always be at least one active super admin" });
  };

  app.get("/platform/admins", async (c) => {
    platform(c);
    return c.json((await db.select().from(users).where(eq(users.kind, "platform")).orderBy(asc(users.createdAt))).map(publicUser));
  });

  app.post("/platform/admins", async (c) => {
    const p = platform(c, true);
    const { email, name, platformRole } = await c.req.json<{ email?: string; name?: string; platformRole?: "super_admin" | "platform_admin" }>();
    if (platformRole !== "super_admin" && platformRole !== "platform_admin") throw new HTTPException(400, { message: "platformRole must be super_admin or platform_admin" });
    const e = normalizeEmail(email);
    const [existing] = await db.select().from(users).where(eq(users.email, e));
    if (existing) throw new HTTPException(409, { message: "This email already has an account" });
    const row = { id: newId("usr"), email: e, name: (name ?? "").trim(), kind: "platform" as const, platformRole, status: "invited" as const };
    await db.insert(users).values(row);
    const [user] = await db.select().from(users).where(eq(users.id, row.id));
    await audit(db, { ...actorOf(p), action: "create", entity: "platform_admin", entityId: row.id, after: publicUser(user!) });
    await sendInvite(db, deps, user!, p.user.name || "The super admin");
    return c.json(publicUser(user!), 201);
  });

  /** Removing an admin disables the account (it stays in the audit trail). */
  app.delete("/platform/admins/:userId", async (c) => {
    const p = platform(c, true);
    const [user] = await db.select().from(users).where(and(eq(users.id, c.req.param("userId")), eq(users.kind, "platform")));
    if (!user) throw new HTTPException(404, { message: "Admin not found" });
    if (user.platformRole === "super_admin") await assertAnotherSuperAdmin(user.id);
    await db.update(users).set({ status: "disabled", updatedAt: new Date() }).where(eq(users.id, user.id));
    await revokeAllSessions(db, user.id);
    await audit(db, { ...actorOf(p), action: "remove", entity: "platform_admin", entityId: user.id });
    return c.json({ ok: true });
  });
}
