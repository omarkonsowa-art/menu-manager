/*
 * What Crumb recommends, as the console shows it (vault: specs/Crumb Dispatch console layout,
 * sections 6 and 15): the ranked drivers for one waiting order (GET /dispatch/tasks/:id/recommendations)
 * and the two-order batches worth sending together (GET /dispatch/branches/:id/batches). Both come
 * from the deterministic optimizer in @crumb/dispatch and change nothing until the dispatcher approves.
 * Plain code so tests can check it.
 */

/** A reason for or against a driver, as the optimizer gives it. */
export type Factor =
  | { code: "healthy_sla"; minutes: number }
  | { code: "at_branch_on_time"; minutes: number }
  | { code: "joins_run"; runId: string }
  | { code: "saves_fleet_time"; minutes: number }
  | { code: "sla_risk"; minutes: number }
  | { code: "driver_waits"; minutes: number }
  | { code: "food_waits"; minutes: number }
  | { code: "delays_other_orders"; minutes: number }
  | { code: "changes_locked_run"; runId: string }
  | { code: "warning"; text: string };

export type PlanStop = { kind: "pickup"; branchId: string } | { kind: "dropoff"; taskId: string };

export interface Candidate {
  driverId: string;
  name: string | null;
  /** The driver's run the order would join, or null for a new run. */
  runId: string | null;
  taskIds: string[];
  stops: PlanStop[];
  deliveredAt: string;
  /** Minutes inside the SLA target when it arrives; negative when late. */
  marginMinutes: number;
  approachMinutes: number;
  addedDrivingMinutes: number;
  otherDelayMinutes: number;
  positives: Factor[];
  tradeoffs: Factor[];
  recommended: boolean;
}

export type ExclusionReason = "unavailable" | "on_break" | "gps_stale" | "not_authorized" | "over_capacity" | "over_cash_limit" | "batch_full" | "batch_rules";

export interface Recommendation {
  taskId: string;
  /** The branch sends every order to external couriers, so there's no driver to rank. */
  externalOnly: boolean;
  candidates: Candidate[];
  excluded: { driverId: string; reason: ExclusionReason; name: string | null }[];
}

export interface BatchProposal {
  taskIds: [string, string];
  driverId: string;
  name: string | null;
  stops: PlanStop[];
  combinedMinutes: number;
  separateMinutes: number;
  savingMinutes: number;
  /** Minutes each customer's delivery slips compared with going alone, by task id. */
  delayMinutes: Record<string, number>;
  marginMinutes: Record<string, number>;
  holdMinutes: Record<string, number>;
}

export interface Batches {
  externalOnly: boolean;
  proposals: BatchProposal[];
  unplaced: string[];
}

/**
 * One batch per order: proposals come best saving first, and each order keeps the first one it
 * appears in whose partner is still free. Both orders of a pair then show the same plan, and no
 * card offers two.
 */
export function bestPairs(proposals: BatchProposal[]): Map<string, BatchProposal> {
  const out = new Map<string, BatchProposal>();
  for (const p of proposals) {
    if (p.taskIds.some((id) => out.has(id))) continue;
    for (const id of p.taskIds) out.set(id, p);
  }
  return out;
}

/** The order a pair sends with this one. */
export const partnerOf = (p: BatchProposal, taskId: string) => (p.taskIds[0] === taskId ? p.taskIds[1] : p.taskIds[0]);

/**
 * The route in the fewest words: "branch", then each drop-off by its order, with back-to-back
 * pickups at one branch shown once.
 */
export function routeOf(stops: PlanStop[], refOf: (taskId: string) => string): ({ kind: "branch" } | { kind: "order"; ref: string })[] {
  const out: ({ kind: "branch" } | { kind: "order"; ref: string })[] = [];
  for (const s of stops) {
    if (s.kind === "pickup") {
      if (out[out.length - 1]?.kind !== "branch") out.push({ kind: "branch" });
    } else out.push({ kind: "order", ref: refOf(s.taskId) });
  }
  return out;
}

/** Whole minutes to show; anything under a minute that still counts reads as one. */
export const wholeMinutes = (n: number) => (n > 0 ? Math.max(1, Math.round(n)) : 0);
