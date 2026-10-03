import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { scopeCovers, type Target } from "./auth/access";
import type { EmailMessage, Mailer } from "./email/mailer";
import { notificationEmail } from "./email/templates";
import type { ApiDeps } from "./env";
import { newId } from "./ids";

const { notifications, notificationPreferences, users, grants, roles, brands, branches } = schema;

/**
 * Notification events (permissions plan, section 8). Each is one row of the plan's table, and the
 * unit a person switches email on or off for. The in-app inbox always gets every one.
 */
export const NOTIFICATION_EVENTS = {
  "approval.requested": { label: "Approval requested", description: "Someone asks you to approve changes you can approve." },
  "approval.decided": { label: "Approved or rejected", description: "Your changes were approved or not." },
  "approval.cancelled": { label: "Approval cancelled by a later edit", description: "Changes you asked for, or approved, were edited again and need a new approval." },
  "release.published": { label: "Published", description: "Changes you made, or on a branch you manage, went live." },
  "release.failed": { label: "Publish failed", description: "A publish or scheduled release didn't go live." },
  "access.granted": { label: "Access given", description: "You, or someone in your part of the organization, were given access." },
  "access.removed": { label: "Access removed", description: "Your access, or someone's in your part of the organization, was removed." },
  "access.expiring": { label: "Access expiring", description: "Access with an end date is about to end." },
  "support.opened": { label: "Support access opened", description: "Temporary support access was opened for your organization." },
  "org.deletion_scheduled": { label: "Organization deletion scheduled", description: "The platform scheduled your organization, and all its data, for permanent deletion." },
} as const;

export type NotificationEvent = keyof typeof NOTIFICATION_EVENTS;
export const isNotificationEvent = (x: unknown): x is NotificationEvent => typeof x === "string" && x in NOTIFICATION_EVENTS;

type Recipient = { id: string; email: string; name: string };

/** What notify() needs from the app: no mailer means inbox only. */
export type NotifyDeps = { mailer?: Mailer; appBaseUrl?: string };

export interface NotifyInput {
  recipients: Iterable<string>;
  event: NotificationEvent;
  /** The organization the notice is about; null for platform notices. People outside it are never told. */
  organizationId: string | null;
  title: string;
  body?: string;
  /** Dashboard path, e.g. /approvals/apr_… (emails turn it into a full link). */
  link?: string | null;
  branchId?: string | null;
  entity?: string;
  entityId?: string;
  /** Who caused it. They are not told about their own action. */
  actor?: string | null;
  /** The email to send; without it a plain notice is built from the title and body. */
  email?: (to: Recipient) => EmailMessage;
}

/**
 * Tells people about an event: one inbox row each, always, then an email to those who haven't
 * switched this event's email off. Only active accounts get email: invited people receive their
 * invitation instead, and disabled ones nothing at all. A failing email never undoes the inbox row
 * or the action that caused it. Without a mailer, only the inbox rows are written.
 */
export async function notify(db: Db, deps: NotifyDeps, n: NotifyInput): Promise<{ notified: string[]; emailed: string[] }> {
  const ids = [...new Set(n.recipients)].filter((id) => id && id !== n.actor);
  if (!ids.length) return { notified: [], emailed: [] };
  const people = (await db.select().from(users).where(inArray(users.id, ids))).filter(
    (u) => u.status !== "disabled" && (n.organizationId ? u.kind === "merchant" && u.organizationId === n.organizationId : u.kind === "platform"),
  );
  if (!people.length) return { notified: [], emailed: [] };

  await db.insert(notifications).values(
    people.map((u) => ({
      id: newId("ntf"),
      userId: u.id,
      organizationId: n.organizationId,
      event: n.event,
      title: n.title.slice(0, 300),
      body: (n.body ?? "").slice(0, 2000),
      link: n.link ?? null,
      branchId: n.branchId ?? null,
      entity: n.entity ?? null,
      entityId: n.entityId ?? null,
      actor: n.actor ?? null,
    })),
  );

  if (!deps.mailer) return { notified: people.map((u) => u.id), emailed: [] };
  const mailer = deps.mailer;
  const active = people.filter((u) => u.status === "active");
  const off = active.length
    ? new Set(
        (await db.select({ userId: notificationPreferences.userId }).from(notificationPreferences).where(and(inArray(notificationPreferences.userId, active.map((u) => u.id)), eq(notificationPreferences.event, n.event), eq(notificationPreferences.email, false)))).map(
          (r) => r.userId,
        ),
      )
    : new Set<string>();
  const emailed: string[] = [];
  const link = `${deps.appBaseUrl ?? ""}${n.link ?? "/notifications"}`;
  for (const u of active.filter((x) => !off.has(x.id))) {
    const message = n.email ? n.email(u) : notificationEmail({ to: u.email, tag: n.event.replace(".", "_"), title: n.title, body: n.body ?? "", link });
    try {
      await mailer.send(message);
      emailed.push(u.id);
    } catch (e) {
      console.error(`Notification email to ${u.email} failed: ${(e as Error).message}`);
    }
  }
  return { notified: people.map((u) => u.id), emailed };
}

