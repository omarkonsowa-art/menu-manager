import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, eq, gt, inArray, isNull, ne, or } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { keys } from "@menu/core";
import { issueEmailToken, RESET_MINUTES, revokeAllSessions } from "../auth/sessions";
import { MODULES, type CrumbModule } from "@crumb/core";
import { ensureStarterRoles, setModuleActive, activeModules, findOrCreateMember, insertGrants, linkUnlessEmailed, normalizeEmail, publicUser, resolveGrantInput, sendInvite, turnOffTwoStep } from "../accounts";
import { resetEmail } from "../email/templates";
import { createBrand, type BrandInput } from "../brands";
import { audit } from "../audit";
import { actorOf, platform, type ApiDeps, type AppEnv, type Ctx } from "../env";
import { newId } from "../ids";
import { notifyDeletionScheduled, notifyOwnerChange } from "../notify";
import { DELETION_DELAY_MS, runDueDeletions } from "../org-deletion";
import { buildOrganizationExport, exportDownload } from "./export";

const { organizations, brands, branches, users, grants, coreModuleActivations } = schema;

/**
 * Platform console (super admin and platform admins). It sets up organizations and Owner accounts and
 * manages admins. It never edits menus, prices, branding or releases, and it does not manage restaurant
 * staff: Owners add everyone else from the Team screen.
 */
