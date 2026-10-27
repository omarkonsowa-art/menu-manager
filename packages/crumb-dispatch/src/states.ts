/**
 * Crumb Dispatch state machines (vault: specs/Crumb Dispatch PRD, sections 14, 28, 74, 75).
 * An order has several states at once and they never collapse into one status: commercial
 * (Core orders), kitchen, delivery, assignment and run. Frontends send actions; the backend
 * checks the action against the current state here, then records the change and its event.
 */

import { haversineMeters, type LatLng } from "./maps";

/** Kitchen readiness (section 14). Static prep times feed it until Crumb Kitchen exists. */
export const KITCHEN_STATES = ["queued", "preparing", "ready", "handed_off", "cancelled"] as const;
export type KitchenState = (typeof KITCHEN_STATES)[number];

/** Where one delivery task is between the branch and the customer. */
export const DELIVERY_STATES = ["planning", "assigned", "at_pickup", "picked_up", "at_customer", "delivered", "failed", "cancelled"] as const;
export type DeliveryState = (typeof DELIVERY_STATES)[number];

/** How committed a task's assignment to a run is (section 28). */
export const ASSIGNMENT_STATES = ["proposed", "soft", "locked", "active", "completed", "rejected", "superseded", "cancelled"] as const;
export type AssignmentState = (typeof ASSIGNMENT_STATES)[number];

/** A run is one driver's trip: pickups and drop-offs in order (section 23). A batch is a run with several tasks. */
export const RUN_STATES = ["draft", "locked", "active", "completed", "cancelled"] as const;
export type RunState = (typeof RUN_STATES)[number];

/** A driver's shift. GPS is only recorded on an open shift (section 81). */
export const SHIFT_STATES = ["on_shift", "on_break", "ended"] as const;
export type ShiftState = (typeof SHIFT_STATES)[number];

interface Machine<S extends string, A extends string> {
  name: string;
  /** action → states it may start from → the state it leads to. */
  actions: Record<A, { from: readonly S[]; to: S }>;
  terminal: readonly S[];
}

export const KITCHEN = {
  name: "kitchen",
  actions: {
    START_PREPARATION: { from: ["queued"], to: "preparing" },
    MARK_READY: { from: ["queued", "preparing"], to: "ready" },
    HAND_OFF: { from: ["ready"], to: "handed_off" },
    CANCEL: { from: ["queued", "preparing", "ready"], to: "cancelled" },
  },
  terminal: ["handed_off", "cancelled"],
} as const satisfies Machine<KitchenState, string>;

export const DELIVERY = {
  name: "delivery",
  actions: {
    ASSIGN: { from: ["planning"], to: "assigned" },
    UNASSIGN: { from: ["assigned"], to: "planning" },
    ARRIVE_PICKUP: { from: ["assigned"], to: "at_pickup" },
    PICK_UP: { from: ["assigned", "at_pickup"], to: "picked_up" },
    ARRIVE_CUSTOMER: { from: ["picked_up"], to: "at_customer" },
    COMPLETE_DELIVERY: { from: ["picked_up", "at_customer"], to: "delivered" },
    FAIL_DELIVERY: { from: ["picked_up", "at_customer"], to: "failed" },
    // Before pickup a task can be cancelled; once the food has left, it ends as delivered or failed.
    CANCEL: { from: ["planning", "assigned", "at_pickup"], to: "cancelled" },
  },
  terminal: ["delivered", "failed", "cancelled"],
} as const satisfies Machine<DeliveryState, string>;

export const ASSIGNMENT = {
  name: "assignment",
  actions: {
    ACCEPT: { from: ["proposed"], to: "soft" },
    LOCK: { from: ["proposed", "soft"], to: "locked" },
    START: { from: ["locked"], to: "active" },
    COMPLETE: { from: ["active"], to: "completed" },
    REJECT: { from: ["proposed", "soft"], to: "rejected" },
    /** Replaced by a newer assignment. Breaking a locked one needs dispatch.batch.break. */
    SUPERSEDE: { from: ["proposed", "soft", "locked"], to: "superseded" },
    CANCEL: { from: ["proposed", "soft", "locked", "active"], to: "cancelled" },
  },
  terminal: ["completed", "rejected", "superseded", "cancelled"],
} as const satisfies Machine<AssignmentState, string>;

export const RUN = {
  name: "run",
  actions: {
    LOCK: { from: ["draft"], to: "locked" },
    UNLOCK: { from: ["locked"], to: "draft" },
    START: { from: ["locked"], to: "active" },
    COMPLETE: { from: ["active"], to: "completed" },
    CANCEL: { from: ["draft", "locked"], to: "cancelled" },
  },
  terminal: ["completed", "cancelled"],
} as const satisfies Machine<RunState, string>;

