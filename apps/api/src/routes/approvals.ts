import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { checkSource } from "@menu/core";
import { schema } from "@menu/db";
import { branchTarget, brandTarget, can, demand, loadGrants, reaches, type Principal, type Target } from "../auth/access";
import type { Capability } from "../auth/capabilities";
import { approvalHash, buildSource, categoriesOf, CHANGE_CATEGORIES, diffSources, type Change, type ChangeCategory } from "../approvals/changes";
import { APPROVE_CAP, DEFAULT_RULES, editorsSince, mayApprove, rulesFor } from "../approvals/policy";
import { approvalDecidedEmail, approvalRequestedEmail } from "../email/templates";
import { branchManagersOf, notify } from "../notify";
import { livePublication, publicationOf, publishBranch, rollbackBranch, rollbackSource, type PublishResult } from "../publish";
import { audit } from "../audit";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";
import { newId, sha256 } from "../ids";

const { approvalRequests, approvalPolicies, branches, brands, users, grants } = schema;

type BranchTarget = Required<Target>;

/** People who work on a branch's menu may ask for approval. */
const EDIT_CAPS: Capability[] = ["publish", "branch.price.edit", "price.edit", "catalog.edit", "branch.assign", "menu.arrange", "menu.edit", "menu.schedule", "promotion.edit", "import.run"];

/**
 * Approvals before publishing (permissions plan, section 5). Every publish compares the draft with
 * what guests see now, sorts the differences into categories, and checks each category's rule. An
 * approval is tied to a hash of the exact draft, so any later edit (other than sold-out changes,
 * which publish on their own) means it has to be approved again.
 */
