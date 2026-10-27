/**
 * SLA, readiness and rescue (PRD sections 11, 13, 14, 32, 57). Pure functions over a task's
 * snapshotted SLA times, so the console, the driver app and the optimiser all agree.
 */

const MIN = 60_000;

/** An order's SLA as fixed when Dispatch first saw it: later policy changes don't move it. */
export interface SlaSnapshot {
  /** Promised delivery time. Past it the order is late. */
  targetAt: Date;
  /** From here the order shows Warning. */
  warningAt: Date;
  /** From here it shows Critical: intervention likely needed. */
  criticalAt: Date;
}

export interface SlaPolicy {
  targetMinutes: number;
  /** Minutes before the target that Warning starts. */
  warningMinutes: number;
  /** Minutes before the target that Critical starts. */
  criticalMinutes: number;
}

export function slaSnapshot(acceptedAt: Date, p: SlaPolicy): SlaSnapshot {
  const targetAt = new Date(acceptedAt.getTime() + p.targetMinutes * MIN);
  const before = (m: number) => new Date(targetAt.getTime() - Math.min(m, p.targetMinutes) * MIN);
  // Critical never starts before Warning, whatever the settings say.
  const warningAt = before(Math.max(p.warningMinutes, p.criticalMinutes));
  return { targetAt, warningAt, criticalAt: before(p.criticalMinutes) };
}

export const SLA_STATES = ["healthy", "warning", "critical", "late"] as const;
export type SlaState = (typeof SLA_STATES)[number];

export interface SlaStatus {
  state: SlaState;
  /** Whole minutes left until the target; negative once late. */
  remainingMinutes: number;
}

/** SLA state at `now`, or at delivery for a delivered order. */
export function slaStatus(s: SlaSnapshot, now: Date, deliveredAt?: Date | null): SlaStatus {
  const at = deliveredAt ?? now;
  const left = s.targetAt.getTime() - at.getTime();
  const remainingMinutes = left >= 0 ? Math.floor(left / MIN) : -Math.ceil(-left / MIN);
  const state: SlaState = left < 0 ? "late" : at >= s.criticalAt ? "critical" : at >= s.warningAt ? "warning" : "healthy";
  return { state, remainingMinutes };
}

export interface TaskTiming {
  deliveryState: string;
  kitchenState: string;
  predictedReadyAt: Date | null;
  readyAt: Date | null;
  pickedUpAt: Date | null;
}

/**
 * When the order should reach the customer: ready (or predicted ready, never in the past) plus
 * travel; once picked up, pickup plus travel. Travel is a flat estimate until a routing provider
 * gives real times.
 */
export function predictedDeliveryAt(t: TaskTiming, now: Date, travelMinutes: number): Date {
  const travel = travelMinutes * MIN;
  if (t.pickedUpAt) return new Date(Math.max(t.pickedUpAt.getTime() + travel, now.getTime()));
  const ready = t.readyAt ?? t.predictedReadyAt ?? now;
  return new Date(Math.max(ready.getTime(), now.getTime()) + travel);
}

/** How long cooked food has been waiting for a driver, in whole minutes (null if not ready or already picked up). */
export function readyWaitMinutes(t: TaskTiming, now: Date): number | null {
  if (!t.readyAt || t.pickedUpAt) return null;
  return Math.max(0, Math.floor((now.getTime() - t.readyAt.getTime()) / MIN));
}

export type RescueCause = "predicted_late" | "sla_critical" | "ready_wait";

/**
 * Why an undelivered order needs rescuing (section 32), most serious first; null when it doesn't.
 * The rescue panel's alternatives come with the optimiser.
 */
export function rescueCause(sla: SlaStatus, predicted: Date, snapshot: SlaSnapshot, readyWait: number | null, maxReadyWaitMinutes: number): RescueCause | null {
  if (predicted > snapshot.targetAt) return "predicted_late";
  if (sla.state === "critical" || sla.state === "late") return "sla_critical";
  if (readyWait !== null && readyWait > maxReadyWaitMinutes) return "ready_wait";
  return null;
}

/** Queues of the live console (section 11). An order shows in the most urgent one it qualifies for. */
export const QUEUES = ["at_risk", "ready_unassigned", "preparing", "scheduled", "assigned", "on_route"] as const;
export type Queue = (typeof QUEUES)[number];

/** Beyond the SLA target, how long before a scheduled order's promised time it joins the live queues. */
export const SCHEDULED_LEAD_MINUTES = 15;

/**
 * The time an order's SLA counts from: when it was placed, or for a scheduled order, its promised
 * time less the target, so the target lands on the promised time.
 */
export function slaAnchor(placedAt: Date, scheduledFor: Date | null, targetMinutes: number): Date {
  return scheduledFor && scheduledFor.getTime() - targetMinutes * MIN > placedAt.getTime() ? new Date(scheduledFor.getTime() - targetMinutes * MIN) : placedAt;
}

/** A scheduled order still too far off for the live queues: more than target + lead minutes before its promised time. */
export function scheduledAhead(scheduledFor: Date | null, now: Date, targetMinutes: number): boolean {
  return !!scheduledFor && now.getTime() < scheduledFor.getTime() - (targetMinutes + SCHEDULED_LEAD_MINUTES) * MIN;
}

/** `ahead`: a scheduled order not yet due (scheduledAhead), which waits in Scheduled while nobody has it. */
export function queueOf(t: TaskTiming, rescue: RescueCause | null, ahead = false): Queue {
  if (ahead && t.deliveryState === "planning") return "scheduled";
  if (rescue) return "at_risk";
  if (["picked_up", "at_customer"].includes(t.deliveryState)) return "on_route";
  if (["assigned", "at_pickup"].includes(t.deliveryState)) return "assigned";
  return t.kitchenState === "ready" ? "ready_unassigned" : "preparing";
}
