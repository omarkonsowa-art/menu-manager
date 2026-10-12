import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, desc, eq, inArray } from "drizzle-orm";
import { schema } from "@menu/db";
import { forgetNextRelease } from "../release-timer";
import { runDueRestocks } from "../restock";
import { branchTarget, can, demand, type Principal } from "../auth/access";
import { blockedBody, chosenBranches, planPublish, type BranchTarget, type PublishPlan } from "../approvals/plan";
import { runDueReleases } from "../scheduled-releases";
import { runDueDesignSchedules } from "../design-schedules";
import { audit } from "../audit";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";
import { newId } from "../ids";

const { scheduledReleases, users, branches } = schema;

/** How far ahead a release may be scheduled. */
const MAX_AHEAD_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * Scheduled releases (PRD section 10, permissions plan section 5 rule 5). Scheduling runs the same
 * checks as publishing now and locks the draft as it is; the runner publishes that locked copy at
 * the time, after checking permissions, the approval and the menu again.
 */
export function registerScheduledReleaseRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db, store } = deps;

  const parseAt = (at: unknown) => {
    const when = typeof at === "string" ? new Date(at) : null;
    if (!when || Number.isNaN(when.getTime())) throw new HTTPException(400, { message: "at must be a date and time" });
    if (when.getTime() <= Date.now()) throw new HTTPException(400, { message: "Pick a time in the future" });
    if (when.getTime() - Date.now() > MAX_AHEAD_MS) throw new HTTPException(400, { message: "Releases can be scheduled up to 90 days ahead" });
    return when;
  };

  const schedule = async (p: Principal, t: BranchTarget, plan: PublishPlan, at: Date) => {
    const row = {
      id: newId("srl"),
      organizationId: t.orgId,
      branchId: t.branchId,
      scheduledAt: at,
      source: plan.source,
      changeHash: plan.hash,
      approvalRequestId: plan.mode === "approved" ? plan.match.id : null,
      selfApproved: plan.mode === "self",
      scheduledBy: p.user.id,
    };
    await db.insert(scheduledReleases).values(row);
    await forgetNextRelease(store.kv);
    await audit(db, {
      ...actorOf(p),
      action: "scheduled_release.create",
      entity: "branch",
      entityId: t.branchId,
      after: { scheduledReleaseId: row.id, scheduledAt: at, changeHash: plan.hash, approvalRequestId: row.approvalRequestId, selfApproved: row.selfApproved },
    });
    const { source: _, ...shown } = row;
    return { ...shown, status: "scheduled" as const, changes: plan.changes };
  };

  /**
   * Publish the current draft at a later time: { at } (an ISO instant). Allowed when publishing it
   * now would be (nothing needs approval, an approval for exactly this draft, or self-approval);
   * otherwise the same 409 as publishing. Later edits stay in the draft and don't go out with it.
   */
  app.post("/branches/:branchId/schedule-publish", async (c) => {
    const p = merchant(c);
    const t = (await branchTarget(db, p, c.req.param("branchId"))) as BranchTarget;
    demand(p, "publish", t);
    const { at } = await c.req.json<{ at?: string }>().catch(() => ({}) as { at?: string });
    const when = parseAt(at);
    const plan = await planPublish(db, p, t);
    if (plan.mode === "problems") return c.json({ error: "Fix these before publishing", problems: plan.problems }, 409);
    if (plan.mode === "blocked") return c.json({ error: "These changes need approval before they can be published", ...blockedBody(plan) }, 409);
    if (!plan.changes.length) throw new HTTPException(400, { message: "Nothing to schedule. Guests already see this menu." });
    return c.json(await schedule(p, t, plan, when), 201);
  });

  /**
   * Schedule several branches of a brand for the same time: { at, branchIds? }. Every branch is
   * checked first; if any can't be scheduled, nothing is. Each branch then runs as its own release.
   */
  app.post("/brands/:brandId/schedule-publish", async (c) => {
    const p = merchant(c);
    const body = await c.req.json<{ at?: string; branchIds?: string[] }>().catch(() => ({}) as { at?: string; branchIds?: string[] });
    const chosen = await chosenBranches(db, p, c.req.param("brandId"), body.branchIds);
    const when = parseAt(body.at);
    const plans = [];
    for (const t of chosen) {
      demand(p, "publish", t);
      plans.push({ t, plan: await planPublish(db, p, t) });
    }
    const blocked = plans.filter(({ plan }) => plan.mode === "blocked" || plan.mode === "problems");
    if (blocked.length) {
      const names = new Map((await db.select({ id: branches.id, name: branches.nameEn }).from(branches).where(inArray(branches.id, blocked.map((b) => b.t.branchId)))).map((b) => [b.id, b.name]));
      return c.json(
        {
          error: "Some branches can't be scheduled yet. Nothing was scheduled.",
          blocked: blocked.map(({ t, plan }) => ({ branchId: t.branchId, name: names.get(t.branchId) ?? t.branchId, ...(plan.mode === "problems" ? { problems: plan.problems } : blockedBody(plan)) })),
        },
        409,
      );
    }
    const results = [];
    // Branches with nothing new are skipped rather than scheduled as empty releases.
    for (const { t, plan } of plans) results.push(plan.changes.length ? await schedule(p, t, plan, when) : { branchId: t.branchId, skipped: "Nothing to publish" });
    return c.json({ results }, 201);
  });

  /** Upcoming and past scheduled releases of a branch, newest time first (without the locked menu data). */
  app.get("/branches/:branchId/scheduled-releases", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "catalog.view", t);
    const rows = await db
      .select({ r: scheduledReleases, name: users.name, email: users.email })
      .from(scheduledReleases)
      .leftJoin(users, eq(users.id, scheduledReleases.scheduledBy))
      .where(eq(scheduledReleases.branchId, t.branchId))
      .orderBy(desc(scheduledReleases.scheduledAt))
      .limit(100);
    return c.json(
      rows.map(({ r: { source: _, ...r }, name, email }) => ({ ...r, scheduledByName: name || email || null, canCancel: r.status === "scheduled" && (r.scheduledBy === p.user.id || can(p, "publish", t)) })),
    );
  });

  /** Cancel a release that hasn't run yet. The person who scheduled it, or anyone who can publish the branch. */
  app.post("/scheduled-releases/:id/cancel", async (c) => {
    const p = merchant(c);
    const [r] = await db.select().from(scheduledReleases).where(and(eq(scheduledReleases.id, c.req.param("id")), eq(scheduledReleases.organizationId, p.user.organizationId!)));
    if (!r) throw new HTTPException(404, { message: "Scheduled release not found" });
    const t = await branchTarget(db, p, r.branchId);
    if (r.scheduledBy !== p.user.id) demand(p, "publish", t);
    // Conditional, so a release the runner has already picked up can't be cancelled under it.
    const [done] = await db
      .update(scheduledReleases)
      .set({ status: "cancelled", cancelledBy: p.user.id, reason: `Cancelled by ${p.user.name || p.user.email}` })
      .where(and(eq(scheduledReleases.id, r.id), eq(scheduledReleases.status, "scheduled")))
      .returning();
    if (!done) throw new HTTPException(409, { message: `This release is already ${r.status === "running" ? "going live" : r.status.replace("_", " ")}` });
    await audit(db, { ...actorOf(p), action: "scheduled_release.cancel", entity: "branch", entityId: r.branchId, after: { scheduledReleaseId: r.id, scheduledAt: r.scheduledAt } });
    const { source: _, ...shown } = done;
    return c.json(shown);
  });

  /**
   * The scheduler's entry point: publishes every due release once. Protected by a bearer token like
   * the analytics service's /internal/rollup; call it every minute.
   */
  app.post("/internal/scheduled-releases/run", async (c) => {
    if (!deps.internalToken || c.req.header("authorization") !== `Bearer ${deps.internalToken}`) return c.json({ error: "unauthorized" }, 401);
    const now = new Date();
    const results = await runDueReleases(db, store, now, { mailer: deps.mailer, appBaseUrl: deps.appBaseUrl });
    const restocked = await runDueRestocks(db, store, now);
    const designs = await runDueDesignSchedules(db, store, now);
    return c.json({ ran: results.length, results, restocked, designs });
  });
}