export function registerPlatformRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db, store } = deps;

  /** Takes every branch menu of an organization offline (or back online) for guests. */
  const setMenusHidden = async (orgId: string, hidden: boolean) => {
    const rows = await db.select({ id: branches.id }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(eq(brands.organizationId, orgId));
    for (const b of rows) await (hidden ? store.kv.put(keys.hidden(b.id), "1") : store.kv.delete(keys.hidden(b.id)));
  };

  const orgOr404 = async (orgId: string) => {
    const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId));
    if (!org) throw new HTTPException(404, { message: "Organization not found" });
    return org;
  };

  /** An organization that still exists: a deleted one is only a tombstone and can't be changed. */
  const liveOrg = async (orgId: string) => {
    const org = await orgOr404(orgId);
    if (org.status === "deleted") throw new HTTPException(409, { message: "This organization has been deleted" });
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

  /**
   * Runs an Owner change in one transaction that first locks the organization row, so the last-Owner
   * check and the change it allows are atomic per organization: concurrent Owner changes in the same
   * organization run one after another, and each sees what the one before it committed.
   */
  const withOrgLock = <T>(orgId: string, fn: (tx: Db) => Promise<T>) =>
    db.transaction(async (tx) => {
      await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, orgId)).for("update");
      return fn(tx);
    });

  /** People who are active and hold a live Owner grant on the whole organization. */
  const activeFullOwners = async (tx: Db, orgId: string) => {
    const ownerRoleId = (await ensureStarterRoles(tx, orgId)).get("owner")!.id;
    const rows = await tx
      .selectDistinct({ id: users.id })
      .from(grants)
      .innerJoin(users, eq(users.id, grants.userId))
      .where(
        and(
          eq(grants.organizationId, orgId),
          eq(grants.roleId, ownerRoleId),
          eq(grants.scopeType, "organization"),
          or(isNull(grants.expiresAt), gt(grants.expiresAt, new Date())),
          eq(users.status, "active"),
        ),
      );
    return rows.map((r) => r.id);
  };

  type OwnerChange = "remove" | "disable" | "narrow";
  const CHANGE_TEXT: Record<OwnerChange, string> = { remove: "remove their Owner access", disable: "disable their account", narrow: "limit them to some brands" };

  /**
   * Plan section 2 rule 7: an organization always keeps at least one active Owner of the whole
   * organization. A change that would take away the last one is refused, except by a super admin who
   * confirms it with `force: true`. Returns whether this is such an override, so the caller can audit
   * it once the change has gone through. Call it inside withOrgLock, with that transaction, and make the
   * change in the same transaction.
   */
  const guardLastOwner = async (tx: Db, p: ReturnType<typeof platform>, orgId: string, userId: string, change: OwnerChange, force: unknown): Promise<boolean> => {
    const full = await activeFullOwners(tx, orgId);
    if (!full.includes(userId) || full.length > 1) return false;
    const base = `This is the organization's last active Owner of all brands, so you can't ${CHANGE_TEXT[change]}. Add another Owner first.`;
    if (p.user.platformRole !== "super_admin") throw new HTTPException(409, { message: `${base} Only a super admin can override this.` });
    if (force !== true) throw new HTTPException(409, { message: `${base} As a super admin you can override this by confirming (force).` });
    return true;
  };

  const auditOwnerOverride = (tx: Db, p: ReturnType<typeof platform>, orgId: string, userId: string, change: OwnerChange) =>
    audit(tx, { ...actorOf(p), organizationId: orgId, action: "owner.last_owner_override", entity: "organization", entityId: orgId, after: { userId, change } });

  /** Optional JSON body: these routes also accept a bare POST or DELETE. */
  const optionalBody = async <T>(c: Ctx): Promise<Partial<T>> => {
    try {
      return ((await c.req.json<T>()) ?? {}) as Partial<T>;
    } catch {
      return {};
    }
  };

  /** Replaces a person's Owner grants: whole organization when brandIds is empty or missing, otherwise those brands. */
  const setOwnerScope = async (tx: Db, orgId: string, userId: string, brandIds: string[] | undefined | null, by: ReturnType<typeof actorOf>) => {
    const ownerRoleId = (await ensureStarterRoles(tx, orgId)).get("owner")!.id;
    const wanted = brandIds?.length
      ? await Promise.all([...new Set(brandIds)].map((id) => resolveGrantInput(tx, orgId, { roleId: ownerRoleId, scopeType: "brand", scopeId: id })))
      : [await resolveGrantInput(tx, orgId, { roleId: ownerRoleId, scopeType: "organization", scopeId: orgId })];
    const removed = await tx.delete(grants).where(and(eq(grants.userId, userId), eq(grants.roleId, ownerRoleId))).returning();
    for (const r of removed) await audit(tx, { ...by, organizationId: orgId, action: "grant.remove", entity: "user", entityId: userId, before: r });
    await insertGrants(tx, userId, orgId, wanted, { ...by, organizationId: orgId });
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
    // Every organization has Crumb Menu for now; other Crumb modules are switched on per organization.
    await db.insert(coreModuleActivations).values({ organizationId: org.id, module: "menu" });
    await ensureStarterRoles(db, org.id);
    await audit(db, { ...actorOf(p), organizationId: org.id, action: "create", entity: "organization", entityId: org.id, after: org });
    return c.json(org, 201);
  });

  /** Crumb modules an organization has. Core is always on and isn't listed. */
  app.get("/platform/organizations/:orgId/modules", async (c) => {
    platform(c);
    const org = await orgOr404(c.req.param("orgId"));
    return c.json({ modules: await activeModules(db, org.id) });
  });

  app.put("/platform/organizations/:orgId/modules/:module", async (c) => {
    const p = platform(c);
    const org = await liveOrg(c.req.param("orgId"));
    const module = c.req.param("module") as CrumbModule;
    if (!MODULES.includes(module) || module === "core") throw new HTTPException(400, { message: "Unknown module" });
    const { active } = await c.req.json<{ active?: unknown }>();
    if (typeof active !== "boolean") throw new HTTPException(400, { message: "active must be true or false" });
    const modules = await setModuleActive(db, org.id, module, active);
    await audit(db, { ...actorOf(p), organizationId: org.id, action: active ? "module.on" : "module.off", entity: "organization", entityId: org.id, after: { module, modules } });
    return c.json({ modules });
  });

  app.get("/platform/organizations/:orgId", async (c) => {
    platform(c);
    const org = await orgOr404(c.req.param("orgId"));
    const brandRows = await db.select().from(brands).where(eq(brands.organizationId, org.id)).orderBy(asc(brands.createdAt));
    const branchRows = brandRows.length ? await db.select().from(branches).where(inArray(branches.brandId, brandRows.map((b) => b.id))) : [];
    const { owners } = org.status === "deleted" ? { owners: [] } : await ownersOf(org.id);
    const nameOf = async (id: string | null) => {
      const [u] = id ? await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, id)) : [];
      return u ? u.name || u.email : null;
    };
    return c.json({
      ...org,
      suspendedByName: await nameOf(org.suspendedBy),
      deletionRequestedByName: await nameOf(org.deletionRequestedBy),
      brands: brandRows.map((b) => ({ id: b.id, slug: b.slug, nameEn: b.nameEn, nameAr: b.nameAr, branches: branchRows.filter((x) => x.brandId === b.id).map((x) => ({ id: x.id, slug: x.slug, nameEn: x.nameEn, nameAr: x.nameAr })) })),
      owners,
    });
  });

  /**
   * Suspends an organization (PRD 18): every one of its people is refused on their next request until
   * it is reactivated. Sessions are kept, so reactivating restores access without signing everyone in
   * again. `hideMenu` also takes the public menus offline: guests see a branded "unavailable" page until it is
   * reactivated.
   */
  app.post("/platform/organizations/:orgId/suspend", async (c) => {
    const p = platform(c);
    const org = await liveOrg(c.req.param("orgId"));
    const { reason, hideMenu } = await optionalBody<{ reason: string; hideMenu: boolean }>(c);
    if (typeof reason !== "string" || !reason.trim()) throw new HTTPException(400, { message: "Give a reason for the suspension" });
    if (org.status === "suspended") throw new HTTPException(409, { message: "This organization is already suspended" });
    const set = { status: "suspended" as const, suspendedAt: new Date(), suspendedBy: p.user.id, suspensionReason: reason.trim(), suspensionHidesMenu: hideMenu === true };
    await db.update(organizations).set(set).where(eq(organizations.id, org.id));
    if (set.suspensionHidesMenu) await setMenusHidden(org.id, true);
    await audit(db, {
      ...actorOf(p),
      organizationId: org.id,
      action: "organization.suspend",
      entity: "organization",
      entityId: org.id,
      before: { status: org.status },
      after: { status: set.status, reason: set.suspensionReason, hideMenu: set.suspensionHidesMenu },
    });
    return c.json({ ...org, ...set });
  });

  app.post("/platform/organizations/:orgId/reactivate", async (c) => {
    const p = platform(c);
    const org = await orgOr404(c.req.param("orgId"));
    const { reason } = await optionalBody<{ reason: string }>(c);
    if (typeof reason !== "string" || !reason.trim()) throw new HTTPException(400, { message: "Give a reason for reactivating" });
    if (org.status !== "suspended") throw new HTTPException(409, { message: "This organization isn't suspended" });
    if (org.deletionScheduledFor) throw new HTTPException(409, { message: "This organization is scheduled for deletion. Cancel the deletion before reactivating it." });
    const set = { status: "active" as const, suspendedAt: null, suspendedBy: null, suspensionReason: null, suspensionHidesMenu: false };
    await db.update(organizations).set(set).where(eq(organizations.id, org.id));
    await setMenusHidden(org.id, false);
    await audit(db, {
      ...actorOf(p),
      organizationId: org.id,
      action: "organization.reactivate",
      entity: "organization",
      entityId: org.id,
      before: { status: org.status, reason: org.suspensionReason, hideMenu: org.suspensionHidesMenu, suspendedAt: org.suspendedAt, suspendedBy: org.suspendedBy },
      after: { status: set.status, reason: reason.trim() },
    });
    return c.json({ ...org, ...set });
  });

  /* ----- organization deletion (super admin only) ----- */

  /**
   * The organization's full data export, for a super admin to keep before deleting it: the same file
   * an Owner downloads from Settings. Audited in the organization's log with the platform actor.
   */
  app.get("/platform/organizations/:orgId/export", async (c) => {
    const p = platform(c, true);
    const org = await liveOrg(c.req.param("orgId"));
    const x = await buildOrganizationExport(db, org.id, p.user);
    await audit(db, { ...actorOf(p), organizationId: org.id, action: "data.export", entity: "organization", entityId: org.id, brandId: null, branchId: null, after: { counts: x.counts } });
    return exportDownload(c, x);
  });

  /**
   * Schedules the organization's deletion: { confirmName, reason }. Only a super admin, only once it
   * is suspended, and only with its exact name typed. Nothing is removed now: the purge runs 7 days
   * later (runDueDeletions) unless it is cancelled first, and the Owners are told.
   */
  app.post("/platform/organizations/:orgId/deletion", async (c) => {
    const p = platform(c, true);
    const org = await liveOrg(c.req.param("orgId"));
    const { confirmName, reason } = await optionalBody<{ confirmName: string; reason: string }>(c);
    if (org.status !== "suspended") throw new HTTPException(409, { message: "Suspend the organization before scheduling its deletion" });
    if (org.deletionScheduledFor) throw new HTTPException(409, { message: "This organization's deletion is already scheduled" });
    if (typeof confirmName !== "string" || confirmName !== org.name) throw new HTTPException(400, { message: "Type the organization's exact name to confirm" });
    if (typeof reason !== "string" || !reason.trim()) throw new HTTPException(400, { message: "Give a reason for deleting the organization" });
    const now = new Date();
    const set = { deletionScheduledFor: new Date(now.getTime() + DELETION_DELAY_MS), deletionRequestedAt: now, deletionRequestedBy: p.user.id, deletionReason: reason.trim() };
    const [updated] = await db
      .update(organizations)
      .set(set)
      .where(and(eq(organizations.id, org.id), eq(organizations.status, "suspended"), isNull(organizations.deletionScheduledFor)))
      .returning();
    if (!updated) throw new HTTPException(409, { message: "The organization changed meanwhile. Reload and try again." });
    await audit(db, {
      ...actorOf(p),
      organizationId: org.id,
      action: "org.delete_scheduled",
      entity: "organization",
      entityId: org.id,
      brandId: null,
      branchId: null,
      after: { scheduledFor: set.deletionScheduledFor, reason: set.deletionReason },
    });
    await notifyDeletionScheduled(db, deps, { orgId: org.id, orgName: org.name, scheduledFor: set.deletionScheduledFor, actor: p.user.id });
    return c.json(updated);
  });

  /** Cancels a pending deletion (super admin only). The organization stays suspended. */
  app.delete("/platform/organizations/:orgId/deletion", async (c) => {
    const p = platform(c, true);
    const org = await liveOrg(c.req.param("orgId"));
    if (!org.deletionScheduledFor) throw new HTTPException(409, { message: "No deletion is scheduled for this organization" });
    const [updated] = await db
      .update(organizations)
      .set({ deletionScheduledFor: null, deletionRequestedAt: null, deletionRequestedBy: null, deletionReason: null })
      .where(and(eq(organizations.id, org.id), eq(organizations.status, "suspended")))
      .returning();
    if (!updated) throw new HTTPException(409, { message: "This organization's deletion has already run" });
    await audit(db, {
      ...actorOf(p),
      organizationId: org.id,
      action: "org.delete_cancelled",
      entity: "organization",
      entityId: org.id,
      brandId: null,
      branchId: null,
      before: { scheduledFor: org.deletionScheduledFor, requestedBy: org.deletionRequestedBy, reason: org.deletionReason },
    });
    return c.json(updated);
  });

  /**
   * The scheduler's entry point: purges every organization whose deletion is due, each once.
   * Protected by the same bearer token as /internal/scheduled-releases/run; call it hourly or so.
   */
  app.post("/internal/organization-deletions/run", async (c) => {
    if (!deps.internalToken || c.req.header("authorization") !== `Bearer ${deps.internalToken}`) return c.json({ error: "unauthorized" }, 401);
    const results = await runDueDeletions(db, store, new Date());
    return c.json({ ran: results.length, results });
  });

  /** Brand shells for onboarding. Content (catalog, prices, branding) is then the Owners' job. */
  app.post("/platform/organizations/:orgId/brands", async (c) => {
    const p = platform(c);
    const org = await liveOrg(c.req.param("orgId"));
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
    const org = await liveOrg(c.req.param("orgId"));
    const { email, name, brandIds, force } = await c.req.json<{ email?: string; name?: string; brandIds?: string[]; force?: boolean }>();
    const { user, created } = await findOrCreateMember(db, org.id, normalizeEmail(email), name ?? "");
    const by = { ...actorOf(p), organizationId: org.id };
    if (created) await audit(db, { ...by, action: "create", entity: "user", entityId: user.id, after: publicUser(user) });
    const wasOwner = (await ownersOf(org.id)).owners.some((o) => o.user.id === user.id);
    await withOrgLock(org.id, async (tx) => {
      const override = brandIds?.length ? await guardLastOwner(tx, p, org.id, user.id, "narrow", force) : false;
      await setOwnerScope(tx, org.id, user.id, brandIds, by);
      if (override) await auditOwnerOverride(tx, p, org.id, user.id, "narrow");
    });
    const invite = await sendInvite(db, deps, user, p.user.name || "The platform admin");
    if (!wasOwner) await notifyOwnerChange(db, deps, { orgId: org.id, userId: user.id, added: true, actor: p.user.id, actorName: p.user.name || p.user.email });
    return c.json({ user: publicUser(user), invited: !!invite, ...invite }, created ? 201 : 200);
  });

  /** Change which brands an Owner is connected to. Empty or missing brandIds = all brands. */
  app.put("/platform/organizations/:orgId/owners/:userId", async (c) => {
    const p = platform(c);
    const org = await liveOrg(c.req.param("orgId"));
    const userId = c.req.param("userId");
    const { owners } = await ownersOf(org.id);
    if (!owners.some((o) => o.user.id === userId)) throw new HTTPException(404, { message: "Owner not found" });
    const { brandIds, force } = await c.req.json<{ brandIds?: string[] | null; force?: boolean }>();
    await withOrgLock(org.id, async (tx) => {
      const override = brandIds?.length ? await guardLastOwner(tx, p, org.id, userId, "narrow", force) : false;
      await setOwnerScope(tx, org.id, userId, brandIds, { ...actorOf(p), organizationId: org.id });
      if (override) await auditOwnerOverride(tx, p, org.id, userId, "narrow");
    });
    return c.json((await ownersOf(org.id)).owners.find((o) => o.user.id === userId));
  });

  /** Remove Owner access. Any other roles the person holds stay. */
  app.delete("/platform/organizations/:orgId/owners/:userId", async (c) => {
    const p = platform(c);
    const org = await orgOr404(c.req.param("orgId"));
    const userId = c.req.param("userId");
    const { owners, ownerRoleId } = await ownersOf(org.id);
    if (!owners.some((o) => o.user.id === userId)) throw new HTTPException(404, { message: "Owner not found" });
    const { force } = await optionalBody<{ force: boolean }>(c);
    await withOrgLock(org.id, async (tx) => {
      const override = await guardLastOwner(tx, p, org.id, userId, "remove", force);
      const removed = await tx.delete(grants).where(and(eq(grants.userId, userId), eq(grants.roleId, ownerRoleId))).returning();
      for (const r of removed) await audit(tx, { ...actorOf(p), organizationId: org.id, action: "grant.remove", entity: "user", entityId: r.userId, before: r });
      if (override) await auditOwnerOverride(tx, p, org.id, userId, "remove");
    });
    await notifyOwnerChange(db, deps, { orgId: org.id, userId, added: false, actor: p.user.id, actorName: p.user.name || p.user.email });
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
    const invite = await sendInvite(db, deps, user, p.user.name || "The platform admin");
    if (!invite) throw new HTTPException(400, { message: "This person has already set a password" });
    return c.json({ ok: true, ...invite });
  });

  /** Emails a password reset link to an Owner or admin who has already set a password. */
  app.post("/platform/users/:userId/send-reset", async (c) => {
    const p = platform(c);
    const user = await managedAccount(p, c.req.param("userId"));
    if (user.status !== "active") throw new HTTPException(400, { message: user.status === "invited" ? "This person hasn't set a password yet. Resend the invite instead." : "This account is disabled" });
    const token = await issueEmailToken(db, user.id, "reset");
    const link = `${deps.appBaseUrl}/reset-password?token=${token}`;
    await deps.mailer.send(resetEmail({ to: user.email, link, expiresInMinutes: RESET_MINUTES }));
    await audit(db, { ...actorOf(p), organizationId: user.organizationId, action: "password.reset_sent", entity: "user", entityId: user.id });
    return c.json({ ok: true, ...linkUnlessEmailed(deps, link) });
  });

  app.post("/platform/users/:userId/disable", async (c) => {
    const p = platform(c);
    const user = await managedAccount(p, c.req.param("userId"));
    if (user.id === p.user.id) throw new HTTPException(400, { message: "You can't disable your own account" });
    if (user.platformRole === "super_admin") await assertAnotherSuperAdmin(user.id);
    const orgId = user.organizationId;
    const disable = async (tx: Db, override: boolean) => {
      await tx.update(users).set({ status: "disabled", updatedAt: new Date() }).where(eq(users.id, user.id));
      await revokeAllSessions(tx, user.id);
      await audit(tx, { ...actorOf(p), organizationId: orgId, action: "user.disable", entity: "user", entityId: user.id });
      if (override && orgId) await auditOwnerOverride(tx, p, orgId, user.id, "disable");
    };
    if (orgId) {
      const { force } = await optionalBody<{ force: boolean }>(c);
      await withOrgLock(orgId, async (tx) => disable(tx, await guardLastOwner(tx, p, orgId, user.id, "disable", force)));
    } else {
      await disable(db, false);
    }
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

  /** Lost phone: turns two-step sign-in off for an Owner or admin and signs them out everywhere. They set it up again. */
  app.post("/platform/users/:userId/two-step/reset", async (c) => {
    const p = platform(c);
    const user = await managedAccount(p, c.req.param("userId"));
    if (user.id === p.user.id) throw new HTTPException(400, { message: "Turn your own off from Your account" });
    await turnOffTwoStep(db, user.id);
    await revokeAllSessions(db, user.id);
    await audit(db, { ...actorOf(p), organizationId: user.organizationId, action: "auth.two_step_reset", entity: "user", entityId: user.id });
    return c.json({ ok: true });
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
    const invite = await sendInvite(db, deps, user!, p.user.name || "The super admin");
    return c.json({ ...publicUser(user!), ...invite }, 201);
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
