import { HTTPException } from "hono/http-exception";
import { and, eq, inArray } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import type { Target } from "./auth/access";
import { capabilitiesForModules, type CrumbModule } from "@crumb/core";
import { STARTER_ROLES } from "./auth/capabilities";
import { INVITE_DAYS, issueEmailToken, type UserRow } from "./auth/sessions";
import { inviteEmail } from "./email/templates";
import { audit, type AuditActor } from "./audit";
import type { ApiDeps } from "./env";
import { newId } from "./ids";

const { users, roles, grants, organizations, brands, branches, coreModuleActivations } = schema;

export const normalizeEmail = (email: unknown): string => {
  const e = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 254) throw new HTTPException(400, { message: "Enter a valid email address" });
  return e;
};

/**
 * The Crumb modules an organization has switched on. Organizations made before module
 * switches existed have no rows and count as having Crumb Menu only.
 */
export async function activeModules(db: Db, orgId: string): Promise<CrumbModule[]> {
  const rows = await db.select().from(coreModuleActivations).where(eq(coreModuleActivations.organizationId, orgId));
  return rows.length ? rows.filter((r) => r.active).map((r) => r.module as CrumbModule) : ["menu"];
}

/** A starter role's capabilities, limited to the modules the organization has. */
const starterCapabilities = (r: (typeof STARTER_ROLES)[number], modules: CrumbModule[]) => capabilitiesForModules(r.capabilities, modules);

/**
 * Creates any starter roles the organization does not have yet (for its modules), keeps the locked
 * Owner role holding every capability of those modules (so capabilities added later reach existing
 * Owners too), and returns them all by key.
 */
export async function ensureStarterRoles(db: Db, orgId: string) {
  const modules = await activeModules(db, orgId);
  const existing = await db.select().from(roles).where(eq(roles.organizationId, orgId));
  const byKey = new Map(existing.filter((r) => r.starterKey).map((r) => [r.starterKey!, r]));
  const missing = STARTER_ROLES.filter((r) => !byKey.has(r.key) && (r.key === "owner" || modules.includes(r.module ?? "menu")));
  if (missing.length) {
    const rows = missing.map((r) => ({
      id: newId("rol"),
      organizationId: orgId,
      starterKey: r.key,
      name: r.name,
      description: r.description,
      capabilities: starterCapabilities(r, modules),
      locked: !!r.locked,
    }));
    await db.insert(roles).values(rows).onConflictDoNothing();
    for (const r of await db.select().from(roles).where(and(eq(roles.organizationId, orgId), inArray(roles.starterKey, missing.map((m) => m.key))))) byKey.set(r.starterKey!, r);
  }
  const owner = byKey.get("owner");
  const ownerCapabilities = starterCapabilities(STARTER_ROLES.find((r) => r.key === "owner")!, modules);
  if (owner && (owner.capabilities.length !== ownerCapabilities.length || ownerCapabilities.some((c) => !owner.capabilities.includes(c)))) {
    const [updated] = await db.update(roles).set({ capabilities: ownerCapabilities, updatedAt: new Date() }).where(eq(roles.id, owner.id)).returning();
    byKey.set("owner", updated ?? { ...owner, capabilities: ownerCapabilities });
  }
  return byKey;
}

/**
 * Switches a Crumb module on or off for an organization (platform console). Switching one on
 * adds its starter roles and gives the locked Owner role its capabilities; switching it off takes
 * them off the Owner role. Custom roles keep what they had, and the module's own API checks the
 * switch, so nothing of a switched-off module can be used.
 */
export async function setModuleActive(db: Db, orgId: string, module: CrumbModule, active: boolean): Promise<CrumbModule[]> {
  await db
    .insert(coreModuleActivations)
    .values({ organizationId: orgId, module, active })
    .onConflictDoUpdate({ target: [coreModuleActivations.organizationId, coreModuleActivations.module], set: { active, changedAt: new Date() } });
  await ensureStarterRoles(db, orgId);
  return activeModules(db, orgId);
}

export interface GrantInput {
  roleId: string;
  scopeType: "organization" | "brand" | "branch";
  scopeId: string;
  expiresAt?: string | null;
}

/** Checks a requested grant points at a role and a scope inside this organization, and returns it ready to insert. */
export async function resolveGrantInput(db: Db, orgId: string, g: GrantInput) {
  const [role] = await db.select().from(roles).where(and(eq(roles.id, g.roleId), eq(roles.organizationId, orgId)));
  if (!role) throw new HTTPException(404, { message: "Role not found" });
  if (role.archivedAt) throw new HTTPException(400, { message: `Role "${role.name}" is archived` });
  let brandId: string | undefined;
  let branchId: string | undefined;
  if (g.scopeType === "organization") {
    if (g.scopeId !== orgId) throw new HTTPException(404, { message: "Organization not found" });
  } else if (g.scopeType === "brand") {
    const [b] = await db.select().from(brands).where(eq(brands.id, g.scopeId));
    if (!b || b.organizationId !== orgId) throw new HTTPException(404, { message: "Brand not found" });
    brandId = b.id;
  } else if (g.scopeType === "branch") {
    const [b] = await db.select({ id: branches.id, brandId: branches.brandId, orgId: brands.organizationId }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(eq(branches.id, g.scopeId));
    if (!b || b.orgId !== orgId) throw new HTTPException(404, { message: "Branch not found" });
    brandId = b.brandId;
    branchId = b.id;
  } else {
    throw new HTTPException(400, { message: "scopeType must be organization, brand or branch" });
  }
  let expiresAt: Date | null = null;
  if (g.expiresAt) {
    expiresAt = new Date(g.expiresAt);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) throw new HTTPException(400, { message: "expiresAt must be a future date" });
  }
  return { role, scopeType: g.scopeType, scopeId: g.scopeId, expiresAt, target: { orgId, brandId, branchId } as Target };
}

