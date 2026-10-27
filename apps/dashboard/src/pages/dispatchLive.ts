/*
 * The console's live data, apart from React (vault: specs/Crumb Dispatch console layout, section 15,
 * "Real-time and state safeguards"). GPS goes to its own store that only the map reads, so a driver
 * moving never reloads or re-renders the queue and panel. Every other change reloads the console's
 * lists, with bursts folded into one reload and never two at once. Plain code so tests can check it.
 */
import { isFree, type DispatchDriver, type DispatchTask } from "./dispatchModel";

export type Position = NonNullable<DispatchDriver["location"]>;

/** Each driver's newest GPS point from the live socket (driverId → position). */
export interface Positions {
  get(): ReadonlyMap<string, Position>;
  /** Keeps the point unless the store already has a newer one for the driver. */
  put(driverId: string, p: Position): void;
  clear(): void;
  subscribe(listener: () => void): () => void;
}

export function createPositions(): Positions {
  let all = new Map<string, Position>();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((l) => l());
  return {
    get: () => all,
    put(driverId, p) {
      const prev = all.get(driverId);
      if (prev && prev.recordedAt >= p.recordedAt) return;
      // A new map each time, so whoever reads it can tell something moved.
      all = new Map(all).set(driverId, p);
      changed();
    },
    clear() {
      if (!all.size) return;
      all = new Map();
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** A "driver.location" message from the branch topic as a position, or null when it isn't one. */
export function positionFrom(m: Record<string, unknown>): { driverId: string; position: Position } | null {
  if (m.type !== "driver.location" || typeof m.driverId !== "string" || typeof m.lat !== "number" || typeof m.lng !== "number" || typeof m.recordedAt !== "string") return null;
  return { driverId: m.driverId, position: { lat: m.lat, lng: m.lng, heading: typeof m.heading === "number" ? m.heading : null, recordedAt: m.recordedAt } };
}

/** The drivers with any newer GPS point from the socket in place of the one they were loaded with. */
export function withPositions(drivers: DispatchDriver[], positions: ReadonlyMap<string, Position>): DispatchDriver[] {
  if (!positions.size) return drivers;
  return drivers.map((d) => {
    const p = positions.get(d.driver.id);
    return p && (!d.location || d.location.recordedAt < p.recordedAt) ? { ...d, location: p } : d;
  });
}

/**
 * Folds reload requests together: the first waits `delayMs` for others to join it, and a request
 * while a reload runs makes one more after it, so the newest state always lands last.
 */
export function createRefresher(load: () => Promise<unknown>, delayMs = 300) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  let stopped = false;
  const run = async () => {
    timer = undefined;
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await load();
    } catch {
      // The console shows the load's own error; the next change or the safety net tries again.
    } finally {
      running = false;
    }
    if (again && !stopped) {
      again = false;
      request();
    }
  };
  const request = () => {
    if (stopped) return;
    if (running) again = true;
    else timer ??= setTimeout(() => void run(), delayMs);
  };
  return {
    request,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/**
 * Why an assignment was refused, read from the console after it reloaded: an order someone else
 * just assigned (or that left the queue), a driver just given another run (or who went off), or
 * null when the server's own message says it better.
 */
export type AssignConflict = { kind: "order_assigned" | "order_gone"; order: string } | { kind: "driver_on_run" | "driver_away"; driver: string } | null;

export function assignConflict(taskIds: string[], driverId: string, before: DispatchTask[], after: { tasks: DispatchTask[]; drivers: DispatchDriver[] }): AssignConflict {
  for (const id of taskIds) {
    const now = after.tasks.find((x) => x.task.id === id);
    if (now?.task.deliveryState === "planning") continue;
    const was = now ?? before.find((x) => x.task.id === id);
    // The queue's way of naming it ("#1042").
    const order = `#${was ? (was.order.externalRef ?? was.order.id.slice(-6)) : id.slice(-6)}`;
    return { kind: now ? "order_assigned" : "order_gone", order };
  }
  const d = after.drivers.find((x) => x.driver.id === driverId);
  if (!d || isFree(d)) return null;
  return { kind: d.run ? "driver_on_run" : "driver_away", driver: d.name };
}

/** The server's "someone else changed this first" answers, which reloading fixes. */
export const isStale = (status: number | undefined, message: string) => status === 409 && /Refresh and try again/.test(message);