export function registerApprovalRoutes(app: Hono<AppEnv>, deps: ApiDeps): { sweepStale: (orgId: string, actor: string | null) => Promise<void> } {
  const { db, store } = deps;

  /** What the draft would change on this branch, and what of that needs approval. */
  const pendingFor = async (t: BranchTarget) => {
    const source = await buildSource(db, t.branchId);
    if (!source) throw new HTTPException(404, { message: "Branch not found" });
    const live = await livePublication(db, t.branchId);
    const changes = diffSources(live?.source ?? null, source);
    const categories = categoriesOf(changes);
    const rules = await rulesFor(db, t);
    const needsApproval = categories.filter((c) => rules[c].required);
    // Problems block publishing and approval requests; warnings are only shown.
    const { problems, warnings } = checkSource(source);
    return { source, live, changes, categories, rules, needsApproval, problems, warnings, hash: await approvalHash(source) };
  };

  /**
   * What going back to an earlier publication would change on the live menu, and what of that
   * needs approval. Tied to the live and target publications: any publish in between changes it.
   */
  const rollbackPlan = async (t: BranchTarget, publicationId: string) => {
    const target = await publicationOf(db, t.branchId, publicationId);
    if (!target) throw new HTTPException(404, { message: "Version not found for this branch" });
    if (!target.source) throw new HTTPException(400, { message: "This version is too old to go back to" });
    const live = await livePublication(db, t.branchId);
    if (live?.id === target.id) throw new HTTPException(400, { message: "This version is already live" });
    const source = await rollbackSource(db, t.branchId, target.source);
    const changes = diffSources(live?.source ?? null, source);
    const categories = categoriesOf(changes);
    const rules = await rulesFor(db, t);
    const needsApproval = categories.filter((c) => rules[c].required);
    const hash = await sha256(`rollback:${live?.id ?? "none"}:${target.id}`);
    return { target: { id: target.id, createdAt: target.createdAt, source: target.source }, live, changes, categories, needsApproval, rules, hash };
  };

  const authorsOf = async (t: BranchTarget, live: { createdAt: Date } | null, also: string[] = []) => {
    const editors = await editorsSince(db, t, live?.createdAt ?? null);
    for (const a of also) editors.add(a);
    return editors;
  };

  const branchName = async (branchId: string) => {
    const [b] = await db.select({ en: branches.nameEn, brand: brands.nameEn }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(eq(branches.id, branchId));
    return b ? `${b.brand} · ${b.en}` : branchId;
  };

  /** The brand's branches this person reaches, or the chosen ones ({ branchIds } in the body); 404 if a chosen one isn't in the brand. */
  const brandBranches = async (p: Principal, brandId: string, c: Ctx): Promise<BranchTarget[]> => {
    const bt = await brandTarget(db, p, brandId);
    const body = await c.req.json<{ branchIds?: string[] }>().catch(() => ({}) as { branchIds?: string[] });
    const rows = await db.select({ id: branches.id }).from(branches).where(eq(branches.brandId, bt.brandId!)).orderBy(asc(branches.createdAt));
    if (body.branchIds !== undefined && (!Array.isArray(body.branchIds) || !body.branchIds.length)) throw new HTTPException(400, { message: "branchIds must be a non-empty list" });
    const ids = body.branchIds ? [...new Set(body.branchIds)] : rows.map((r) => r.id).filter((id) => reaches(p, { orgId: bt.orgId, brandId: bt.brandId!, branchId: id }));
    if (ids.some((id) => !rows.some((r) => r.id === id))) throw new HTTPException(404, { message: "Branch not found in this brand" });
    if (!ids.length) throw new HTTPException(400, { message: "No branches to work on" });
    return ids.map((branchId) => ({ orgId: bt.orgId, brandId: bt.brandId!, branchId }));
  };

  const nameOf = async (userId: string) => {
    const [u] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId));
    return u?.name || u?.email || "Someone";
  };

  /** Everyone in the organization who could approve these categories on this branch, except the authors (Owners included either way). */
  const approversFor = async (t: BranchTarget, categories: ChangeCategory[], authors: Set<string>, rules: Awaited<ReturnType<typeof rulesFor>>) => {
    const ids = [...new Set((await db.select({ userId: grants.userId }).from(grants).where(eq(grants.organizationId, t.orgId))).map((g) => g.userId))];
    if (!ids.length) return [];
    const people = await db.select().from(users).where(and(inArray(users.id, ids), eq(users.status, "active")));
    const out: (typeof people)[number][] = [];
    for (const user of people) {
      const p: Principal = { user, grants: await loadGrants(db, user.id) };
      if (mayApprove(p, t, categories, rules, authors).ok) out.push(user);
    }
    return out;
  };

  const requestPath = (id: string) => `/approvals/${id}`;
  const requestLink = (id: string) => `${deps.appBaseUrl}${requestPath(id)}`;

  type RequestRow = typeof approvalRequests.$inferSelect;

  /**
   * Mark requests whose draft (or live version, for rollbacks) changed as stale, and tell the
   * author and, for approved ones, the approver (plan section 8). The person whose action made them
   * stale isn't told about it.
   */
  const cancelStale = async (ids: string[], actor: string | null) => {
    if (!ids.length) return;
    const rows = await db
      .update(approvalRequests)
      .set({ status: "stale" })
      .where(and(inArray(approvalRequests.id, ids), inArray(approvalRequests.status, ["pending", "approved"])))
      .returning();
    for (const r of rows) {
      const place = await branchName(r.branchId);
      await notify(db, deps, {
        recipients: [r.requestedBy, ...(r.decidedBy ? [r.decidedBy] : [])],
        event: "approval.cancelled",
        organizationId: r.organizationId,
        title: `Approval for ${place} no longer applies`,
        body: r.kind === "rollback" ? "The branch was published since this was asked for, so going back needs approving again." : "The changes were edited after this was asked for, so they need approving again.",
        link: requestPath(r.id),
        branchId: r.branchId,
        entity: "approval_request",
        entityId: r.id,
        actor,
      });
    }
  };

  /** Hash a request would have now; when it differs from the request's, the request no longer applies. */
  const currentHash = async (r: RequestRow, publishHashes: Map<string, string>) => {
    if (r.kind === "rollback") return sha256(`rollback:${(await livePublication(db, r.branchId))?.id ?? "none"}:${r.targetPublicationId}`);
    let h = publishHashes.get(r.branchId);
    if (h === undefined) {
      const source = await buildSource(db, r.branchId);
      h = source ? await approvalHash(source) : "";
      publishHashes.set(r.branchId, h);
    }
    return h;
  };

  /**
   * Find the organization's open requests that a change just made stale. Run after every change a
   * merchant makes (app.ts), so "approval cancelled by a later edit" reaches people when it happens
   * rather than when someone next looks. Cheap when nothing is open.
   */
  const sweepStale = async (orgId: string, actor: string | null) => {
    const open = await db.select().from(approvalRequests).where(and(eq(approvalRequests.organizationId, orgId), inArray(approvalRequests.status, ["pending", "approved"])));
    if (!open.length) return;
    const hashes = new Map<string, string>();
    const stale: string[] = [];
    for (const r of open) if ((await currentHash(r, hashes)) !== r.changeHash) stale.push(r.id);
    await cancelStale(stale, actor);
  };

  /** Published: the author of the approved request and the branch managers of the branch (plan section 8). */
  const announcePublished = async (p: Principal, t: BranchTarget, result: PublishResult, opts: { requestedBy?: string; rollback?: boolean }) => {
    if (result.unchanged) return;
    const place = await branchName(t.branchId);
    await notify(db, deps, {
      recipients: [...(opts.requestedBy ? [opts.requestedBy] : []), ...(await branchManagersOf(db, t))],
      event: "release.published",
      organizationId: t.orgId,
      title: opts.rollback ? `${place} went back to an earlier version` : `Changes to ${place} are live`,
      body: `Published by ${p.user.name || p.user.email}.`,
      link: `/branches/${t.branchId}/history`,
      branchId: t.branchId,
      entity: "publication",
      entityId: result.publicationId,
      actor: p.user.id,
    });
  };

  /* ----- pending changes ----- */

  app.get("/branches/:branchId/changes", async (c) => {
    const p = merchant(c);
    const t = (await branchTarget(db, p, c.req.param("branchId"))) as BranchTarget;
    demand(p, "catalog.view", t);
    const { changes, categories, needsApproval, problems, warnings, hash, live } = await pendingFor(t);
    const [request] = await db
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.branchId, t.branchId), eq(approvalRequests.kind, "publish"), eq(approvalRequests.changeHash, hash), inArray(approvalRequests.status, ["pending", "approved"])))
      .orderBy(desc(approvalRequests.createdAt))
      .limit(1);
    return c.json({ livePublicationId: live?.id ?? null, changes, categories, needsApproval, problems, warnings, changeHash: hash, approvalRequest: request ?? null });
  });

  /**
   * How a publish of this branch's draft would go: straight through (nothing needs approval), on an
   * approval for exactly this draft, approved by the publisher themselves (Owners, or a rule that
   * allows it), or blocked. Nothing is published here.
   */
  const planPublish = async (p: Principal, t: BranchTarget) => {
    const pending = await pendingFor(t);
    if (pending.problems.length) return { ...pending, mode: "problems" as const };
    if (!pending.needsApproval.length) return { ...pending, mode: "direct" as const };
    const approved = await db
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.branchId, t.branchId), eq(approvalRequests.kind, "publish"), eq(approvalRequests.changeHash, pending.hash), eq(approvalRequests.status, "approved")));
    const match = approved.find((r) => pending.needsApproval.every((cat) => r.categories.includes(cat)));
    if (match) return { ...pending, mode: "approved" as const, match };
    const authors = await authorsOf(t, pending.live, [p.user.id]);
    if (mayApprove(p, t, pending.needsApproval, pending.rules, authors).ok) return { ...pending, mode: "self" as const };
    return { ...pending, mode: "blocked" as const };
  };

  const executePublish = async (p: Principal, t: BranchTarget, plan: Awaited<ReturnType<typeof planPublish>>) => {
    if (plan.mode === "direct") {
      const result = await publishBranch(db, store, t.branchId, actorOf(p), { source: plan.source });
      await announcePublished(p, t, result, {});
      return result;
    }
    if (plan.mode === "approved") {
      const result = await publishBranch(db, store, t.branchId, actorOf(p), { source: plan.source, approvalRequestId: plan.match.id });
      await db.update(approvalRequests).set({ status: "published" }).where(eq(approvalRequests.id, plan.match.id));
      await announcePublished(p, t, result, { requestedBy: plan.match.requestedBy });
      return { ...result, approvalRequestId: plan.match.id };
    }
    if (plan.mode === "self") {
      const result = await publishBranch(db, store, t.branchId, actorOf(p), { source: plan.source, selfApproved: true });
      await announcePublished(p, t, result, {});
      return { ...result, selfApproved: true };
    }
    throw new Error("A blocked publish, or one with problems, can't go out");
  };

  const blockedBody = (plan: Awaited<ReturnType<typeof planPublish>>) => ({
    needsApproval: plan.needsApproval,
    changes: plan.changes.filter((x) => plan.needsApproval.includes(x.category)),
    changeHash: plan.hash,
  });

  /**
   * Publish the branch draft. Goes straight through when nothing needs approval, when an approval
   * for exactly this draft exists, or when the publisher may approve it themselves (Owners, or a
   * rule that allows it). Otherwise answers 409 with what needs approval.
   */
  app.post("/branches/:branchId/publish", async (c) => {
    const p = merchant(c);
    const t = (await branchTarget(db, p, c.req.param("branchId"))) as BranchTarget;
    demand(p, "publish", t);
    const plan = await planPublish(p, t);
    if (plan.mode === "problems") return c.json({ error: "Fix these before publishing", problems: plan.problems }, 409);
    if (plan.mode === "blocked") return c.json({ error: "These changes need approval before they can be published", ...blockedBody(plan) }, 409);
    return c.json(await executePublish(p, t, plan));
  });

  /**
   * Publish several branches of a brand in one go (all of them unless branchIds is given), e.g. after
   * a master price change. Every branch is checked first: if any can't be published by this person,
   * nothing is published and the answer lists what each blocked branch needs.
   */
  app.post("/brands/:brandId/publish", async (c) => {
    const p = merchant(c);
    const chosen = await brandBranches(p, c.req.param("brandId"), c);
    const plans = [];
    for (const t of chosen) {
      demand(p, "publish", t);
      plans.push({ t, plan: await planPublish(p, t) });
    }
    const blocked = plans.filter(({ plan }) => plan.mode === "blocked" || plan.mode === "problems");
    if (blocked.length) {
      return c.json(
        {
          error: "Some branches can't be published yet. Nothing was published.",
          blocked: await Promise.all(
            blocked.map(async ({ t, plan }) => ({
              branchId: t.branchId,
              name: await branchName(t.branchId),
              ...(plan.mode === "problems" ? { problems: plan.problems } : blockedBody(plan)),
            })),
          ),
        },
        409,
      );
    }
    const results = [];
    for (const { t, plan } of plans) results.push({ branchId: t.branchId, ...(await executePublish(p, t, plan)) });
    return c.json({ results });
  });

  /* ----- approval requests ----- */

  /** Approval requested: everyone who could approve it on that branch (plan section 8), with the existing email. */
  const announceRequest = async (p: Principal, t: BranchTarget, row: { id: string; changes: unknown; note: string }, approverIds: string[]) => {
    const [requester, branch] = [p.user.name || p.user.email, await branchName(t.branchId)];
    const texts = (row.changes as Change[]).map((x) => x.text);
    await notify(db, deps, {
      recipients: approverIds,
      event: "approval.requested",
      organizationId: t.orgId,
      title: `${requester} asked you to approve changes to ${branch}`,
      body: [...texts.slice(0, 5), ...(texts.length > 5 ? [`… and ${texts.length - 5} more`] : []), ...(row.note ? [`Note: ${row.note}`] : [])].join("\n"),
      link: requestPath(row.id),
      branchId: t.branchId,
      entity: "approval_request",
      entityId: row.id,
      actor: p.user.id,
      email: (u) => approvalRequestedEmail({ to: u.email, requesterName: requester, branchName: branch, changes: texts, note: row.note, link: requestLink(row.id) }),
    });
  };

  /** Ask for approval of this branch's draft; returns the open request for it if there already is one. */
  const requestApproval = async (p: Principal, t: BranchTarget, note: string) => {
    if (!EDIT_CAPS.some((cap) => can(p, cap, t))) demand(p, "publish", t);
    const { live, changes, needsApproval, problems, hash, rules } = await pendingFor(t);
    if (problems.length) throw new HTTPException(400, { message: `Fix these before asking for approval: ${problems.join(" ")}` });
    if (!needsApproval.length) return null;

    // Earlier requests for a different draft can never be used now.
    const outdated = await db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(and(eq(approvalRequests.branchId, t.branchId), eq(approvalRequests.kind, "publish"), ne(approvalRequests.changeHash, hash), inArray(approvalRequests.status, ["pending", "approved"])));
    await cancelStale(outdated.map((r) => r.id), p.user.id);
    const [existing] = await db
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.branchId, t.branchId), eq(approvalRequests.kind, "publish"), eq(approvalRequests.changeHash, hash), inArray(approvalRequests.status, ["pending", "approved"])));
    if (existing) return { request: existing, created: false };

    const row = {
      id: newId("apr"),
      organizationId: t.orgId,
      branchId: t.branchId,
      changeHash: hash,
      categories: needsApproval,
      changes: changes.filter((x) => needsApproval.includes(x.category)),
      note: note.slice(0, 1000),
      requestedBy: p.user.id,
    };
    await db.insert(approvalRequests).values(row);
    await audit(db, { ...actorOf(p), action: "approval.request", entity: "branch", entityId: t.branchId, after: { approvalRequestId: row.id, categories: needsApproval, changeHash: hash } });

    const authors = await authorsOf(t, live, [p.user.id]);
    const approvers = await approversFor(t, needsApproval, authors, rules);
    await announceRequest(p, t, row, approvers.map((a) => a.id));
    return { request: { ...row, status: "pending" as const, notified: approvers.length }, created: true };
  };

  app.post("/branches/:branchId/approval-requests", async (c) => {
    const p = merchant(c);
    const t = (await branchTarget(db, p, c.req.param("branchId"))) as BranchTarget;
    const { note } = await c.req.json<{ note?: string }>().catch(() => ({ note: "" }));
    const r = await requestApproval(p, t, note ?? "");
    if (!r) throw new HTTPException(400, { message: "Nothing here needs approval. Publish it directly." });
    return c.json(r.request, r.created ? 201 : 200);
  });

  /** Ask for approval on several branches of a brand at once: one request per branch that needs one. */
  app.post("/brands/:brandId/approval-requests", async (c) => {
    const p = merchant(c);
    const chosen = await brandBranches(p, c.req.param("brandId"), c);
    const { note } = await c.req.json<{ note?: string }>().catch(() => ({ note: "" }));
    const out = [];
    for (const t of chosen) {
      try {
        const r = await requestApproval(p, t, note ?? "");
        out.push({ branchId: t.branchId, request: r?.request ?? null });
      } catch (e) {
        // One branch that can't be asked for (problems to fix, no access) doesn't stop the others.
        if (!(e instanceof HTTPException)) throw e;
        out.push({ branchId: t.branchId, request: null, error: e.message });
      }
    }
    return c.json({ results: out });
  });

  /* ----- going back to an earlier version ----- */

  /** What going back to a version would change, and what of that needs approval. */
  app.get("/branches/:branchId/rollback/:publicationId", async (c) => {
    const p = merchant(c);
    const t = (await branchTarget(db, p, c.req.param("branchId"))) as BranchTarget;
    demand(p, "catalog.view", t);
    const plan = await rollbackPlan(t, c.req.param("publicationId"));
    const [request] = await db
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.branchId, t.branchId), eq(approvalRequests.kind, "rollback"), eq(approvalRequests.changeHash, plan.hash), inArray(approvalRequests.status, ["pending", "approved"])))
      .orderBy(desc(approvalRequests.createdAt))
      .limit(1);
    return c.json({ publicationId: plan.target.id, livePublicationId: plan.live?.id ?? null, changes: plan.changes, categories: plan.categories, needsApproval: plan.needsApproval, approvalRequest: request ?? null });
  });

  /**
   * Go back to an earlier version: { publicationId, restoreDraft?: true }. Goes straight through when
   * nothing it changes needs approval, when an approval for exactly this rollback exists, or when the
   * person may approve it themselves (Owners, or a rule that allows it). Otherwise answers 409.
   */
  app.post("/branches/:branchId/rollback", async (c) => {
    const p = merchant(c);
    const t = (await branchTarget(db, p, c.req.param("branchId"))) as BranchTarget;
    demand(p, "menu.rollback", t);
    const body = await c.req.json<{ publicationId?: string; restoreDraft?: boolean }>().catch(() => ({}) as { publicationId?: string; restoreDraft?: boolean });
    if (!body.publicationId) throw new HTTPException(400, { message: "publicationId is required" });
    const plan = await rollbackPlan(t, body.publicationId);
    const go = async (opts: { approvalRequestId?: string; selfApproved?: boolean; requestedBy?: string }) => {
      const { requestedBy, ...rest } = opts;
      const result = await rollbackBranch(db, store, t.branchId, plan.target, actorOf(p), { restoreDraft: body.restoreDraft ?? true, ...rest });
      await announcePublished(p, t, result, { requestedBy, rollback: true });
      return result;
    };
    if (!plan.needsApproval.length) return c.json(await go({}));
    const [match] = await db
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.branchId, t.branchId), eq(approvalRequests.kind, "rollback"), eq(approvalRequests.changeHash, plan.hash), eq(approvalRequests.status, "approved")));
    if (match && plan.needsApproval.every((cat) => (match.categories as string[]).includes(cat))) {
      const result = await go({ approvalRequestId: match.id, requestedBy: match.requestedBy });
      await db.update(approvalRequests).set({ status: "published" }).where(eq(approvalRequests.id, match.id));
      return c.json({ ...result, approvalRequestId: match.id });
    }
    if (mayApprove(p, t, plan.needsApproval, plan.rules, new Set([p.user.id])).ok) return c.json({ ...(await go({ selfApproved: true })), selfApproved: true });
    return c.json({ error: "Going back to this version needs approval", needsApproval: plan.needsApproval, changes: plan.changes.filter((x) => plan.needsApproval.includes(x.category)) }, 409);
  });

  /** Ask for approval to go back to a version: { publicationId, note? }. */
  app.post("/branches/:branchId/rollback-requests", async (c) => {
    const p = merchant(c);
    const t = (await branchTarget(db, p, c.req.param("branchId"))) as BranchTarget;
    demand(p, "menu.rollback", t);
    const body = await c.req.json<{ publicationId?: string; note?: string }>().catch(() => ({}) as { publicationId?: string; note?: string });
    if (!body.publicationId) throw new HTTPException(400, { message: "publicationId is required" });
    const plan = await rollbackPlan(t, body.publicationId);
    if (!plan.needsApproval.length) throw new HTTPException(400, { message: "Nothing here needs approval. Go back to it directly." });
    const outdated = await db
      .select({ id: approvalRequests.id })
      .from(approvalRequests)
      .where(and(eq(approvalRequests.branchId, t.branchId), eq(approvalRequests.kind, "rollback"), ne(approvalRequests.changeHash, plan.hash), inArray(approvalRequests.status, ["pending", "approved"])));
    await cancelStale(outdated.map((r) => r.id), p.user.id);
    const [existing] = await db
      .select()
      .from(approvalRequests)
      .where(and(eq(approvalRequests.branchId, t.branchId), eq(approvalRequests.kind, "rollback"), eq(approvalRequests.changeHash, plan.hash), inArray(approvalRequests.status, ["pending", "approved"])));
    if (existing) return c.json(existing);

    const when = plan.target.createdAt.toISOString().slice(0, 16).replace("T", " ");
    const row = {
      id: newId("apr"),
      organizationId: t.orgId,
      branchId: t.branchId,
      kind: "rollback" as const,
      targetPublicationId: plan.target.id,
      changeHash: plan.hash,
      categories: plan.needsApproval,
      changes: [
        { category: plan.needsApproval[0]!, text: `Go back to the menu published ${when} UTC` },
        ...plan.changes.filter((x) => plan.needsApproval.includes(x.category)),
      ],
      note: (body.note ?? "").slice(0, 1000),
      requestedBy: p.user.id,
    };
    await db.insert(approvalRequests).values(row);
    await audit(db, { ...actorOf(p), action: "approval.request", entity: "branch", entityId: t.branchId, after: { approvalRequestId: row.id, kind: "rollback", targetPublicationId: plan.target.id, categories: plan.needsApproval } });
    const approvers = await approversFor(t, plan.needsApproval, new Set([p.user.id]), plan.rules);
    await announceRequest(p, t, row, approvers.map((a) => a.id));
    return c.json({ ...row, status: "pending", notified: approvers.length }, 201);
  });

  /** Requests you could decide, plus your own. ?status=pending (default), approved, rejected, stale, published or all. */
  app.get("/approval-requests", async (c) => {
    const p = merchant(c);
    const status = c.req.query("status") ?? "pending";
    const rows = await db
      .select({ req: approvalRequests, brandId: branches.brandId })
      .from(approvalRequests)
      .innerJoin(branches, eq(branches.id, approvalRequests.branchId))
      .where(and(eq(approvalRequests.organizationId, p.user.organizationId!), ...(status === "all" ? [] : [eq(approvalRequests.status, status as "pending")])))
      .orderBy(desc(approvalRequests.createdAt))
      .limit(200);
    return c.json(
      rows
        .filter(({ req, brandId }) => {
          const t = { orgId: req.organizationId, brandId, branchId: req.branchId };
          return req.requestedBy === p.user.id || (req.categories as ChangeCategory[]).every((cat) => can(p, APPROVE_CAP[cat], t));
        })
        .map(({ req }) => req),
    );
  });

  const decideOne = async (p: Principal, id: string, approve: boolean, reason: string) => {
    const [req] = await db.select().from(approvalRequests).where(and(eq(approvalRequests.id, id), eq(approvalRequests.organizationId, p.user.organizationId!)));
    if (!req) throw new HTTPException(404, { message: "Approval request not found" });
    if (req.status === "stale") {
      throw new HTTPException(409, { message: req.kind === "rollback" ? "The branch was published after this request was made. Ask for approval again." : "The changes were edited after this request was made. Ask for approval again." });
    }
    if (req.status !== "pending") throw new HTTPException(409, { message: `This request is already ${req.status}` });
    const t = (await branchTarget(db, p, req.branchId)) as BranchTarget;
    let rules: Awaited<ReturnType<typeof rulesFor>>;
    let authors: Set<string>;
    if (req.kind === "rollback") {
      // The person asking to go back is the author; the version itself was approved when it was published.
      const plan = await rollbackPlan(t, req.targetPublicationId!);
      if (plan.hash !== req.changeHash) {
        await cancelStale([req.id], null);
        throw new HTTPException(409, { message: "The branch was published after this request was made. Ask for approval again." });
      }
      rules = plan.rules;
      authors = new Set([req.requestedBy]);
    } else {
      const pending = await pendingFor(t);
      if (pending.hash !== req.changeHash) {
        await cancelStale([req.id], null);
        throw new HTTPException(409, { message: "The changes were edited after this request was made. Ask for approval again." });
      }
      rules = pending.rules;
      authors = await authorsOf(t, pending.live, [req.requestedBy]);
    }
    const check = mayApprove(p, t, req.categories as ChangeCategory[], rules, authors);
    if (!check.ok) throw new HTTPException(403, { message: check.reason });

    const set = { status: approve ? ("approved" as const) : ("rejected" as const), decidedBy: p.user.id, decidedAt: new Date(), reason: (reason ?? "").slice(0, 1000) };
    await db.update(approvalRequests).set(set).where(eq(approvalRequests.id, req.id));
    await audit(db, {
      ...actorOf(p),
      action: approve ? "approval.approve" : "approval.reject",
      entity: "branch",
      entityId: req.branchId,
      after: { approvalRequestId: req.id, changeHash: req.changeHash, selfApproved: authors.has(p.user.id), reason: set.reason },
    });
    const [decider, branch] = [await nameOf(p.user.id), await branchName(req.branchId)];
    await notify(db, deps, {
      recipients: [req.requestedBy],
      event: "approval.decided",
      organizationId: req.organizationId,
      title: approve ? `${decider} approved your changes to ${branch}` : `${decider} did not approve your changes to ${branch}`,
      body: approve ? "They can be published now." : set.reason ? `Reason: ${set.reason}` : "",
      link: requestPath(req.id),
      branchId: req.branchId,
      entity: "approval_request",
      entityId: req.id,
      actor: p.user.id,
      email: (u) => approvalDecidedEmail({ to: u.email, deciderName: decider, branchName: branch, approved: approve, reason: set.reason, link: requestLink(req.id) }),
    });
    return { ...req, ...set };
  };

  const decide = (approve: boolean) => async (c: Ctx) => {
    const p = merchant(c);
    const { reason } = await c.req.json<{ reason?: string }>().catch(() => ({ reason: "" }));
    return c.json(await decideOne(p, c.req.param("id")!, approve, reason ?? ""));
  };

  /**
   * Approve or reject several requests at once: { ids, approve, reason? }. Each is decided on its
   * own; the answer says which went through and why the others didn't.
   */
  app.post("/approval-requests/decide", async (c) => {
    const p = merchant(c);
    const b = await c.req.json<{ ids?: string[]; approve?: boolean; reason?: string }>();
    if (!Array.isArray(b.ids) || !b.ids.length || typeof b.approve !== "boolean") throw new HTTPException(400, { message: "Send ids (a list) and approve (true or false)" });
    const results = [];
    for (const id of [...new Set(b.ids)]) {
      try {
        const r = await decideOne(p, id, b.approve, b.reason ?? "");
        results.push({ id, ok: true, status: r.status });
      } catch (e) {
        if (!(e instanceof HTTPException)) throw e;
        results.push({ id, ok: false, error: e.message });
      }
    }
    return c.json({ results });
  });

  app.post("/approval-requests/:id/approve", decide(true));
  app.post("/approval-requests/:id/reject", decide(false));

  /* ----- approval rules (Owners) ----- */

  app.get("/team/approval-rules", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    demand(p, "roles.manage", { orgId });
    const rows = await db.select().from(approvalPolicies).where(eq(approvalPolicies.organizationId, orgId));
    return c.json({ categories: CHANGE_CATEGORIES, defaults: DEFAULT_RULES, rules: rows });
  });

  /** Set one category's rule for the organization, a brand or a branch (e.g. switch branch price approval off for one branch). */
  app.put("/team/approval-rules", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    demand(p, "roles.manage", { orgId });
    const b = await c.req.json<{ category?: string; scopeType?: "organization" | "brand" | "branch"; scopeId?: string; required?: boolean; allowSelfApproval?: boolean }>();
    if (!CHANGE_CATEGORIES.includes(b.category as ChangeCategory)) throw new HTTPException(400, { message: `category must be one of ${CHANGE_CATEGORIES.join(", ")}` });
    if (typeof b.required !== "boolean") throw new HTTPException(400, { message: "required must be true or false" });
    const scopeType = b.scopeType ?? "organization";
    const scopeId = scopeType === "organization" ? orgId : b.scopeId ?? "";
    if (scopeType === "brand") {
      const [x] = await db.select().from(brands).where(and(eq(brands.id, scopeId), eq(brands.organizationId, orgId)));
      if (!x) throw new HTTPException(404, { message: "Brand not found" });
    } else if (scopeType === "branch") {
      await branchTarget(db, p, scopeId);
    } else if (scopeType !== "organization") {
      throw new HTTPException(400, { message: "scopeType must be organization, brand or branch" });
    }
    const values = { organizationId: orgId, category: b.category!, scopeType, scopeId, required: b.required, allowSelfApproval: !!b.allowSelfApproval, updatedBy: p.user.id, updatedAt: new Date() };
    const [row] = await db
      .insert(approvalPolicies)
      .values({ id: newId("apl"), ...values })
      .onConflictDoUpdate({ target: [approvalPolicies.organizationId, approvalPolicies.category, approvalPolicies.scopeType, approvalPolicies.scopeId], set: values })
      .returning();
    await audit(db, { ...actorOf(p), action: "approval_rule.set", entity: "approval_rule", entityId: row!.id, after: values });
    return c.json(row);
  });

  /** Remove a rule so the broader one (or the default) applies again. */
  app.delete("/team/approval-rules/:id", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    demand(p, "roles.manage", { orgId });
    const removed = await db.delete(approvalPolicies).where(and(eq(approvalPolicies.id, c.req.param("id")), eq(approvalPolicies.organizationId, orgId))).returning();
    if (!removed.length) throw new HTTPException(404, { message: "Rule not found" });
    await audit(db, { ...actorOf(p), action: "approval_rule.remove", entity: "approval_rule", entityId: removed[0]!.id, before: removed[0] });
    return c.json({ ok: true });
  });

  return { sweepStale };
}
