import { and, desc, eq, gte } from "drizzle-orm";
import { makeEvent } from "@crumb/core";
import { FEEDBACK_COMMENT_MAX, FEEDBACK_RATINGS, feedbackAskAt, feedbackReasons, type FeedbackRating } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";
import { recordEvents } from "./events";
import { settingValues } from "./dispatch-fleet";

const { branches, coreOrders, dispatchAssignments, dispatchDeliveryTasks, dispatchFeedback, dispatchRuns } = schema;
const fail = (status: 400 | 409, message: string) => Object.assign(new Error(message), { status });

type Task = typeof dispatchDeliveryTasks.$inferSelect;
const MIN = 60_000;
const minutesBetween = (a: Date | null, b: Date | null) => (a && b ? Math.round((b.getTime() - a.getTime()) / MIN) : null);

/*
 * "How was your order?" after delivery (Customer PRD sections 47 to 53). The tracking page is only
 * the entry point: each answer is handed to Crumb Care as a FEEDBACK_SUBMITTED event carrying the
 * delivery's context, so a complaint arrives actionable. Care owns cases and escalation.
 */

/** What the tracking page shows: when to ask, and the answer once given. */
export async function feedbackPrompt(db: Db, task: Task, enabled: boolean, delayMinutes: number): Promise<{ askAt: string | null; given: FeedbackRating | null }> {
  const [given] = await db.select({ rating: dispatchFeedback.rating }).from(dispatchFeedback).where(eq(dispatchFeedback.deliveryTaskId, task.id));
  if (given) return { askAt: null, given: given.rating };
  const askAt = enabled ? feedbackAskAt(task.deliveryState, task.deliveredAt, delayMinutes) : null;
  return { askAt: askAt?.toISOString() ?? null, given: null };
}

/** Saves the customer's answer, once per order, and hands it to Crumb Care with the delivery's context. */
export async function customerFeedback(db: Db, task: Task, body: { rating?: unknown; reasons?: unknown; comment?: unknown }): Promise<void> {
  if (!(FEEDBACK_RATINGS as readonly unknown[]).includes(body.rating)) throw fail(400, "rating must be great, okay or not_good");
  const rating = body.rating as FeedbackRating;
  const reasons = feedbackReasons(rating, body.reasons);
  const comment = rating !== "great" && typeof body.comment === "string" && body.comment.trim() ? body.comment.trim().slice(0, FEEDBACK_COMMENT_MAX) : null;
  if (!(await settingValues(db, task.organizationId, task.branchId))["dispatch.track_feedback"]) throw fail(409, "Feedback isn't collected here");
  if (task.deliveryState !== "delivered") throw fail(409, "You can tell us how it was once your order is delivered");

  const [order] = await db.select({ placedAt: coreOrders.placedAt, brandId: branches.brandId }).from(coreOrders).innerJoin(branches, eq(branches.id, coreOrders.branchId)).where(eq(coreOrders.id, task.orderId));
  const [run] = await db
    .select({ runId: dispatchRuns.id, driverId: dispatchRuns.driverId })
    .from(dispatchAssignments)
    .innerJoin(dispatchRuns, eq(dispatchRuns.id, dispatchAssignments.runId))
    .where(and(eq(dispatchAssignments.deliveryTaskId, task.id), eq(dispatchAssignments.state, "completed")))
    .orderBy(desc(dispatchAssignments.updatedAt))
    .limit(1);

  await db.transaction(async (tx) => {
    const saved = await tx.insert(dispatchFeedback).values({ deliveryTaskId: task.id, organizationId: task.organizationId, branchId: task.branchId, rating, reasons, comment }).onConflictDoNothing().returning();
    if (!saved.length) throw fail(409, "Thanks, we already have your feedback for this order");
    // Section 52: what Care needs to act on a complaint without asking around.
    const context = {
      deliveryTaskId: task.id,
      runId: run?.runId ?? null,
      driverId: run?.driverId ?? null,
      placedAt: order?.placedAt.toISOString() ?? null,
      readyAt: task.readyAt?.toISOString() ?? null,
      pickedUpAt: task.pickedUpAt?.toISOString() ?? null,
      deliveredAt: task.deliveredAt?.toISOString() ?? null,
      pickupWaitMinutes: minutesBetween(task.readyAt, task.pickedUpAt),
      totalMinutes: minutesBetween(order?.placedAt ?? null, task.deliveredAt),
      sla: task.slaTargetAt && task.deliveredAt ? (task.deliveredAt <= task.slaTargetAt ? "on_time" : "late") : null,
      proof: task.pinVerifiedAt ? "pin" : task.pinWaivedAt ? "pin_waived" : null,
    };
    const event = makeEvent({
      type: "FEEDBACK_SUBMITTED",
      organizationId: task.organizationId,
      brandId: order?.brandId ?? null,
      branchId: task.branchId,
      entityId: task.orderId,
      source: "dispatch",
      actor: { kind: "system", id: "tracking-page" },
      after: { rating, reasons, comment },
      metadata: context,
    });
    await recordEvents(tx as unknown as Db, [event]);
  });
}

/** A branch's feedback since a time, newest first, for the console until Crumb Care has its own screens. */
export async function branchFeedback(db: Db, organizationId: string, branchId: string, since: Date) {
  return db
    .select({
      deliveryTaskId: dispatchFeedback.deliveryTaskId,
      orderId: dispatchDeliveryTasks.orderId,
      orderRef: coreOrders.externalRef,
      rating: dispatchFeedback.rating,
      reasons: dispatchFeedback.reasons,
      comment: dispatchFeedback.comment,
      createdAt: dispatchFeedback.createdAt,
    })
    .from(dispatchFeedback)
    .innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchFeedback.deliveryTaskId))
    .innerJoin(coreOrders, eq(coreOrders.id, dispatchDeliveryTasks.orderId))
    .where(and(eq(dispatchFeedback.organizationId, organizationId), eq(dispatchFeedback.branchId, branchId), gte(dispatchFeedback.createdAt, since)))
    .orderBy(desc(dispatchFeedback.createdAt));
}