export const SHIFT = {
  name: "shift",
  actions: {
    START_BREAK: { from: ["on_shift"], to: "on_break" },
    END_BREAK: { from: ["on_break"], to: "on_shift" },
    END_SHIFT: { from: ["on_shift", "on_break"], to: "ended" },
  },
  terminal: ["ended"],
} as const satisfies Machine<ShiftState, string>;

export type KitchenAction = keyof typeof KITCHEN.actions;
export type DeliveryAction = keyof typeof DELIVERY.actions;
export type AssignmentAction = keyof typeof ASSIGNMENT.actions;
export type RunAction = keyof typeof RUN.actions;
export type ShiftAction = keyof typeof SHIFT.actions;

type AnyMachine = typeof KITCHEN | typeof DELIVERY | typeof ASSIGNMENT | typeof RUN | typeof SHIFT;
type StateOf<M extends AnyMachine> = M extends typeof KITCHEN
  ? KitchenState
  : M extends typeof DELIVERY
    ? DeliveryState
    : M extends typeof ASSIGNMENT
      ? AssignmentState
      : M extends typeof RUN
        ? RunState
        : ShiftState;

export class TransitionError extends Error {
  constructor(
    readonly machine: string,
    readonly from: string,
    readonly action: string,
  ) {
    super(`${machine}: ${action} isn't allowed from ${from}`);
  }
}

/** The state an action leads to, or a TransitionError when the current state doesn't allow it. */
export function transition<M extends AnyMachine>(machine: M, from: StateOf<M>, action: keyof M["actions"] & string): StateOf<M> {
  const rule = (machine.actions as Record<string, { from: readonly string[]; to: string }>)[action];
  if (!rule) throw new TransitionError(machine.name, from, action);
  if (!rule.from.includes(from as string)) throw new TransitionError(machine.name, from, action);
  return rule.to as StateOf<M>;
}

export function canTransition<M extends AnyMachine>(machine: M, from: StateOf<M>, action: keyof M["actions"] & string): boolean {
  try {
    transition(machine, from, action);
    return true;
  } catch {
    return false;
  }
}

export function isTerminal<M extends AnyMachine>(machine: M, state: StateOf<M>): boolean {
  return (machine.terminal as readonly string[]).includes(state as string);
}

/** Driver status on the map (section 17), derived from the shift, the current run and GPS freshness. */
export const DRIVER_STATUSES = ["available", "reserved", "at_pickup", "on_run", "on_break", "unavailable", "gps_stale"] as const;
export type DriverStatus = (typeof DRIVER_STATUSES)[number];

export interface DriverSnapshot {
  shift: ShiftState | null;
  /** The driver's open run, if any. */
  run: RunState | null;
  /** True when the run's next stop is a pickup and the driver has arrived there. */
  atPickup?: boolean;
  lastLocationAt: Date | null;
}

/** GPS older than this marks a driver on shift as stale (PRD section 37). Settings can change it later. */
export const GPS_STALE_AFTER_MS = 2 * 60 * 1000;

export function driverStatus(d: DriverSnapshot, now = new Date(), staleAfterMs = GPS_STALE_AFTER_MS): DriverStatus {
  if (!d.shift || d.shift === "ended") return "unavailable";
  if (d.shift === "on_break") return "on_break";
  if (!d.lastLocationAt || now.getTime() - d.lastLocationAt.getTime() > staleAfterMs) return "gps_stale";
  if (d.run === "active") return d.atPickup ? "at_pickup" : "on_run";
  if (d.run === "locked") return "reserved";
  return "available";
}

/** How long after finishing a run a free driver away from the branch still counts as on the way back. */
export const RETURN_WINDOW_MS = 60 * 60 * 1000;
/** Closer to the branch than this, a driver is back. */
export const BACK_AT_BRANCH_METERS = 250;

/**
 * A free driver heading back to the branch: they finished a run within RETURN_WINDOW_MS and aren't
 * at the branch yet. The map shows them apart from drivers waiting at the branch.
 */
export function isReturning(d: { status: DriverStatus; lastRunCompletedAt: Date | null; location: LatLng | null; branch: LatLng | null }, now = new Date()): boolean {
  if (d.status !== "available" || !d.lastRunCompletedAt || !d.location || !d.branch) return false;
  if (now.getTime() - d.lastRunCompletedAt.getTime() > RETURN_WINDOW_MS) return false;
  return haversineMeters(d.location, d.branch) > BACK_AT_BRANCH_METERS;
}
