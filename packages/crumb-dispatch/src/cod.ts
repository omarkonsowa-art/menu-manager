/**
 * Cash on delivery (vault: specs/Crumb Dispatch PRD, sections 52 and 53). Amounts are minor units.
 * A driver's exposure is the cash they hold now plus the cash still to collect on orders already
 * committed to them; a hard limit stops new COD commitments above it unless someone authorized overrides.
 */

/** How much more COD the driver may take on, or null when no limit is set. Never below 0. */
export function codHeadroom(limit: number | null, exposure: number): number | null {
  return limit == null ? null : Math.max(0, limit - exposure);
}

/** The warning when committing `adding` more cash would take the driver over the limit, or null when it fits. */
export function codLimitWarning(limit: number | null, exposure: number, adding: number): string | null {
  if (limit == null || adding <= 0 || exposure + adding <= limit) return null;
  return `This would put the driver's cash at ${exposure + adding}, over their limit of ${limit}`;
}

/** Ledger lines: cash collected at the door, cash handed back to a customer, cash dropped at a branch mid-shift. */
export const COD_ENTRY_KINDS = ["collected", "returned", "deposited"] as const;
export type CodEntryKind = (typeof COD_ENTRY_KINDS)[number];

export interface CodTotals {
  collected: number;
  returned: number;
  deposited: number;
}

export function codTotals(entries: { kind: CodEntryKind; amount: number }[]): CodTotals {
  const t: CodTotals = { collected: 0, returned: 0, deposited: 0 };
  for (const e of entries) t[e.kind] += e.amount;
  return t;
}

/** Cash the driver is holding: collected, less what went back to customers or was dropped at a branch. */
export const cashHeld = (t: CodTotals) => t.collected - t.returned - t.deposited;

/** Shift close: what the driver should hand in, against what they did. */
export function reconcile(t: CodTotals, submitted: number) {
  const expected = cashHeld(t);
  const difference = submitted - expected;
  return { ...t, expected, submitted, difference, balanced: difference === 0 };
}
