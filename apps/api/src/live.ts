import { AsyncLocalStorage } from "node:async_hooks";
import type { MiddlewareHandler } from "hono";
import type { CrumbEvent } from "@crumb/core";
import type { AppEnv, Ctx } from "./env";

/**
 * Crumb Dispatch live updates (milestone step 5). The apps/dispatch-live Worker keeps one Durable
 * Object per topic with its open WebSockets; this side decides who may listen and publishes
 * after each committed change. Topics: `branch:<id>` (dispatcher console), `driver:<id>` (driver
 * app) and `track:<taskId>` (customer tracking). A driver or track topic only ever hears "changed":
 * the app reloads its own filtered view, so nothing about other drivers or customers goes out on it.
 */

/** One update. `ephemeral` ones (GPS) reach whoever listens now and are never replayed. */
export interface LiveMessage {
  type: string;
  ephemeral?: boolean;
  [key: string]: unknown;
}

export interface LiveUpdates {
  publish(topic: string, messages: LiveMessage[]): Promise<void>;
  /** Hands a WebSocket upgrade to the topic. Call only after checking the person may listen. */
  connect(topic: string, request: Request): Promise<Response>;
}

/** Live updates through the DISPATCH_LIVE service binding (apps/dispatch-live). */
export function liveUpdatesFrom(service: Fetcher): LiveUpdates {
  const at = (topic: string, action: string) => `https://dispatch-live/topics/${encodeURIComponent(topic)}/${action}`;
  return {
    async publish(topic, messages) {
      const res = await service.fetch(at(topic, "publish"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages }) });
      if (!res.ok) throw new Error(`Live publish to ${topic} answered ${res.status}`);
    },
    connect(topic, request) {
      // Only the upgrade itself goes on: the session cookie and tokens stay with the API.
      const headers = new Headers();
      for (const [k, v] of request.headers) if (k === "upgrade" || k === "connection" || k.startsWith("sec-websocket-")) headers.set(k, v);
      const since = new URL(request.url).searchParams.get("since");
      return service.fetch(at(topic, "connect") + (since === null ? "" : `?since=${encodeURIComponent(since)}`), { headers });
    },
  };
}

interface Scope {
  branches: Set<string>;
  /** Delivery tasks whose customer tracking page should reload; `gps` when only the driver moved. */
  tasks: Map<string, "changed" | "gps">;
  events: CrumbEvent[];
  locations: Map<string, LiveMessage>;
  /** Drivers whose app should reload: their shift changed, or (found after commit) their runs did. */
  drivers: Set<string>;
}
const scope = new AsyncLocalStorage<Scope>();

/** The branches a dispatch change touched (the ones its permission check covered). */
export function noteBranches(ids: Iterable<string>) {
  const s = scope.getStore();
  if (s) for (const id of ids) s.branches.add(id);
}

/** Delivery tasks a change touched, for their tracking pages. `gps` ones only had their driver move. */
export function noteTasks(ids: Iterable<string>, kind: "changed" | "gps" = "changed") {
  const s = scope.getStore();
  if (s) for (const id of ids) if (s.tasks.get(id) !== "changed") s.tasks.set(id, kind);
}

/** Drivers whose app should reload what it shows, beyond the ones whose orders changed. */
export function noteDrivers(ids: Iterable<string>) {
  const s = scope.getStore();
  if (s) for (const id of ids) s.drivers.add(id);
}

/** Events a dispatch change recorded; published to their branch once the change has committed. */
export function noteEvents(events: CrumbEvent[]) {
  scope.getStore()?.events.push(...events);
}

/** A driver's newest GPS point, for the map. A GPS post changes nothing else, so it sends no "changed". */
export function noteLocation(driverId: string, point: { lat: number; lng: number; recordedAt: string; heading?: number | null; speedKmh?: number | null; accuracyM?: number | null }) {
  const s = scope.getStore();
  const prev = s?.locations.get(driverId);
  if (!s || (prev && String(prev.recordedAt) > point.recordedAt)) return;
  s.locations.set(driverId, { type: "driver.location", ephemeral: true, driverId, lat: point.lat, lng: point.lng, heading: point.heading ?? null, speedKmh: point.speedKmh ?? null, accuracyM: point.accuracyM ?? null, recordedAt: point.recordedAt });
}

