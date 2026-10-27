/*
 * The console's search and drag-and-drop (vault: specs/Crumb Dispatch console layout, section 7).
 * Search: order numbers and drivers are matched at once from what the console already holds; the
 * customer's phone, name, area and address come from GET /dispatch/branches/:id/search, which never
 * sends the phone back. Dropping an order on a driver: what Crumb says about that driver for that
 * order (GET /dispatch/tasks/:id/recommendations), before anything is committed. Plain code so tests
 * can check it.
 */
import type { DragEvent } from "react";
import type { Candidate, ExclusionReason, Recommendation } from "./dispatchRecommend";
import type { DispatchDriver, DispatchTask } from "./dispatchModel";

/** One answer from the server's search. */
export interface OrderHit {
  taskId: string;
  match: "order" | "phone" | "name" | "area" | "address";
  orderRef: string;
  customerName: string | null;
  area: string | null;
}

export type SearchResult = { kind: "order"; id: string; ref: string; why: OrderHit["match"]; customerName: string | null; area: string | null } | { kind: "driver"; id: string; name: string; status: DispatchDriver["status"] };

/** Queries this short are answered locally only; the server needs two characters. */
export const SERVER_MIN = 2;
const LIMIT = 8;

const digitsOf = (s: string) => s.replace(/\D/g, "");

/**
 * What the console can answer before the server does: open orders whose number holds the text, and
 * drivers whose name or phone does. Orders first, since the number is what a caller reads out.
 */
export function localResults(query: string, tasks: DispatchTask[], drivers: DispatchDriver[]): SearchResult[] {
  const q = query.trim().toLowerCase().replace(/^#/, "");
  if (!q) return [];
  const digits = digitsOf(q);
  const orders: SearchResult[] = tasks
    .filter((x) => (x.order.externalRef ?? x.order.id.slice(-6)).toLowerCase().includes(q))
    .map((x) => ({ kind: "order", id: x.task.id, ref: x.order.externalRef ?? x.order.id.slice(-6), why: "order", customerName: null, area: null }));
  const people: SearchResult[] = drivers
    .filter((d) => d.name.toLowerCase().includes(q) || (digits.length >= 4 && digits.length === q.replace(/[\s()+-]/g, "").length && digitsOf(d.phone ?? "").includes(digits.replace(/^0/, ""))))
    .map((d) => ({ kind: "driver", id: d.driver.id, name: d.name, status: d.status }));
  return [...orders, ...people].slice(0, LIMIT);
}

/**
 * Local results with the server's added after them, each order once. An order the server found by
 * its number too takes the server's customer name and area.
 */
export function mergeResults(local: SearchResult[], remote: OrderHit[]): SearchResult[] {
  const out = local.map((r) => {
    if (r.kind !== "order") return r;
    const hit = remote.find((h) => h.taskId === r.id);
    return hit ? { ...r, customerName: hit.customerName, area: hit.area } : r;
  });
  for (const h of remote) {
    if (out.some((r) => r.kind === "order" && r.id === h.taskId)) continue;
    out.push({ kind: "order", id: h.taskId, ref: h.orderRef, why: h.match, customerName: h.customerName, area: h.area });
  }
  return out.slice(0, LIMIT);
}

/** An order dragged onto a driver, judged before anything is sent. */
export type DropVerdict =
  /** Crumb's pick, or as good: arrives inside the SLA and holds nobody up. Crumb's pick can still have harms when every choice does. */
  | { kind: "ok"; candidate: Candidate; best: Candidate | null; harms: Harm[] }
  /** Possible, but worse than Crumb's pick in the ways listed. */
  | { kind: "not_recommended"; candidate: Candidate; best: Candidate | null; harms: Harm[] }
  /** Crumb can't give the driver this order, and why. */
  | { kind: "excluded"; reason: ExclusionReason | "off_shift"; best: Candidate | null };

export type Harm = { code: "late"; minutes: number } | { code: "delays_others"; minutes: number } | { code: "slower"; minutes: number } | { code: "changes_locked_run" };

/** Arriving this many minutes after Crumb's pick (still inside the SLA) is a cost worth saying. */
export const SLOWER_MINUTES = 5;

const minutesBetween = (a: string, b: string) => Math.round((new Date(a).getTime() - new Date(b).getTime()) / 60_000);

/**
 * What dropping the order on this driver would do, against Crumb's own pick: arriving late, holding
 * up the driver's other orders, arriving well after Crumb's pick, or changing a run the driver has
 * already been given. It explains rather than blocks: only a driver Crumb rules out can't be chosen.
 */
export function dropVerdict(rec: Recommendation, driverId: string): DropVerdict {
  const best = rec.candidates.find((c) => c.recommended) ?? rec.candidates[0] ?? null;
  const candidate = rec.candidates.find((c) => c.driverId === driverId);
  if (!candidate) {
    const out = rec.excluded.find((e) => e.driverId === driverId);
    return { kind: "excluded", reason: out?.reason ?? "off_shift", best };
  }
  const harms: Harm[] = [];
  if (candidate.marginMinutes < 0) harms.push({ code: "late", minutes: Math.max(1, Math.round(-candidate.marginMinutes)) });
  if (candidate.otherDelayMinutes >= 1) harms.push({ code: "delays_others", minutes: Math.round(candidate.otherDelayMinutes) });
  if (best && best.driverId !== driverId) {
    const slower = minutesBetween(candidate.deliveredAt, best.deliveredAt);
    if (slower >= SLOWER_MINUTES && candidate.marginMinutes >= 0) harms.push({ code: "slower", minutes: slower });
  }
  if (candidate.tradeoffs.some((f) => f.code === "changes_locked_run")) harms.push({ code: "changes_locked_run" });
  return { kind: harms.length && !candidate.recommended ? "not_recommended" : "ok", candidate, best, harms };
}

/** The drag's payload type, so the console accepts only its own orders. */
export const DRAG_TYPE = "application/x-crumb-order";

/**
 * What makes something a place to drop a dragged order: a driver marker on the map or a driver in
 * the panel. Anything else dragged over it (text, files) is left to the browser.
 */
export function dropOn(driverId: string, onDrop: (driverId: string, taskId: string) => void) {
  return {
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      const taskId = e.dataTransfer.getData(DRAG_TYPE);
      if (!taskId) return;
      e.preventDefault();
      onDrop(driverId, taskId);
    },
  };
}
