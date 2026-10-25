import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Actor } from "@crumb/core";
import { EXCEPTION_CATEGORIES, SEVERITIES, exceptionTransition, resolutionsFor, severityOf, type ExceptionAction, type ExceptionCategory, type Severity } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";
import { driverBranchId, getDriver, getRun, runBranchIds, taskBranchId } from "./dispatch";

const { branches, brands, dispatchAssignments, dispatchExceptions } = schema;

/*
 * Crumb Dispatch delivery exceptions (PRD sections 34-38): structured records a driver or
 * dispatcher opens against an order, a driver or a branch, that stay on the board until resolved.
 */

const fail = (status: 400 | 404 | 409, message: string) => Object.assign(new Error(message), { status });

export interface ExceptionInput {
  category: ExceptionCategory;
  deliveryTaskId?: string;
  runId?: string;
  driverId?: string;
  branchId?: string;
  severity?: Severity;
  details?: string;
}

/** What an exception is about, filled in from whatever the reporter named: a task gives its run and driver, a run its driver. */
export async function exceptionSubject(db: Db, organizationId: string, input: ExceptionInput) {
  const subject = EXCEPTION_CATEGORIES[input.category].subject;
  let { deliveryTaskId = null, runId = null, driverId = null, branchId = null } = input;
  if (deliveryTaskId) {
    branchId = await taskBranchId(db, organizationId, deliveryTaskId);
    if (!runId) {
      const [a] = await db
        .select({ runId: dispatchAssignments.runId, driverId: dispatchAssignments.driverId })
        .from(dispatchAssignments)
        .where(and(eq(dispatchAssignments.deliveryTaskId, deliveryTaskId), inArray(dispatchAssignments.state, ["soft", "locked", "active"])));
      runId = a?.runId ?? null;
      driverId ??= a?.driverId ?? null;
    }
  }
  if (runId) {
    const { run } = await getRun(db, organizationId, runId);
    driverId ??= run.driverId;
    branchId ??= (await runBranchIds(db, organizationId, runId))[0] ?? null;
  }
  if (driverId) {
    await getDriver(db, organizationId, driverId);
    branchId ??= await driverBranchId(db, organizationId, driverId);
  }
  if (subject === "task" && !deliveryTaskId) throw fail(400, "This kind of exception needs the order (deliveryTaskId)");
  if (subject === "driver" && !driverId) throw fail(400, "This kind of exception needs the driver (driverId)");
  if (!branchId) throw fail(400, "Say which branch this is at (branchId)");
  if (!deliveryTaskId && !driverId && !runId) {
    const [b] = await db.select({ id: branches.id }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(and(eq(branches.id, branchId), eq(brands.organizationId, organizationId)));
    if (!b) throw fail(404, "Branch not found in this organization");
  }
  return { deliveryTaskId, runId, driverId, branchId };
}

type Subject = Awaited<ReturnType<typeof exceptionSubject>>;

/**
 * Opens an exception, or returns the one already open for the same category and subject, so a
 * driver tapping twice doesn't put two on the board.
 */
export async function openException(db: Db, organizationId: string, input: ExceptionInput, subject: Subject, actor: Actor) {
  const def = EXCEPTION_CATEGORIES[input.category];
  const same = def.subject === "task" ? eq(dispatchExceptions.deliveryTaskId, subject.deliveryTaskId!) : def.subject === "driver" ? eq(dispatchExceptions.driverId, subject.driverId!) : eq(dispatchExceptions.branchId, subject.branchId);
  const [existing] = await db
    .select()
    .from(dispatchExceptions)
    .where(and(eq(dispatchExceptions.organizationId, organizationId), eq(dispatchExceptions.category, input.category), inArray(dispatchExceptions.state, ["open", "acknowledged"]), same));
  if (existing) return { exception: existing, existing: true };
  const [created] = await db
    .insert(dispatchExceptions)
    .values({ organizationId, ...subject, category: input.category, severity: severityOf(input.category, input.severity), details: input.details ?? null, recommendedAction: def.recommended, openedBy: actor.id })
    .returning();
  return { exception: created!, existing: false };
}

export async function getException(db: Db, organizationId: string, id: number) {
  const [e] = await db.select().from(dispatchExceptions).where(and(eq(dispatchExceptions.id, id), eq(dispatchExceptions.organizationId, organizationId)));
  if (!e) throw fail(404, "Exception not found");
  return { ...e, resolutions: resolutionsFor(e.category as ExceptionCategory) };
}

/** A branch's exceptions, most severe and oldest first. Resolved ones only when asked for. */
export async function branchExceptions(db: Db, organizationId: string, branchId: string, includeResolved = false) {
  const rows = await db
    .select()
    .from(dispatchExceptions)
    .where(and(eq(dispatchExceptions.organizationId, organizationId), eq(dispatchExceptions.branchId, branchId), ...(includeResolved ? [] : [inArray(dispatchExceptions.state, ["open", "acknowledged"])])))
    .orderBy(desc(dispatchExceptions.openedAt));
  const rank = (s: string) => SEVERITIES.indexOf(s as Severity);
  return rows.sort((a, b) => Number(a.state === "resolved") - Number(b.state === "resolved") || rank(b.severity) - rank(a.severity) || a.openedAt.getTime() - b.openedAt.getTime());
}

/** Acknowledges or resolves an exception, if nobody changed it since `expectedVersion`. Resolving says how. */
export async function exceptionAction(db: Db, organizationId: string, id: number, action: ExceptionAction, expectedVersion: number, actor: Actor, resolve: { resolution?: string; note?: string } = {}) {
  const e = await getException(db, organizationId, id);
  const next = exceptionTransition(e.state, action);
  if (!next) throw fail(409, `exception: ${action} isn't allowed from ${e.state}`);
  const now = new Date();
  const set: Partial<typeof dispatchExceptions.$inferInsert> = { state: next };
  if (action === "ACKNOWLEDGE") Object.assign(set, { acknowledgedBy: actor.id, acknowledgedAt: now });
  if (action === "RESOLVE") {
    if (!resolve.resolution || !e.resolutions.includes(resolve.resolution)) throw fail(400, `resolution must be one of ${e.resolutions.join(", ")}`);
    if (resolve.resolution === "other" && !resolve.note) throw fail(400, "Say how it was resolved");
    Object.assign(set, { resolution: resolve.resolution, resolutionNote: resolve.note ?? null, resolvedBy: actor.id, resolvedAt: now });
  }
  const done = await db
    .update(dispatchExceptions)
    .set({ ...set, version: sql`${dispatchExceptions.version} + 1` })
    .where(and(eq(dispatchExceptions.id, id), eq(dispatchExceptions.version, expectedVersion)))
    .returning();
  if (!done.length) throw fail(409, "Someone else changed this exception first. Refresh and try again.");
  return done[0]!;
}