/**
 * Finds or creates the merchant account for an email inside an organization. An email that already
 * belongs to another organization or to a platform admin is refused: one account, one organization.
 */
export async function findOrCreateMember(db: Db, orgId: string, email: string, name: string): Promise<{ user: UserRow; created: boolean }> {
  const [existing] = await db.select().from(users).where(eq(users.email, email));
  if (existing) {
    if (existing.kind !== "merchant" || existing.organizationId !== orgId) throw new HTTPException(409, { message: "This email already has an account outside this organization" });
    return { user: existing, created: false };
  }
  const user = { id: newId("usr"), email, name: name.trim(), kind: "merchant" as const, organizationId: orgId, status: "invited" as const };
  await db.insert(users).values(user);
  const [row] = await db.select().from(users).where(eq(users.id, user.id));
  return { user: row!, created: true };
}

export async function insertGrants(db: Db, userId: string, orgId: string, list: Awaited<ReturnType<typeof resolveGrantInput>>[], by: AuditActor) {
  const rows = list.map((g) => ({ id: newId("gnt"), userId, organizationId: orgId, roleId: g.role.id, scopeType: g.scopeType, scopeId: g.scopeId, expiresAt: g.expiresAt, createdBy: by.actor }));
  if (rows.length) await db.insert(grants).values(rows);
  for (const r of rows) await audit(db, { ...by, organizationId: orgId, action: "grant.add", entity: "user", entityId: userId, after: r });
  return rows;
}

/**
 * Emails a fresh invitation link. Only for accounts that have not set a password yet (false otherwise).
 * When email isn't set up, the result carries the link so the admin can pass it on themselves.
 */
export async function sendInvite(db: Db, deps: Pick<ApiDeps, "mailer" | "appBaseUrl">, user: UserRow, inviterName: string): Promise<false | { link?: string }> {
  if (user.status !== "invited") return false;
  const token = await issueEmailToken(db, user.id, "invite");
  let orgName = "the platform";
  let roleNames = ["Platform admin"];
  if (user.organizationId) {
    const [org] = await db.select().from(organizations).where(eq(organizations.id, user.organizationId));
    orgName = org?.name ?? orgName;
    const held = await db.selectDistinct({ name: roles.name }).from(grants).innerJoin(roles, eq(roles.id, grants.roleId)).where(eq(grants.userId, user.id));
    roleNames = held.map((r) => r.name);
  } else if (user.platformRole === "super_admin") {
    roleNames = ["Super admin"];
  }
  const link = `${deps.appBaseUrl}/accept-invite?token=${token}`;
  await deps.mailer.send(inviteEmail({ to: user.email, inviterName, organizationName: orgName, roleNames, link, expiresInDays: INVITE_DAYS }));
  return linkUnlessEmailed(deps, link);
}

/** The link itself, only when the mailer can't deliver it. */
export const linkUnlessEmailed = (deps: Pick<ApiDeps, "mailer">, link: string) => (deps.mailer.delivers === false ? { link } : {});

/** Public view of a user: never the password hash. */
export const publicUser = (u: UserRow) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  kind: u.kind,
  platformRole: u.platformRole,
  organizationId: u.organizationId,
  status: u.status,
  /** Two-step sign-in is on. */
  twoStep: !!u.totpEnabledAt,
  createdAt: u.createdAt,
});

/**
 * Creates the very first super admin (run once at deployment, from the command line). Every later
 * admin and Owner is created from the platform console. Returns the one-time link token for setting
 * the password; the caller prints it or emails it.
 */
export async function createFirstSuperAdmin(db: Db, email: string, name: string): Promise<{ user: UserRow; inviteToken: string }> {
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.platformRole, "super_admin"));
  if (existing) throw new Error("A super admin already exists. Add more admins from the platform console.");
  const e = normalizeEmail(email);
  const [clash] = await db.select({ id: users.id }).from(users).where(eq(users.email, e));
  if (clash) throw new Error("This email already has an account");
  const id = newId("usr");
  await db.insert(users).values({ id, email: e, name: name.trim(), kind: "platform", platformRole: "super_admin", status: "invited" });
  await audit(db, { actor: "setup", actorKind: "system", action: "create", entity: "platform_admin", entityId: id, after: { email: e, platformRole: "super_admin" } });
  const [user] = await db.select().from(users).where(eq(users.id, id));
  return { user: user!, inviteToken: await issueEmailToken(db, id, "invite") };
}

/** Turn two-step sign-in off for an account (by the person, or for a lost phone by an Owner or the platform). */
export async function turnOffTwoStep(db: Db, userId: string) {
  await db.update(schema.users).set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null, recoveryCodes: null, updatedAt: new Date() }).where(eq(schema.users.id, userId));
}
