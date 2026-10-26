import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { can, canAnywhere, demand, type Principal, type Target } from "../auth/access";
import { CAPABILITIES, isCapability } from "../auth/capabilities";
import { capabilitiesForModules } from "@crumb/core";
import { activeModules, ensureStarterRoles, findOrCreateMember, insertGrants, normalizeEmail, publicUser, resolveGrantInput, sendInvite, turnOffTwoStep, type GrantInput } from "../accounts";
import { revokeAllSessions } from "../auth/sessions";
import { audit } from "../audit";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";
import { newId } from "../ids";
import { notifyAccessChange } from "../notify";

const { roles, grants, users, brands, branches } = schema;

type ResolvedGrant = Awaited<ReturnType<typeof resolveGrantInput>>;

/**
 * Team screen: Owners (and anyone they allow with access.grant) add people, give and remove access,
 * and define roles. Nobody can hand out a capability they don't hold on that scope, and the Owner
 * role is only granted from the platform console.
 */
export function registerTeamRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  const assertMayGrant = (p: Principal, g: ResolvedGrant) => {
    if (g.role.locked) throw new HTTPException(403, { message: `The ${g.role.name} role is given by the platform super admin` });
    demand(p, "access.grant", g.target);
    const missing = g.role.capabilities.filter((cap) => !isCapability(cap) || !can(p, cap, g.target));
    if (missing.length) throw new HTTPException(403, { message: `You can't give access you don't have yourself (${missing.join(", ")})` });
  };

  const grantTarget = async (orgId: string, scopeType: string, scopeId: string): Promise<Target> => {
    if (scopeType === "brand") return { orgId, brandId: scopeId };
    if (scopeType === "branch") {
      const [b] = await db.select({ brandId: branches.brandId }).from(branches).where(eq(branches.id, scopeId));
      return { orgId, brandId: b?.brandId, branchId: scopeId };
    }
    return { orgId };
  };

  /** Access given: the Owners covering each scope and the person (plan section 8). */
  const announceGrants = async (p: Principal, rows: Awaited<ReturnType<typeof insertGrants>>, resolved: ResolvedGrant[]) => {
    for (const [i, row] of rows.entries()) {
      await notifyAccessChange(db, deps, { grant: row, roleName: resolved[i]!.role.name, added: true, actor: p.user.id, actorName: p.user.name || p.user.email });
    }
  };

  const parseGrants = (list: unknown): GrantInput[] => {
    if (!Array.isArray(list) || !list.length) throw new HTTPException(400, { message: "Choose at least one role and scope" });
    return list as GrantInput[];
  };

  /* ----- capabilities and roles ----- */

  /** The capabilities of the Crumb modules this organization has. */
  const offered = async (orgId: string) => new Set(capabilitiesForModules(Object.keys(CAPABILITIES), await activeModules(db, orgId)));

  app.get("/team/capabilities", async (c) => {
    const p = merchant(c);
    const on = await offered(p.user.organizationId!);
    return c.json(Object.entries(CAPABILITIES).filter(([key]) => on.has(key)).map(([key, label]) => ({ key, label })));
  });

  app.get("/team/roles", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "access.grant") && !canAnywhere(p, "roles.manage")) throw new HTTPException(403, { message: "You don't have permission for this (access.grant)" });
    // Brings organizations made before a module's starter roles (or before a new capability) up to date.
    await ensureStarterRoles(db, p.user.organizationId!);
    const rows = await db.select().from(roles).where(eq(roles.organizationId, p.user.organizationId!)).orderBy(asc(roles.createdAt));
    const counts = await db.select({ roleId: grants.roleId }).from(grants).where(eq(grants.organizationId, p.user.organizationId!));
    return c.json(rows.map((r) => ({ ...r, assigned: counts.filter((g) => g.roleId === r.id).length })));
  });

  const roleBody = (body: { name?: string; description?: string; capabilities?: unknown }, partial: boolean, on: Set<string>) => {
    const out: { name?: string; description?: string; capabilities?: string[] } = {};
    if (body.name !== undefined || !partial) {
      if (!body.name?.trim()) throw new HTTPException(400, { message: "Give the role a name" });
      out.name = body.name.trim();
    }
    if (body.description !== undefined) out.description = String(body.description);
    if (body.capabilities !== undefined || !partial) {
      if (!Array.isArray(body.capabilities)) throw new HTTPException(400, { message: "capabilities must be a list" });
      const unknown = body.capabilities.filter((x) => !isCapability(x));
      if (unknown.length) throw new HTTPException(400, { message: `Unknown capabilities: ${unknown.join(", ")}` });
      const off = (body.capabilities as string[]).filter((x) => !on.has(x));
      if (off.length) throw new HTTPException(400, { message: `Not part of this organization's modules: ${off.join(", ")}` });
      out.capabilities = [...new Set(body.capabilities as string[])];
    }
    return out;
  };

  app.post("/team/roles", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    demand(p, "roles.manage", { orgId });
    const body = roleBody(await c.req.json(), false, await offered(orgId));
    const [clash] = await db.select().from(roles).where(and(eq(roles.organizationId, orgId), eq(roles.name, body.name!)));
    if (clash) throw new HTTPException(409, { message: "A role with this name already exists" });
    const row = { id: newId("rol"), organizationId: orgId, name: body.name!, description: body.description ?? "", capabilities: body.capabilities! };
    await db.insert(roles).values(row);
    await audit(db, { ...actorOf(p), action: "create", entity: "role", entityId: row.id, after: row });
    return c.json(row, 201);
  });

  /** Changing a role changes what everyone holding it can do, from their next request. */
  app.patch("/team/roles/:roleId", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    demand(p, "roles.manage", { orgId });
    const [role] = await db.select().from(roles).where(and(eq(roles.id, c.req.param("roleId")), eq(roles.organizationId, orgId)));
    if (!role) throw new HTTPException(404, { message: "Role not found" });
    if (role.locked) throw new HTTPException(403, { message: `The ${role.name} role can't be changed` });
    const set = roleBody(await c.req.json(), true, await offered(orgId));
    if (set.name && set.name !== role.name) {
      const [clash] = await db.select().from(roles).where(and(eq(roles.organizationId, orgId), eq(roles.name, set.name)));
      if (clash) throw new HTTPException(409, { message: "A role with this name already exists" });
    }
    await db.update(roles).set({ ...set, updatedAt: new Date() }).where(eq(roles.id, role.id));
    await audit(db, { ...actorOf(p), action: "update", entity: "role", entityId: role.id, before: role, after: set });
    return c.json({ ...role, ...set });
  });

  /** Roles still given to someone can't be archived; remove those grants first. */
  app.post("/team/roles/:roleId/archive", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    demand(p, "roles.manage", { orgId });
    const [role] = await db.select().from(roles).where(and(eq(roles.id, c.req.param("roleId")), eq(roles.organizationId, orgId)));
    if (!role) throw new HTTPException(404, { message: "Role not found" });
    if (role.locked) throw new HTTPException(403, { message: `The ${role.name} role can't be archived` });
    const [held] = await db.select({ id: grants.id }).from(grants).where(eq(grants.roleId, role.id)).limit(1);
    if (held) throw new HTTPException(409, { message: "Someone still has this role. Remove it from them first." });
    await db.update(roles).set({ archivedAt: new Date(), updatedAt: new Date() }).where(eq(roles.id, role.id));
    await audit(db, { ...actorOf(p), action: "archive", entity: "role", entityId: role.id });
    return c.json({ ok: true });
  });

  /* ----- people ----- */

  /** Everyone whose access you could manage, with only the grants inside your reach. */
  app.get("/team/members", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    if (!canAnywhere(p, "access.grant")) throw new HTTPException(403, { message: "You don't have permission for this (access.grant)" });
    const rows = await db
      .select({ user: users, grant: grants, role: roles })
      .from(grants)
      .innerJoin(users, eq(users.id, grants.userId))
      .innerJoin(roles, eq(roles.id, grants.roleId))
      .where(eq(grants.organizationId, orgId))
      .orderBy(asc(users.createdAt), asc(grants.createdAt));
    const brandNames = new Map((await db.select().from(brands).where(eq(brands.organizationId, orgId))).map((b) => [b.id, b.nameEn]));
    const branchRows = await db.select({ id: branches.id, brandId: branches.brandId, nameEn: branches.nameEn }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(eq(brands.organizationId, orgId));
    const branchInfo = new Map(branchRows.map((b) => [b.id, b]));
    const people = new Map<string, { user: ReturnType<typeof publicUser>; grants: unknown[] }>();
    for (const { user, grant, role } of rows) {
      const branch = grant.scopeType === "branch" ? branchInfo.get(grant.scopeId) : undefined;
      const target: Target = grant.scopeType === "organization" ? { orgId } : grant.scopeType === "brand" ? { orgId, brandId: grant.scopeId } : { orgId, brandId: branch?.brandId, branchId: grant.scopeId };
      if (!can(p, "access.grant", target)) continue;
      const scopeName = grant.scopeType === "organization" ? "All brands" : grant.scopeType === "brand" ? brandNames.get(grant.scopeId) : branch ? `${brandNames.get(branch.brandId)} · ${branch.nameEn}` : undefined;
      const entry = people.get(user.id) ?? { user: publicUser(user), grants: [] };
      entry.grants.push({ id: grant.id, roleId: role.id, roleName: role.name, scopeType: grant.scopeType, scopeId: grant.scopeId, scopeName, expiresAt: grant.expiresAt, expired: !!grant.expiresAt && grant.expiresAt <= new Date() });
      people.set(user.id, entry);
    }
    return c.json([...people.values()]);
  });

  /** Add a person: creates their account if needed, gives the access, and emails an invitation. */
  app.post("/team/members", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    const body = await c.req.json<{ email?: string; name?: string; grants?: GrantInput[] }>();
    const email = normalizeEmail(body.email);
    const resolved = await Promise.all(parseGrants(body.grants).map((g) => resolveGrantInput(db, orgId, g)));
    resolved.forEach((g) => assertMayGrant(p, g));
    const { user, created } = await findOrCreateMember(db, orgId, email, body.name ?? "");
    if (created) await audit(db, { ...actorOf(p), action: "create", entity: "user", entityId: user.id, after: publicUser(user) });
    const rows = await insertGrants(db, user.id, orgId, resolved, actorOf(p));
    const invite = await sendInvite(db, deps, user, p.user.name || p.user.email);
    await announceGrants(p, rows, resolved);
    return c.json({ user: publicUser(user), invited: !!invite, ...invite }, created ? 201 : 200);
  });

  app.post("/team/members/:userId/grants", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    const [user] = await db.select().from(users).where(and(eq(users.id, c.req.param("userId")), eq(users.organizationId, orgId)));
    if (!user) throw new HTTPException(404, { message: "Person not found" });
    const { grants: list } = await c.req.json<{ grants?: GrantInput[] }>();
    const resolved = await Promise.all(parseGrants(list).map((g) => resolveGrantInput(db, orgId, g)));
    resolved.forEach((g) => assertMayGrant(p, g));
    const rows = await insertGrants(db, user.id, orgId, resolved, actorOf(p));
    await announceGrants(p, rows, resolved);
    return c.json(rows, 201);
  });

  /** Takes effect on the person's next request. */
  app.delete("/team/grants/:grantId", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    const [row] = await db.select({ grant: grants, role: roles }).from(grants).innerJoin(roles, eq(roles.id, grants.roleId)).where(and(eq(grants.id, c.req.param("grantId")), eq(grants.organizationId, orgId)));
    if (!row) throw new HTTPException(404, { message: "Access not found" });
    if (row.grant.userId === p.user.id) throw new HTTPException(400, { message: "You can't remove your own access" });
    const target = await grantTarget(orgId, row.grant.scopeType, row.grant.scopeId);
    assertMayGrant(p, { role: row.role, scopeType: row.grant.scopeType, scopeId: row.grant.scopeId, expiresAt: row.grant.expiresAt, target });
    await db.delete(grants).where(eq(grants.id, row.grant.id));
    await audit(db, { ...actorOf(p), action: "grant.remove", entity: "user", entityId: row.grant.userId, before: row.grant });
    await notifyAccessChange(db, deps, { grant: row.grant, roleName: row.role.name, added: false, actor: p.user.id, actorName: p.user.name || p.user.email });
    return c.json({ ok: true });
  });

  /**
   * Lost phone: an Owner (access to the whole organization) turns a person's two-step sign-in off and
   * signs them out everywhere, so they can sign in with their password and set it up again.
   */
  app.post("/team/members/:userId/two-step/reset", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    demand(p, "access.grant", { orgId });
    const [user] = await db.select().from(users).where(and(eq(users.id, c.req.param("userId")), eq(users.organizationId, orgId)));
    if (!user) throw new HTTPException(404, { message: "Person not found" });
    if (user.id === p.user.id) throw new HTTPException(400, { message: "Turn your own off from Your account" });
    await turnOffTwoStep(db, user.id);
    await revokeAllSessions(db, user.id);
    await audit(db, { ...actorOf(p), action: "auth.two_step_reset", entity: "user", entityId: user.id });
    return c.json({ ok: true });
  });

  app.post("/team/members/:userId/resend-invite", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    if (!canAnywhere(p, "access.grant")) throw new HTTPException(403, { message: "You don't have permission for this (access.grant)" });
    const [user] = await db.select().from(users).where(and(eq(users.id, c.req.param("userId")), eq(users.organizationId, orgId)));
    if (!user) throw new HTTPException(404, { message: "Person not found" });
    const invite = await sendInvite(db, deps, user, p.user.name || p.user.email);
    if (!invite) throw new HTTPException(400, { message: "This person has already set a password" });
    return c.json({ ok: true, ...invite });
  });
}