/* ----- who to tell ----- */

/** Active (or invited) people of the organization with a live grant matching `match`. */
async function holders(db: Db, orgId: string, match: (g: { scopeType: "organization" | "brand" | "branch"; scopeId: string; capabilities: string[]; locked: boolean }) => boolean): Promise<string[]> {
  const rows = await db
    .select({ userId: grants.userId, scopeType: grants.scopeType, scopeId: grants.scopeId, capabilities: roles.capabilities, locked: roles.locked })
    .from(grants)
    .innerJoin(roles, eq(roles.id, grants.roleId))
    .innerJoin(users, eq(users.id, grants.userId))
    .where(and(eq(grants.organizationId, orgId), inArray(users.status, ["active", "invited"]), or(isNull(grants.expiresAt), gt(grants.expiresAt, new Date()))));
  return [...new Set(rows.filter(match).map((r) => r.userId))];
}

/** Owners whose scope covers the target: an Owner of one brand isn't told about another brand. */
export const ownersCovering = (db: Db, t: Target) => holders(db, t.orgId, (g) => g.locked && scopeCovers(g, t));

/** Every Owner of the organization, whatever brands they cover. */
export const ownersOfOrg = (db: Db, orgId: string) => holders(db, orgId, (g) => g.locked);

/**
 * The branch managers of a branch: people whose grant is on that branch itself and who can publish
 * there (full menu or sold-out changes). Brand and organization people aren't "branch managers".
 */
export const branchManagersOf = (db: Db, t: Required<Target>) =>
  holders(db, t.orgId, (g) => g.scopeType === "branch" && g.scopeId === t.branchId && (g.capabilities.includes("publish") || g.capabilities.includes("availability.publish")));

/** "All brands", "Brand" or "Brand · Branch", for notice text. */
export async function placeName(db: Db, scopeType: "organization" | "brand" | "branch", scopeId: string): Promise<string> {
  if (scopeType === "organization") return "all brands";
  if (scopeType === "brand") {
    const [b] = await db.select({ name: brands.nameEn }).from(brands).where(eq(brands.id, scopeId));
    return b?.name ?? scopeId;
  }
  const [b] = await db.select({ branch: branches.nameEn, brand: brands.nameEn }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(eq(branches.id, scopeId));
  return b ? `${b.brand} · ${b.branch}` : scopeId;
}

export async function personName(db: Db, userId: string): Promise<string> {
  const [u] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId));
  return u?.name || u?.email || "Someone";
}

/** The organization, brand and branch a grant's scope is about. */
export async function grantScopeTarget(db: Db, orgId: string, scopeType: "organization" | "brand" | "branch", scopeId: string): Promise<Target> {
  if (scopeType === "brand") return { orgId, brandId: scopeId };
  if (scopeType === "branch") {
    const [b] = await db.select({ brandId: branches.brandId }).from(branches).where(eq(branches.id, scopeId));
    return { orgId, brandId: b?.brandId, branchId: scopeId };
  }
  return { orgId };
}

type Deps = NotifyDeps;
type GrantLike = { id: string; userId: string; organizationId: string; scopeType: "organization" | "brand" | "branch"; scopeId: string; expiresAt?: Date | null };

/** Access given or removed: the Owners covering that scope, plus the person affected (plan section 8). */
export async function notifyAccessChange(db: Db, deps: Deps, opts: { grant: GrantLike; roleName: string; added: boolean; actor: string; actorName: string }) {
  const { grant: g } = opts;
  const t = await grantScopeTarget(db, g.organizationId, g.scopeType, g.scopeId);
  const [place, person] = [await placeName(db, g.scopeType, g.scopeId), await personName(db, g.userId)];
  const until = opts.added && g.expiresAt ? ` until ${g.expiresAt.toISOString().slice(0, 10)}` : "";
  const owners = await ownersCovering(db, t);
  const common = { organizationId: g.organizationId, event: (opts.added ? "access.granted" : "access.removed") as NotificationEvent, entity: "grant", entityId: g.id, branchId: t.branchId ?? null, actor: opts.actor };
  // The person affected reads it about themselves; Owners read it about them.
  await notify(db, deps, {
    ...common,
    recipients: [g.userId],
    title: opts.added ? `You were given ${opts.roleName} access to ${place}${until}` : `Your ${opts.roleName} access to ${place} was removed`,
    body: `By ${opts.actorName}.`,
    link: "/account",
  });
  await notify(db, deps, {
    ...common,
    recipients: owners.filter((id) => id !== g.userId),
    title: opts.added ? `${person} was given ${opts.roleName} access to ${place}${until}` : `${person}'s ${opts.roleName} access to ${place} was removed`,
    body: `By ${opts.actorName}.`,
    link: "/team",
  });
}

/**
 * An Owner added or removed from the platform console (plan section 4a): the organization's Owners
 * and the person affected are told.
 */
