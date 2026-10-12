import { and, asc, eq, gt, inArray, lte, ne } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { can, loadGrants, type Principal } from "./auth/access";
import { authorsOf, pendingFor, type BranchTarget } from "./approvals/plan";
import { mayApprove } from "./approvals/policy";
import type { ChangeCategory, MenuSource } from "./approvals/changes";
import { publishBranch, rollbackSource } from "./publish";
import { audit } from "./audit";
import { actorOf } from "./env";
import { scheduledReleaseEmail } from "./email/templates";
import { notifyPublishFailed } from "./notify";
import type { Mailer } from "./email/mailer";
import type { MenuStore } from "./store";

const { scheduledReleases, approvalRequests, branches, brands, users, publications, products } = schema;

/** A release that runs more than this long after its time still goes out once, but is marked late and the scheduler is told. */
export const LATE_AFTER_MS = 15 * 60 * 1000;

export type ScheduledRelease = typeof scheduledReleases.$inferSelect;

export interface RunOptions {
  /** Tells schedulers about failed and late releases. Without one, the outcome is only in the audit log and the list. */
  mailer?: Mailer;
  appBaseUrl?: string;
}

export interface RunResult {
  id: string;
  branchId: string;
  status: "published" | "late_published" | "failed";
  reason: string;
  publicationId: string | null;
}

/** The person as they are now, with grants live at `now` (they may have been removed or expired since scheduling). */
export async function principalAt(db: Db, userId: string, now: Date): Promise<Principal | null> {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user || user.kind !== "merchant" || user.status !== "active") return null;
  const grants = (await loadGrants(db, user.id)).filter((g) => !g.expiresAt || g.expiresAt > now);
  return { user, grants };
}

const nameOf = (p: { user: { name: string; email: string } } | null, fallback = "The person who scheduled it") => p?.user.name || p?.user.email || fallback;

/**
 * Checks a due release again as it is about to go live (permissions plan section 5 rule 5, PRD
 * section 10): the scheduler can still publish there, nothing else was published over it, the
 * approval it relies on still holds for the locked content, and the locked menu has no problems.
 * Returns what to publish with, or why it can't go out.
 */
type Checked = { ok: true; source: MenuSource; scheduler: Principal; opts: { approvalRequestId?: string; selfApproved?: boolean } } | { ok: false; reason: string };

async function recheck(db: Db, r: ScheduledRelease, t: BranchTarget, now: Date): Promise<Checked> {
  const fail = (reason: string) => ({ ok: false as const, reason });
  const scheduler = await principalAt(db, r.scheduledBy, now);
  if (!scheduler) return fail("The person who scheduled it no longer has an active account.");
  if (!can(scheduler, "publish", t)) return fail(`${nameOf(scheduler)} no longer has permission to publish this branch.`);

  // Sold-out releases change nothing else, so they don't conflict; any other publish would be undone.
  const [later] = await db
    .select({ id: publications.id })
    .from(publications)
    .where(and(eq(publications.branchId, r.branchId), gt(publications.createdAt, r.createdAt), ne(publications.kind, "availability")))
    .limit(1);
  if (later) return fail("The branch was published again after this was scheduled, so going live would undo those changes. Schedule it again.");

  // Today's sold-out states, not those from when it was scheduled (they aren't part of the approval).
  const source = await rollbackSource(db, r.branchId, r.source as MenuSource);
  const wanted = source.branchStates.map((s) => s.productId);
  if (wanted.length) {
    const existing = new Set((await db.select({ id: products.id }).from(products).where(and(eq(products.brandId, t.brandId), inArray(products.id, wanted)))).map((x) => x.id));
    const gone = source.branchStates.filter((s) => !existing.has(s.productId)).length;
    if (gone) return fail(`${gone} ${gone === 1 ? "dish in it no longer exists" : "dishes in it no longer exist"} in the catalog. Schedule it again.`);
  }

  const pending = await pendingFor(db, t, source);
  if (pending.problems.length) return fail(`The menu has problems to fix: ${pending.problems.join(" ")}`);
  if (!pending.needsApproval.length) return { ok: true as const, source, scheduler, opts: {} };

  if (r.approvalRequestId) {
    const [req] = await db.select().from(approvalRequests).where(eq(approvalRequests.id, r.approvalRequestId));
    if (!req || req.status !== "approved" || req.changeHash !== r.changeHash) {
      return fail(`The approval it relied on no longer applies${req ? ` (it is now ${req.status})` : ""}. Ask for approval again and reschedule.`);
    }
    const missing = pending.needsApproval.filter((c) => !req.categories.includes(c));
    if (missing.length) return fail(`It now also needs approval for ${missing.join(", ")}, which the approval didn't cover.`);
    const approver = req.decidedBy ? await principalAt(db, req.decidedBy, now) : null;
    const check = approver ? mayApprove(approver, t, pending.needsApproval as ChangeCategory[], pending.rules, new Set([req.requestedBy])) : { ok: false as const, reason: "" };
    if (!check.ok) return fail(`${nameOf(approver, "The approver")} can no longer approve these changes, so the approval no longer holds. Ask for approval again.`);
    return { ok: true as const, source, scheduler, opts: { approvalRequestId: req.id } };
  }

  const authors = await authorsOf(db, t, pending.live, [scheduler.user.id]);
  if (mayApprove(scheduler, t, pending.needsApproval, pending.rules, authors).ok) return { ok: true as const, source, scheduler, opts: { selfApproved: true } };
  return fail(`These changes now need approval (${pending.needsApproval.join(", ")}). Ask for approval and reschedule.`);
}

