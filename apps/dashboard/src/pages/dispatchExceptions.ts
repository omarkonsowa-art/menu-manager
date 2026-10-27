/*
 * The console's exception drawer and Rescue mode (vault: specs/Crumb Dispatch console layout,
 * sections 9 and 10): which exceptions concern what's selected, and the one next step each kind
 * asks of the dispatcher. Exceptions themselves come from GET /dispatch/branches/:id/exceptions;
 * acknowledging and resolving go through POST /dispatch/exceptions/:id/actions. Plain code so tests
 * can check it.
 */
import type { DispatchException, DispatchTask, Selection } from "./dispatchModel";

/**
 * What the dispatcher does next about an exception (section 10): call the driver whose GPS went
 * quiet, rescue the orders of a driver who broke down or an order at risk, reassign after a courier
 * said no, review a kitchen delay, or handle the order with the customer.
 */
export type NextStep = "contact_driver" | "rescue" | "reassign" | "review" | "resolve";

const STEP: Record<string, NextStep> = {
  gps_lost: "contact_driver",
  driver_breakdown: "rescue",
  sla_risk: "rescue",
  external_courier_rejected: "reassign",
  kitchen_delay: "review",
};

export const nextStep = (e: Pick<DispatchException, "category">): NextStep => STEP[e.category] ?? "resolve";

/** Where the next step happens: the order when there is one, else the driver. */
export function stepTarget(e: Pick<DispatchException, "category" | "deliveryTaskId" | "driverId">): Selection {
  if (e.category === "gps_lost" || e.category === "driver_breakdown") return e.driverId ? { kind: "driver", id: e.driverId } : e.deliveryTaskId ? { kind: "order", id: e.deliveryTaskId } : null;
  return e.deliveryTaskId ? { kind: "order", id: e.deliveryTaskId } : e.driverId ? { kind: "driver", id: e.driverId } : null;
}

/** The open exceptions about what's selected: an order's own, a driver's own, or a run's driver and orders. */
export function exceptionsFor(selection: Selection, exceptions: DispatchException[], runOrders: string[] = [], runDriver: string | null = null): DispatchException[] {
  if (!selection) return [];
  const open = exceptions.filter((e) => e.state !== "resolved");
  if (selection.kind === "order") return open.filter((e) => e.deliveryTaskId === selection.id);
  if (selection.kind === "driver") return open.filter((e) => e.driverId === selection.id);
  return open.filter((e) => (e.runId && e.runId === selection.id) || (e.deliveryTaskId && runOrders.includes(e.deliveryTaskId)) || (runDriver && e.driverId === runDriver));
}

/**
 * Rescue mode's headline for an order in trouble: when it should arrive against its SLA target, in
 * minutes (positive: late by that much). Null without a target.
 */
export function lateBy(x: Pick<DispatchTask, "predictedDeliveryAt" | "task">): number | null {
  if (!x.task.slaTargetAt) return null;
  return Math.round((new Date(x.predictedDeliveryAt).getTime() - new Date(x.task.slaTargetAt).getTime()) / 60_000);
}
