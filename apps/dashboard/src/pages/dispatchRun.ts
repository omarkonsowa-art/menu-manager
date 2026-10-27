/*
 * A run in the console's Live Details (vault: specs/Crumb Dispatch console layout, section 6, "Run
 * detail" and "Route editor"): its stops from GET /dispatch/runs/:id, and what each order of stops
 * does to the customers from GET /dispatch/runs/:id/sequence (the current order, Crumb's best, and
 * the dispatcher's own when ?stopIds= is sent). The editor explains the consequences of a new order
 * rather than blocking it. Plain code so tests can check it.
 */

export interface RunStop {
  id: string;
  kind: "pickup" | "dropoff";
  branchId: string | null;
  deliveryTaskId: string | null;
  sequence: number;
  arrivedAt: string | null;
  completedAt: string | null;
}

export interface RunDetail {
  run: { id: string; driverId: string; state: "draft" | "locked" | "active" | "completed" | "cancelled"; version: number };
  stops: RunStop[];
  assignments: { deliveryTaskId: string; state: string }[];
}

/** One order of stops, simulated from where the driver is now. */
export interface Leg {
  stopIds: string[];
  drivingMinutes: number;
  finishAt: string;
  /** By task id: when the customer gets it, and minutes to spare before the SLA target (negative: late). */
  tasks: Record<string, { deliveredAt: string; marginMinutes: number }>;
}

export interface Sequence {
  version: number;
  current: Leg;
  recommended: Leg;
  proposed: Leg | null;
  changed: boolean;
}

/** Only planned runs can still change; one under way is shown, not edited. */
export const isEditable = (state: RunDetail["run"]["state"]) => state === "draft" || state === "locked";

/**
 * The stop order with one stop moved a place up (-1) or down (+1), or null when that isn't
 * allowed: stops already done stay where they are, and a drop-off never moves ahead of every
 * pickup still to come. (The server holds each drop-off to its own branch's pickup.)
 */
export const moveStop = (order: string[], stops: RunStop[], index: number, dir: -1 | 1): string[] | null => placeStop(order, stops, index, index + dir);

/**
 * The stop order with the stop at `from` dragged to position `to`, or null when that isn't allowed
 * (the same rules as moving it a place at a time: done stops stay put, no drop-off ahead of every
 * pickup still to come).
 */
export function placeStop(order: string[], stops: RunStop[], from: number, to: number): string[] | null {
  if (from === to || from < 0 || to < 0 || from >= order.length || to >= order.length) return null;
  const byId = (id: string) => stops.find((s) => s.id === id);
  const [lo, hi] = from < to ? [from, to] : [to, from];
  if (order.slice(lo, hi + 1).some((id) => byId(id)?.completedAt)) return null;
  const next = [...order];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  let pickedUp = stops.some((s) => s.kind === "pickup" && s.completedAt);
  for (const id of next) {
    const s = byId(id);
    if (s?.kind === "pickup") pickedUp = true;
    else if (s?.kind === "dropoff" && !s.completedAt && !pickedUp) return null;
  }
  return next;
}

export interface Impact {
  taskId: string;
  /** Minutes later (positive) or earlier (negative) than in the order compared with. */
  deltaMinutes: number;
  marginMinutes: number;
  /** Late in the new order but not in the one compared with. */
  newlyLate: boolean;
}

/** What a new order of stops does to each customer, compared with another order; changes under a minute are left out. */
export function impact(before: Leg, after: Leg): Impact[] {
  const out: Impact[] = [];
  for (const [taskId, a] of Object.entries(after.tasks)) {
    const b = before.tasks[taskId];
    if (!b) continue;
    const delta = Math.round((new Date(a.deliveredAt).getTime() - new Date(b.deliveredAt).getTime()) / 60_000);
    if (delta === 0 && (a.marginMinutes < 0) === (b.marginMinutes < 0)) continue;
    out.push({ taskId, deltaMinutes: delta, marginMinutes: a.marginMinutes, newlyLate: a.marginMinutes < 0 && b.marginMinutes >= 0 });
  }
  return out.sort((x, y) => y.deltaMinutes - x.deltaMinutes);
}

/**
 * Whether the dispatcher's order is as good as Crumb's: not when it makes an order late that
 * Crumb's order keeps on time, or adds more than a minute of driving.
 */
export function judge(recommended: Leg, proposed: Leg): { ok: boolean; newlyLate: string[]; extraDrivingMinutes: number } {
  const newlyLate = Object.entries(proposed.tasks)
    .filter(([id, t]) => t.marginMinutes < 0 && (recommended.tasks[id]?.marginMinutes ?? 0) >= 0)
    .map(([id]) => id);
  const extra = Math.round(proposed.drivingMinutes - recommended.drivingMinutes);
  return { ok: !newlyLate.length && extra <= 1, newlyLate, extraDrivingMinutes: Math.max(0, extra) };
}