export async function notifyOwnerChange(db: Db, deps: Deps, opts: { orgId: string; userId: string; added: boolean; actor: string; actorName: string }) {
  const [org] = await db.select({ name: schema.organizations.name }).from(schema.organizations).where(eq(schema.organizations.id, opts.orgId));
  const [orgName, person] = [org?.name ?? "the organization", await personName(db, opts.userId)];
  const common = { organizationId: opts.orgId, event: (opts.added ? "access.granted" : "access.removed") as NotificationEvent, entity: "user", entityId: opts.userId, actor: opts.actor };
  await notify(db, deps, { ...common, recipients: [opts.userId], title: opts.added ? `You are now an Owner of ${orgName}` : `You are no longer an Owner of ${orgName}`, body: `By ${opts.actorName} (platform).`, link: "/account" });
  await notify(db, deps, {
    ...common,
    recipients: (await ownersOfOrg(db, opts.orgId)).filter((id) => id !== opts.userId),
    title: opts.added ? `${person} is now an Owner of ${orgName}` : `${person} is no longer an Owner of ${orgName}`,
    body: `By ${opts.actorName} (platform).`,
    link: "/team",
  });
}

/* ----- publish failures, expiring access (no daily job calls it yet) and support access ----- */

/**
 * A publish or scheduled release didn't go live (plan section 5 rule 5, section 8): tell the
 * publisher (or whoever scheduled it) and the Owners covering the branch.
 */
export async function notifyPublishFailed(db: Db, deps: Deps, opts: { orgId: string; brandId: string; branchId: string; publisherId: string | null; reason: string; scheduled?: boolean }) {
  const t = { orgId: opts.orgId, brandId: opts.brandId, branchId: opts.branchId };
  const place = await placeName(db, "branch", opts.branchId);
  return notify(db, deps, {
    recipients: [...(opts.publisherId ? [opts.publisherId] : []), ...(await ownersCovering(db, t))],
    event: "release.failed",
    organizationId: opts.orgId,
    title: `${opts.scheduled ? "Scheduled release" : "Publish"} of ${place} didn't go live`,
    body: opts.reason,
    link: `/branches/${opts.branchId}/publish`,
    branchId: opts.branchId,
    entity: "branch",
    entityId: opts.branchId,
  });
}

/** Access with an end date is about to end: tell the person and the Owners covering it. Meant for a daily job. */
export async function notifyAccessExpiring(db: Db, deps: Deps, opts: { grant: GrantLike & { expiresAt: Date }; roleName: string }) {
  const g = opts.grant;
  const t = await grantScopeTarget(db, g.organizationId, g.scopeType, g.scopeId);
  const [place, person] = [await placeName(db, g.scopeType, g.scopeId), await personName(db, g.userId)];
  const when = g.expiresAt.toISOString().slice(0, 16).replace("T", " ");
  const common = { organizationId: g.organizationId, event: "access.expiring" as const, entity: "grant", entityId: g.id, branchId: t.branchId ?? null };
  await notify(db, deps, { ...common, recipients: [g.userId], title: `Your ${opts.roleName} access to ${place} ends ${when} UTC`, body: "Ask an Owner if you still need it.", link: "/account" });
  await notify(db, deps, { ...common, recipients: (await ownersCovering(db, t)).filter((id) => id !== g.userId), title: `${person}'s ${opts.roleName} access to ${place} ends ${when} UTC`, link: "/team" });
}

/** Temporary support access was opened (plan section 7): tell the organization's Owners covering it. */
export async function notifySupportAccessOpened(db: Db, deps: Deps, opts: { orgId: string; openedBy: string; scopeType: "organization" | "brand" | "branch"; scopeId: string; expiresAt: Date; entityId?: string }) {
  const t = await grantScopeTarget(db, opts.orgId, opts.scopeType, opts.scopeId);
  const place = await placeName(db, opts.scopeType, opts.scopeId);
  return notify(db, deps, {
    recipients: await ownersCovering(db, t),
    event: "support.opened",
    organizationId: opts.orgId,
    title: `Support access opened for ${place}`,
    body: `By ${await personName(db, opts.openedBy)}, read-only, until ${opts.expiresAt.toISOString().slice(0, 16).replace("T", " ")} UTC.`,
    link: "/team",
    branchId: t.branchId ?? null,
    entity: "support_grant",
    entityId: opts.entityId,
    actor: opts.openedBy,
  });
}

/**
 * A super admin scheduled the organization's deletion: every Owner is told when everything will be
 * removed, so they can contact the platform before then. The platform's reason stays internal.
 */
export async function notifyDeletionScheduled(db: Db, deps: Deps, opts: { orgId: string; orgName: string; scheduledFor: Date; actor: string }) {
  const when = opts.scheduledFor.toISOString().slice(0, 16).replace("T", " ");
  return notify(db, deps, {
    recipients: await ownersOfOrg(db, opts.orgId),
    event: "org.deletion_scheduled",
    organizationId: opts.orgId,
    title: `${opts.orgName} is scheduled for permanent deletion on ${when} UTC`,
    body: "The platform scheduled this organization for deletion. On that date its brands, branches, menus, history, team accounts and audit log are removed for good. Contact the platform before then if this is a mistake or you need a copy of your data.",
    link: "/notifications",
    entity: "organization",
    entityId: opts.orgId,
    actor: opts.actor,
  });
}
