import { HTTPException } from "hono/http-exception";
import { and, asc, eq } from "drizzle-orm";
import { checkSource } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { brandTarget, reaches, type Principal, type Target } from "../auth/access";
import { livePublication, publishBranch } from "../publish";
import { actorOf } from "../env";
import type { MenuStore } from "../store";
import { approvalHash, buildSource, categoriesOf, diffSources, type MenuSource } from "./changes";
import { editorsSince, mayApprove, rulesFor } from "./policy";

const { approvalRequests, branches } = schema;

export type BranchTarget = Required<Target>;

/**
 * What publishing this source (the branch draft unless given, e.g. a scheduled release's locked
 * copy) would change on the live menu, and what of that needs approval.
 */
export async function pendingFor(db: Db, t: BranchTarget, given?: MenuSource) {
  const source = given ?? (await buildSource(db, t.branchId));
  if (!source) throw new HTTPException(404, { message: "Branch not found" });
  const live = await livePublication(db, t.branchId);
  const changes = diffSources(live?.source ?? null, source);
  const categories = categoriesOf(changes);
  const rules = await rulesFor(db, t);
  const needsApproval = categories.filter((c) => rules[c].required);
  // Problems block publishing and approval requests; warnings are only shown.
  const { problems, warnings } = checkSource(source);
  return { source, live, changes, categories, rules, needsApproval, problems, warnings, hash: await approvalHash(source) };
}

/** People who edited the branch since it was last published, plus anyone named (they count as authors). */
export async function authorsOf(db: Db, t: BranchTarget, live: { createdAt: Date } | null, also: string[] = []) {
  const editors = await editorsSince(db, t, live?.createdAt ?? null);
  for (const a of also) editors.add(a);
  return editors;
}

/**
 * How a publish of this branch's draft (or the given source) would go: straight through (nothing
 * needs approval), on an approval for exactly this content, approved by the publisher themselves
 * (Owners, or a rule that allows it), or blocked. Nothing is published here.
 */
export async function planPublish(db: Db, p: Principal, t: BranchTarget, source?: MenuSource) {
  const pending = await pendingFor(db, t, source);
  if (pending.problems.length) return { ...pending, mode: "problems" as const };
  if (!pending.needsApproval.length) return { ...pending, mode: "direct" as const };
  const approved = await db
    .select()
    .from(approvalRequests)
    .where(and(eq(approvalRequests.branchId, t.branchId), eq(approvalRequests.kind, "publish"), eq(approvalRequests.changeHash, pending.hash), eq(approvalRequests.status, "approved")));
  const match = approved.find((r) => pending.needsApproval.every((cat) => r.categories.includes(cat)));
  if (match) return { ...pending, mode: "approved" as const, match };
  const authors = await authorsOf(db, t, pending.live, [p.user.id]);
  if (mayApprove(p, t, pending.needsApproval, pending.rules, authors).ok) return { ...pending, mode: "self" as const };
  return { ...pending, mode: "blocked" as const };
}

export type PublishPlan = Awaited<ReturnType<typeof planPublish>>;

export async function executePublish(db: Db, store: MenuStore, p: Principal, t: BranchTarget, plan: PublishPlan) {
  if (plan.mode === "direct") return publishBranch(db, store, t.branchId, actorOf(p), { source: plan.source });
  if (plan.mode === "approved") {
    const result = await publishBranch(db, store, t.branchId, actorOf(p), { source: plan.source, approvalRequestId: plan.match.id });
    await db.update(approvalRequests).set({ status: "published" }).where(eq(approvalRequests.id, plan.match.id));
    return { ...result, approvalRequestId: plan.match.id };
  }
  if (plan.mode === "self") return { ...(await publishBranch(db, store, t.branchId, actorOf(p), { source: plan.source, selfApproved: true })), selfApproved: true };
  throw new Error("A blocked publish, or one with problems, can't go out");
}

/** The 409 body for a blocked plan: what needs approval and why. */
export const blockedBody = (plan: PublishPlan) => ({
  needsApproval: plan.needsApproval,
  changes: plan.changes.filter((x) => plan.needsApproval.includes(x.category)),
  changeHash: plan.hash,
});

/** The brand's branches this person reaches, or the chosen ones; 404 if a chosen one isn't in the brand. */
export async function chosenBranches(db: Db, p: Principal, brandId: string, branchIds?: unknown): Promise<BranchTarget[]> {
  const bt = await brandTarget(db, p, brandId);
  const rows = await db.select({ id: branches.id }).from(branches).where(eq(branches.brandId, bt.brandId!)).orderBy(asc(branches.createdAt));
  if (branchIds !== undefined && (!Array.isArray(branchIds) || !branchIds.length)) throw new HTTPException(400, { message: "branchIds must be a non-empty list" });
  const ids = branchIds ? [...new Set(branchIds as string[])] : rows.map((r) => r.id).filter((id) => reaches(p, { orgId: bt.orgId, brandId: bt.brandId!, branchId: id }));
  if (ids.some((id) => !rows.some((r) => r.id === id))) throw new HTTPException(404, { message: "Branch not found in this brand" });
  if (!ids.length) throw new HTTPException(400, { message: "No branches to work on" });
  return ids.map((branchId) => ({ orgId: bt.orgId, brandId: bt.brandId!, branchId }));
}
