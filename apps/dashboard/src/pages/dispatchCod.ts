/*
 * The console's COD page (vault: specs/Crumb Dispatch console layout, section 13): every shift at the
 * branch today with the cash its driver should hand in (GET /dispatch/branches/:id/cod/shifts), the
 * count, and whether the shift can close. Plain code so tests can check it.
 */

export interface ShiftCash {
  shiftId: string;
  driverId: string;
  name: string;
  state: "on_shift" | "on_break" | "ended";
  startedAt: string;
  endedAt: string | null;
  totals: { collected: number; returned: number; deposited: number };
  expected: number;
  reconciliation: { submitted: number; difference: number; state: "balanced" | "discrepancy" | "approved"; notes: string | null; version: number } | null;
}

/** Where a shift's cash stands: still out, counted short or over, ready to close, or closed. */
export type CashState = "review" | "active" | "ready" | "closed";

const handledCash = (s: ShiftCash) => s.totals.collected > 0 || s.totals.returned > 0 || s.totals.deposited > 0;

/** Whether the count still matches the cash: anything collected after it means counting again. */
export const countIsCurrent = (s: ShiftCash) => !!s.reconciliation && s.reconciliation.submitted - s.reconciliation.difference === s.expected;

/**
 * The shift's state as the API decides when it ends (apps/api/src/dispatch-cod.ts assertCashSettled):
 * it can close once its count is balanced or approved and nothing moved since, or straight away when
 * the driver handled no cash.
 */
export function cashState(s: ShiftCash): CashState {
  if (s.state === "ended") return "closed";
  if (s.reconciliation?.state === "discrepancy") return "review";
  if (!handledCash(s) || countIsCurrent(s)) return "ready";
  return "active";
}

const RANK: Record<CashState, number> = { review: 0, active: 1, ready: 2, closed: 3 };

/** What needs the dispatcher first: counts to review, then cash still out, then shifts to close, then closed. */
export const cashRows = (shifts: ShiftCash[]) => [...shifts].sort((a, b) => RANK[cashState(a)] - RANK[cashState(b)]);

/** The cash still with drivers on shift, and how many counts wait for a supervisor. */
export function cashSummary(shifts: ShiftCash[]) {
  const open = shifts.filter((s) => s.state !== "ended");
  return { held: open.reduce((n, s) => n + s.expected, 0), drivers: open.length, review: shifts.filter((s) => cashState(s) === "review").length };
}

/** An amount typed in pounds, as minor units; null when it isn't one. */
export function minorOf(text: string): number | null {
  const n = Number(text.trim().replace(",", "."));
  if (!text.trim() || !Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}