/** What each branch and tracking topic hears about one request. */
export function messagesFor(s: Scope): Map<string, LiveMessage[]> {
  const out = new Map<string, LiveMessage[]>();
  const branches = new Set([...s.branches, ...s.events.flatMap((e) => (e.branchId ? [e.branchId] : []))]);
  const gpsOnly = s.locations.size > 0 && !s.events.length;
  for (const branchId of branches) {
    const messages: LiveMessage[] = [...s.locations.values()];
    // Listeners reload what they show; the events say what happened, for those who can use it.
    if (!gpsOnly) messages.push({ type: "changed", branchId, events: s.events.filter((e) => !e.branchId || e.branchId === branchId) });
    if (messages.length) out.set(`branch:${branchId}`, messages);
  }
  const tasks = new Map(s.tasks);
  for (const e of s.events) {
    const taskId = (e.metadata as { deliveryTaskId?: unknown } | undefined)?.deliveryTaskId;
    if (typeof taskId === "string") tasks.set(taskId, "changed");
  }
  // A driver moving is worth a reload of the map, but not a replay to a page that reconnects later.
  for (const [taskId, kind] of tasks) out.set(`track:${taskId}`, [kind === "gps" ? { type: "changed", ephemeral: true } : { type: "changed" }]);
  for (const driverId of s.drivers) out.set(`driver:${driverId}`, [{ type: "changed" }]);
  return out;
}

/** Orders a request changed (not just moved on the map), whose drivers may need to hear about it. */
export function changedTasks(s: Scope): string[] {
  const ids = new Set([...s.tasks].filter(([, kind]) => kind === "changed").map(([id]) => id));
  for (const e of s.events) {
    const taskId = (e.metadata as { deliveryTaskId?: unknown } | undefined)?.deliveryTaskId;
    if (typeof taskId === "string") ids.add(taskId);
  }
  return [...ids];
}

/**
 * Finds the drivers a change concerns from the orders it changed: who carries them now, and who
 * just lost them. Given the orders and when the request started. Runs after the change committed.
 */
export type DriversOf = (taskIds: string[], since: Date) => Promise<string[]>;

/**
 * Around every dispatch change: collects what it touched, and once it has answered without an
 * error (so its transaction committed) publishes to each branch's topic. Publishing never fails
 * the change: a listener that missed it catches up with `?since=` or reloads on "reset".
 */
export function liveChanges(live: LiveUpdates | undefined, driversOf?: DriversOf, afterChange?: AfterChange): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if ((!live && !afterChange) || c.req.method === "GET") return next();
    const s: Scope = { branches: new Set(), tasks: new Map(), events: [], locations: new Map(), drivers: new Set() };
    const started = new Date();
    await scope.run(s, next);
    if (c.res.status >= 400) return;
    const changed = changedTasks(s);
    // Customer pushes read the database now (the connection closes with the response); their sends run on.
    let pushes: Promise<void> | null = null;
    if (afterChange && changed.length) {
      try {
        pushes = (await afterChange(changed)).sends;
      } catch (e) {
        console.error(`Working out customer pushes failed: ${(e as Error).message}`);
      }
    }
    if (!live) return pushes ? keepRunning(c, pushes) : undefined;
    if (driversOf && changed.length) {
      try {
        for (const id of await driversOf(changed, started)) s.drivers.add(id);
      } catch (e) {
        console.error(`Finding drivers to tell failed: ${(e as Error).message}`);
      }
    }
    const work = Promise.all([
      ...[...messagesFor(s)].map(([topic, messages]) => live.publish(topic, messages).catch((e) => console.error(`Live update to ${topic} failed: ${(e as Error).message}`))),
      ...(pushes ? [pushes] : []),
    ]);
    await keepRunning(c, work);
  };
}

/** Called with the orders a committed change touched; returns the sends still running. */
export type AfterChange = (taskIds: string[]) => Promise<{ sends: Promise<void> }>;

/** On Workers the work goes on after the response (waitUntil); elsewhere (local dev, tests) it's awaited. */
async function keepRunning(c: Ctx, work: Promise<unknown>) {
  let ctx: { waitUntil(p: Promise<unknown>): void } | undefined;
  try {
    ctx = c.executionCtx;
  } catch {
    // Not on Workers.
  }
  if (ctx) ctx.waitUntil(work);
  else await work;
}