/** Runs one claimed release. Any failure leaves the live menu as it was. */
async function activate(db: Db, store: MenuStore, r: ScheduledRelease, now: Date, run: RunOptions): Promise<RunResult> {
  const lateMs = now.getTime() - r.scheduledAt.getTime();
  const late = lateMs > LATE_AFTER_MS;
  const actor = { actor: r.scheduledBy, actorKind: "merchant" as const, organizationId: r.organizationId };
  const [b] = await db
    .select({ brandId: branches.brandId, orgId: brands.organizationId, name: branches.nameEn, brand: brands.nameEn })
    .from(branches)
    .innerJoin(brands, eq(brands.id, branches.brandId))
    .where(eq(branches.id, r.branchId));
  const t: BranchTarget = { orgId: r.organizationId, brandId: b?.brandId ?? "", branchId: r.branchId };

  let outcome: RunResult;
  try {
    const checked: Checked = b ? await recheck(db, r, t, now) : { ok: false, reason: "The branch no longer exists." };
    if (!checked.ok) {
      outcome = { id: r.id, branchId: r.branchId, status: "failed", reason: checked.reason, publicationId: null };
    } else {
      const result = await publishBranch(db, store, r.branchId, actorOf(checked.scheduler), { source: checked.source, ...checked.opts, scheduledReleaseId: r.id });
      if (checked.opts.approvalRequestId) await db.update(approvalRequests).set({ status: "published" }).where(eq(approvalRequests.id, checked.opts.approvalRequestId));
      const reason = late ? `Ran ${Math.round(lateMs / 60000)} minutes after its scheduled time.` : "";
      outcome = { id: r.id, branchId: r.branchId, status: late ? "late_published" : "published", reason, publicationId: result.publicationId };
    }
  } catch (e) {
    outcome = { id: r.id, branchId: r.branchId, status: "failed", reason: `Publishing failed: ${e instanceof Error ? e.message : String(e)}`, publicationId: null };
  }

  await db.update(scheduledReleases).set({ status: outcome.status, reason: outcome.reason, publicationId: outcome.publicationId, ranAt: now }).where(eq(scheduledReleases.id, r.id));
  await audit(db, {
    ...actor,
    action: outcome.status === "failed" ? "scheduled_release.fail" : "scheduled_release.publish",
    entity: "branch",
    entityId: r.branchId,
    after: { scheduledReleaseId: r.id, scheduledAt: r.scheduledAt, status: outcome.status, reason: outcome.reason, publicationId: outcome.publicationId },
  });

  // The scheduler hears about anything that didn't go to plan: a release that didn't go out, or one that went out late.
  if (run.mailer && (outcome.status === "failed" || late)) {
    const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, r.scheduledBy));
    if (u) {
      await run.mailer.send(
        scheduledReleaseEmail({
          to: u.email,
          branchName: b ? `${b.brand} · ${b.name}` : r.branchId,
          scheduledAt: r.scheduledAt,
          outcome: outcome.status === "failed" ? "failed" : "late",
          reason: outcome.reason,
          link: `${run.appBaseUrl ?? ""}/branches/${r.branchId}/publish`,
        }),
      );
    }
  }
  // A release that didn't go out also lands in the inbox of the scheduler and the Owners covering the
  // branch. Inbox only: the scheduler already has the email above, and Owners needn't get one too.
  if (outcome.status === "failed" && b) {
    try {
      await notifyPublishFailed(db, { appBaseUrl: run.appBaseUrl }, { orgId: r.organizationId, brandId: b.brandId, branchId: r.branchId, publisherId: r.scheduledBy, reason: outcome.reason, scheduled: true });
    } catch (e) {
      console.error("scheduled release: inbox notice failed", e);
    }
  }
  return outcome;
}

/**
 * Publishes every release due at `now`, each exactly once. A release is claimed with a conditional
 * update (scheduled → running), so two runners at the same moment can't both publish it; whoever
 * loses the claim skips it. Called by the scheduler through POST /api/internal/scheduled-releases/run.
 */
export async function runDueReleases(db: Db, store: MenuStore, now: Date = new Date(), run: RunOptions = {}): Promise<RunResult[]> {
  const due = await db
    .select({ id: scheduledReleases.id })
    .from(scheduledReleases)
    .where(and(eq(scheduledReleases.status, "scheduled"), lte(scheduledReleases.scheduledAt, now)))
    .orderBy(asc(scheduledReleases.scheduledAt));
  const out: RunResult[] = [];
  for (const { id } of due) {
    const [claimed] = await db
      .update(scheduledReleases)
      .set({ status: "running", ranAt: now })
      .where(and(eq(scheduledReleases.id, id), eq(scheduledReleases.status, "scheduled")))
      .returning();
    if (claimed) out.push(await activate(db, store, claimed, now, run));
  }
  return out;
}
