/**
 * Delivery exceptions as structured records (vault: specs/Crumb Dispatch PRD, sections 34-38 and 90).
 * Each one has a category, an alert level, what it affects, a recommended action and, once
 * resolved, how and by whom. The recommended action is a fixed playbook line, not a model's guess.
 */

/** Alert levels (section 35), lowest first. */
export const SEVERITIES = ["information", "warning", "action_required", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const EXCEPTION_STATES = ["open", "acknowledged", "resolved"] as const;
export type ExceptionState = (typeof EXCEPTION_STATES)[number];

/** What an exception must point at: an order (delivery task), a driver, or just the branch. */
type Subject = "task" | "driver" | "branch";

interface Category {
  severity: Severity;
  subject: Subject;
  recommended: string;
  /** Ways to resolve it. "other" is always allowed, with a note. */
  resolutions: readonly string[];
}

export const EXCEPTION_CATEGORIES = {
  gps_lost: {
    severity: "warning",
    subject: "driver",
    recommended: "Call the driver. Plan on the last known location and don't reassign on an uncertain position.",
    resolutions: ["gps_restored", "reassigned"],
  },
  driver_breakdown: {
    severity: "critical",
    subject: "driver",
    recommended: "Stop new orders for the driver, find the orders they carry and choose a rescue driver.",
    resolutions: ["reassigned", "transferred", "returned_to_branch", "driver_recovered"],
  },
  customer_unreachable: {
    severity: "action_required",
    subject: "task",
    recommended: "Call the customer, then wait, retry, return or cancel as policy allows.",
    resolutions: ["delivered_after_wait", "retried", "returned_to_branch", "cancelled"],
  },
  wrong_address: {
    severity: "action_required",
    subject: "task",
    recommended: "Call the customer and correct the location before the driver moves on.",
    resolutions: ["address_corrected", "returned_to_branch", "cancelled"],
  },
  order_damaged: {
    severity: "action_required",
    subject: "task",
    recommended: "Decide remake or refund and hand the case to Crumb Care.",
    resolutions: ["remade", "refunded", "delivered_anyway"],
  },
  payment_failure: {
    severity: "action_required",
    subject: "task",
    recommended: "Confirm payment with the customer. Don't hand over an unpaid order without approval.",
    resolutions: ["paid", "partial_payment", "returned_to_branch", "cancelled"],
  },
  external_courier_rejected: {
    severity: "action_required",
    subject: "task",
    recommended: "Assign an internal driver or book another courier.",
    resolutions: ["reassigned", "rebooked", "cancelled"],
  },
  kitchen_delay: {
    severity: "warning",
    subject: "task",
    recommended: "Hold or reassign the driver and update the customer's ETA.",
    resolutions: ["waited", "reassigned"],
  },
  sla_risk: {
    severity: "warning",
    subject: "task",
    recommended: "Check the rescue options for this order.",
    resolutions: ["rescued", "accepted_late"],
  },
  capacity_problem: {
    severity: "warning",
    subject: "branch",
    recommended: "Bring in a pooled driver or an external courier, or accept the delay.",
    resolutions: ["pooled_driver", "external_courier", "accepted_delay"],
  },
  cancelled_after_pickup: {
    severity: "action_required",
    subject: "task",
    recommended: "Bring the food back to the branch and settle any cash collected.",
    resolutions: ["returned_to_branch", "disposed"],
  },
  offline_conflict: {
    severity: "action_required",
    subject: "task",
    recommended: "The driver did this while offline, but the order had changed by the time it arrived. Call the driver and settle what really happened.",
    resolutions: ["confirmed_with_driver"],
  },
} as const satisfies Record<string, Category>;

export type ExceptionCategory = keyof typeof EXCEPTION_CATEGORIES;
export const isExceptionCategory = (v: unknown): v is ExceptionCategory => typeof v === "string" && Object.hasOwn(EXCEPTION_CATEGORIES, v);

export const resolutionsFor = (c: ExceptionCategory): readonly string[] => [...EXCEPTION_CATEGORIES[c].resolutions, "other"];

export const EXCEPTION_ACTIONS = {
  ACKNOWLEDGE: { from: ["open"], to: "acknowledged" },
  RESOLVE: { from: ["open", "acknowledged"], to: "resolved" },
} as const satisfies Record<string, { from: readonly ExceptionState[]; to: ExceptionState }>;
export type ExceptionAction = keyof typeof EXCEPTION_ACTIONS;

/** The state an action leads to, or null when the current state doesn't allow it. */
export function exceptionTransition(from: ExceptionState, action: ExceptionAction): ExceptionState | null {
  const rule = EXCEPTION_ACTIONS[action];
  return (rule.from as readonly ExceptionState[]).includes(from) ? rule.to : null;
}

/** A reporter may raise the alert level, never lower it below the category's own. */
export function severityOf(c: ExceptionCategory, asked?: Severity): Severity {
  const base = EXCEPTION_CATEGORIES[c].severity;
  return asked && SEVERITIES.indexOf(asked) > SEVERITIES.indexOf(base) ? asked : base;
}
