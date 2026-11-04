import type { PendingChanges } from "./api";

/**
 * Where a branch draft stands on approval, as one state that the top-bar summary, the change groups
 * and the publish actions all show, so no part of the page says "Needs approval" after it was given.
 */
export type ApprovalState = "none" | "needed" | "self" | "waiting" | "approved" | "rejected" | "expired";

export function approvalState(c: PendingChanges): ApprovalState {
  if (!c.needsApproval.length) return "none";
  const r = c.approvalRequest;
  if (r?.status === "approved") return "approved";
  if (r?.status === "pending") return "waiting";
  if (c.selfApproves) return "self";
  if (c.lastRequest?.status === "rejected") return "rejected";
  if (c.lastRequest?.status === "stale") return "expired";
  return "needed";
}

/** The pill beside each change group that needs approval. Labels are English keys for t(). */
export const APPROVAL_PILL: Record<Exclude<ApprovalState, "none">, { label: string; tone: string }> = {
  needed: { label: "Needs approval", tone: "warn" },
  self: { label: "Needs approval: yours counts", tone: "warn" },
  waiting: { label: "Waiting for approval", tone: "" },
  approved: { label: "Approved", tone: "ok" },
  rejected: { label: "Rejected", tone: "warn" },
  expired: { label: "Approval expired after edits", tone: "warn" },
};

/** One line for the top-bar summary. */
export const APPROVAL_LINE: Record<Exclude<ApprovalState, "none">, string> = {
  needed: "Some changes need approval.",
  self: "Some changes need approval. Publishing records yours (Owner).",
  waiting: "Approval requested. Waiting for a decision.",
  approved: "Approved. Ready to publish.",
  rejected: "Approval was rejected. See Preview & Publish for the reason.",
  expired: "Changes were edited after approval was asked for. Ask for approval again.",
};
