import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { schema } from "@menu/db";
import { demand, type Principal } from "../auth/access";
import { normalizeEmail } from "../accounts";
import { audit } from "../audit";
import { actorOf, merchant, platform, type ApiDeps, type AppEnv } from "../env";
import { newId } from "../ids";
import { notifySupportAccessOpened } from "../notify";
import { SUPPORT_DEFAULT_DAYS, SUPPORT_MAX_DAYS } from "../support";

const { supportGrants, users, organizations, brands, branches } = schema;

const DAY = 24 * 60 * 60 * 1000;
/** Slack for clocks and form round trips, so "14 days from now" picked in the browser is accepted. */
const GRACE = 5 * 60 * 1000;

/**
 * Temporary support access (permissions plan, section 7; PRD 11 and 18). Only Owners, meaning people
 * who manage roles for the whole organization, open or revoke it from the Team screen. The platform
 * admin it names can then read (never change) that organization's data until it expires or is revoked.
 */
export function registerSupportRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  const owner = (p: Principal) => {
    const orgId = p.user.organizationId!;
    demand(p, "roles.manage", { orgId });
    return orgId;
  };

  const status = (g: { revokedAt: Date | null; expiresAt: Date }) => (g.revokedAt ? "revoked" : g.expiresAt <= new Date() ? "expired" : "active");

  /** Readable names for the scopes of a list of grants. */
  const scopeNames = async (orgId: string) => {
    const brandRows = await db.select({ id: brands.id, nameEn: brands.nameEn }).from(brands).where(eq(brands.organizationId, orgId));
    const branchRows = brandRows.length
      ? await db.select({ id: branches.id, brandId: branches.brandId, nameEn: branches.nameEn }).from(branches).where(inArray(branches.brandId, brandRows.map((b) => b.id)))
      : [];
    const brandName = new Map(brandRows.map((b) => [b.id, b.nameEn]));
    const branchName = new Map(branchRows.map((b) => [b.id, `${brandName.get(b.brandId)} · ${b.nameEn}`]));
    return (g: { scopeType: string; scopeId: string }) => (g.scopeType === "organization" ? "All brands" : g.scopeType === "brand" ? brandName.get(g.scopeId) : branchName.get(g.scopeId)) ?? "";
  };

  /** Brand and branch scopes must belong to the organization; ids from elsewhere answer "not found". */
  const checkScope = async (orgId: string, scopeType: string, scopeId: string) => {
    if (scopeType === "organization") {
      if (scopeId !== orgId) throw new HTTPException(404, { message: "Organization not found" });
    } else if (scopeType === "brand") {
      const [b] = await db.select({ orgId: brands.organizationId }).from(brands).where(eq(brands.id, scopeId));
      if (!b || b.orgId !== orgId) throw new HTTPException(404, { message: "Brand not found" });
    } else if (scopeType === "branch") {
      const [b] = await db.select({ orgId: brands.organizationId }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(eq(branches.id, scopeId));
      if (!b || b.orgId !== orgId) throw new HTTPException(404, { message: "Branch not found" });
    } else {
      throw new HTTPException(400, { message: "scopeType must be organization, brand or branch" });
    }
  };

  /** Every support grant of the organization, newest first, active and past. */
  app.get("/team/support", async (c) => {
    const p = merchant(c);
    const orgId = owner(p);
    const creator = alias(users, "creator");
    const rows = await db
      .select({ grant: supportGrants, adminEmail: users.email, adminName: users.name, createdByName: creator.name })
      .from(supportGrants)
      .innerJoin(users, eq(users.id, supportGrants.userId))
      .leftJoin(creator, eq(creator.id, supportGrants.createdBy))
      .where(eq(supportGrants.organizationId, orgId))
      .orderBy(desc(supportGrants.createdAt));
    const scopeName = await scopeNames(orgId);
    return c.json(rows.map((r) => ({ ...r.grant, adminEmail: r.adminEmail, adminName: r.adminName, createdByName: r.createdByName, scopeName: scopeName(r.grant), status: status(r.grant) })));
  });

  /**
   * Open support for a platform admin, found by email among active platform accounts. Expiry is
   * required: `days` (default 3) or an exact `expiresAt`, never more than 14 days away.
   */
  app.post("/team/support", async (c) => {
    const p = merchant(c);
    const orgId = owner(p);
    const body = await c.req.json<{ email?: string; days?: number; expiresAt?: string; scopeType?: string; scopeId?: string; note?: string }>();
    const email = normalizeEmail(body.email);
    const [admin] = await db.select().from(users).where(eq(users.email, email));
    if (!admin || admin.kind !== "platform" || admin.status !== "active") throw new HTTPException(404, { message: "No active platform admin has this email" });

    let expiresAt: Date;
    if (body.expiresAt !== undefined) {
      expiresAt = new Date(body.expiresAt);
      if (Number.isNaN(expiresAt.getTime())) throw new HTTPException(400, { message: "expiresAt must be a date and time" });
    } else {
      const days = body.days ?? SUPPORT_DEFAULT_DAYS;
      if (typeof days !== "number" || !(days > 0)) throw new HTTPException(400, { message: "days must be a number above zero" });
      expiresAt = new Date(Date.now() + days * DAY);
    }
    if (expiresAt.getTime() <= Date.now()) throw new HTTPException(400, { message: "Support access must end in the future" });
    if (expiresAt.getTime() > Date.now() + SUPPORT_MAX_DAYS * DAY + GRACE) throw new HTTPException(400, { message: `Support access can last at most ${SUPPORT_MAX_DAYS} days` });

    const scopeType = (body.scopeType ?? "organization") as "organization" | "brand" | "branch";
    const scopeId = body.scopeId ?? (scopeType === "organization" ? orgId : "");
    await checkScope(orgId, scopeType, scopeId);

    const row = { id: newId("sup"), organizationId: orgId, userId: admin.id, scopeType, scopeId, expiresAt, note: String(body.note ?? "").trim().slice(0, 500), createdBy: p.user.id };
    await db.insert(supportGrants).values(row);
    await audit(db, { ...actorOf(p), action: "support.open", entity: "support_grant", entityId: row.id, after: { ...row, adminEmail: admin.email } });
    // The other Owners covering it see it in their inbox (the one who opened it is never told about their own action).
    await notifySupportAccessOpened(db, deps, { orgId, openedBy: p.user.id, scopeType, scopeId, expiresAt, entityId: row.id });
    return c.json({ ...row, revokedAt: null, adminEmail: admin.email, adminName: admin.name, status: "active" }, 201);
  });

  /** Ends support at once; the admin's next request is refused. */
  app.post("/team/support/:id/revoke", async (c) => {
    const p = merchant(c);
    const orgId = owner(p);
    const [row] = await db.select().from(supportGrants).where(and(eq(supportGrants.id, c.req.param("id")), eq(supportGrants.organizationId, orgId)));
    if (!row) throw new HTTPException(404, { message: "Support access not found" });
    if (row.revokedAt) return c.json({ ...row, status: "revoked" });
    const set = { revokedAt: new Date(), revokedBy: p.user.id };
    // Conditional, so when two revokes race only the one that actually changed the row records it.
    const [updated] = await db.update(supportGrants).set(set).where(and(eq(supportGrants.id, row.id), isNull(supportGrants.revokedAt))).returning();
    if (!updated) {
      // Someone else revoked it in between: answer as for an already-revoked grant.
      const [now] = await db.select().from(supportGrants).where(eq(supportGrants.id, row.id));
      return c.json({ ...(now ?? row), status: "revoked" });
    }
    await audit(db, { ...actorOf(p), action: "support.revoke", entity: "support_grant", entityId: row.id, before: row, after: updated });
    return c.json({ ...updated, status: "revoked" });
  });

  /** For the platform console: organizations where the signed-in admin has support access right now. */
  app.get("/platform/support", async (c) => {
    const p = platform(c);
    const rows = await db
      .select({ grant: supportGrants, organizationName: organizations.name })
      .from(supportGrants)
      .innerJoin(organizations, eq(organizations.id, supportGrants.organizationId))
      .where(and(eq(supportGrants.userId, p.user.id), isNull(supportGrants.revokedAt), gt(supportGrants.expiresAt, new Date())))
      .orderBy(desc(supportGrants.createdAt));
    const names = new Map<string, Awaited<ReturnType<typeof scopeNames>>>();
    const out = [];
    for (const r of rows) {
      if (!names.has(r.grant.organizationId)) names.set(r.grant.organizationId, await scopeNames(r.grant.organizationId));
      out.push({ id: r.grant.id, organizationId: r.grant.organizationId, organizationName: r.organizationName, scopeType: r.grant.scopeType, scopeId: r.grant.scopeId, scopeName: names.get(r.grant.organizationId)!(r.grant), expiresAt: r.grant.expiresAt, note: r.grant.note, createdAt: r.grant.createdAt });
    }
    return c.json(out);
  });
}
