/**
 * The branch's incoming orders screen (a tablet at the pass): which column an order sits in, what
 * the next tap does, and which orders just arrived. Pure, so it is tested without a browser.
 */

export type PrepState = "queued" | "preparing" | "ready" | "handed_off" | "cancelled";
export type PrepAction = "START_PREPARATION" | "MARK_READY" | "HAND_OFF";

export interface BoardOrder {
  id: string;
  number: string;
  source: string;
  channel: string;
  state: string;
  placedAt: string;
  scheduledFor: string | null;
  notes: string | null;
  total: number;
  paymentType: string | null;
  customer: { name: string | null } | null;
  area: string | null;
  items: { id: string; name: string; quantity: number; options: string[]; notes: string | null }[];
  prep: { state: PrepState; version: number; readyAt: string | null; on: "dispatch" | "branch" };
  delivery: { deliveryState: string } | null;
}

export interface BoardAnswer {
  branch: { id: string; nameEn: string; nameAr: string };
  orders: BoardOrder[];
  truncated: boolean;
  /** Online orders wait for staff to accept them (otherwise they're accepted as they come in). */
  manualAccept?: boolean;
  /** Busy mode now: online orders paused, extra preparation minutes. */
  busy?: { pausedUntil: string | null; extraMinutes: number; extraUntil: string | null };
}

export type Column = "new" | "preparing" | "ready" | "done";
export const COLUMNS: readonly Column[] = ["new", "preparing", "ready", "done"];

/** Delivery states once the food has left the branch. */
const LEFT = ["picked_up", "at_customer", "delivered", "failed"];
/** Finished and cancelled orders stay in Done this long after they were placed, then leave the screen. */
const DONE_HOURS = 3;
/** Done shows at most this many, newest first. */
export const DONE_LIMIT = 12;
/** An order waiting this long without being started, or this long in all, is shown as late. */
const LATE_NEW_MINUTES = 5;
const LATE_TOTAL_MINUTES = 30;
/** A scheduled order is due this long before its time, so it waits apart until then. */
const DUE_BEFORE_MINUTES = 45;

/** When the branch should work on it: the scheduled time less lead time, or when it was placed. */
export const dueAt = (o: BoardOrder) => (o.scheduledFor ? new Date(new Date(o.scheduledFor).getTime() - DUE_BEFORE_MINUTES * 60_000) : new Date(o.placedAt));

/** Where an order shows, or null once it has gone from the screen. */
export function columnOf(o: BoardOrder, now: Date): Column | null {
  const age = now.getTime() - new Date(o.placedAt).getTime();
  const recent = age < DONE_HOURS * 3_600_000 || (!!o.scheduledFor && now.getTime() - new Date(o.scheduledFor).getTime() < DONE_HOURS * 3_600_000);
  if (o.state === "cancelled" || o.prep.state === "cancelled") return recent ? "done" : null;
  if (o.prep.state === "handed_off" || o.state === "completed" || (o.delivery && LEFT.includes(o.delivery.deliveryState))) return recent ? "done" : null;
  if (o.prep.state === "ready") return "ready";
  if (o.prep.state === "preparing") return "preparing";
  return "new";
}

/** The board's columns, each in working order: oldest due first, Done newest first. */
export function arrange(orders: BoardOrder[], now: Date): Record<Column, BoardOrder[]> {
  const out: Record<Column, BoardOrder[]> = { new: [], preparing: [], ready: [], done: [] };
  for (const o of orders) {
    const c = columnOf(o, now);
    if (c) out[c].push(o);
  }
  const due = (a: BoardOrder, b: BoardOrder) => dueAt(a).getTime() - dueAt(b).getTime();
  out.new.sort(due);
  out.preparing.sort(due);
  out.ready.sort(due);
  out.done.sort((a, b) => new Date(b.placedAt).getTime() - new Date(a.placedAt).getTime());
  out.done = out.done.slice(0, DONE_LIMIT);
  return out;
}

/** Scheduled orders not due yet: they wait apart in New, under "Later". */
export const isLater = (o: BoardOrder, now: Date) => !!o.scheduledFor && dueAt(o).getTime() > now.getTime();

/** The one big button on a card, or null when there's nothing for the branch to do. */
export function nextAction(o: BoardOrder): { action: PrepAction; label: string } | null {
  if (o.state !== "accepted") return null;
  switch (o.prep.state) {
    case "queued":
      return { action: "START_PREPARATION", label: "Start preparing" };
    case "preparing":
      return { action: "MARK_READY", label: "Ready" };
    case "ready":
      // A Dispatch driver takes the order over by picking it up.
      if (o.prep.on === "dispatch") return null;
      return { action: "HAND_OFF", label: o.channel === "pickup" ? "Collected|pickup" : "Handed to driver" };
    default:
      return null;
  }
}

/** An online order waiting for the branch to accept or reject it (manual accept is on). */
export const isPending = (o: BoardOrder) => o.state === "pending";

/** Orders that need someone: waiting to be accepted, or accepted and not started. */
const wantsAttention = (o: BoardOrder) => isPending(o) || (o.state === "accepted" && o.prep.state === "queued");

/** Skipping a step: an order still queued can go straight to ready. */
export const canSkipToReady = (o: BoardOrder) => o.state === "accepted" && o.prep.state === "queued";

/** What a ready delivery order is waiting for, in Dispatch's words. */
export function waitingFor(o: BoardOrder): string | null {
  if (o.prep.state !== "ready" || !o.delivery) return null;
  switch (o.delivery.deliveryState) {
    case "planning":
      return "Waiting for a driver";
    case "assigned":
      return "Driver on the way to the branch";
    case "at_pickup":
      return "Driver at the branch";
    default:
      return null;
  }
}

/** Whole minutes the order has waited since it was due. */
export const minutesWaiting = (o: BoardOrder, now: Date) => Math.max(0, Math.floor((now.getTime() - dueAt(o).getTime()) / 60_000));

export function isLate(o: BoardOrder, now: Date): boolean {
  const c = columnOf(o, now);
  if (c === "done" || c === null || isLater(o, now)) return false;
  const waited = minutesWaiting(o, now);
  return (c === "new" && waited >= LATE_NEW_MINUTES) || waited >= LATE_TOTAL_MINUTES;
}

/**
 * Orders that arrived since the screen last looked. `seen` is null on the first load: what's there
 * is taken as known, so opening the screen never rings for old orders. Only live, unstarted orders ring.
 */
export function arrivals(seen: ReadonlySet<string> | null, orders: BoardOrder[]): { seen: Set<string>; fresh: BoardOrder[] } {
  const ids = new Set(orders.map((o) => o.id));
  if (!seen) return { seen: ids, fresh: [] };
  const fresh = orders.filter((o) => !seen.has(o.id) && wantsAttention(o));
  return { seen: new Set([...seen, ...ids]), fresh };
}

/** Orders still calling for attention: new ones nobody has tapped, that are still waiting to start. */
export const stillCalling = (calling: ReadonlySet<string>, orders: BoardOrder[]) => orders.filter((o) => calling.has(o.id) && wantsAttention(o));

/** New arrivals whose kitchen ticket prints now: accepted ones. A pending order prints when it's accepted. */
export const printsOnArrival = (o: BoardOrder) => o.state === "accepted";

export const SOURCE_LABEL: Record<string, string> = { crumb_online: "Online|order-source", phone: "Phone|order-source", whatsapp: "WhatsApp" };
export const COLUMN_LABEL: Record<Column, string> = { new: "New|board", preparing: "Preparing", ready: "Ready", done: "Done|board" };
