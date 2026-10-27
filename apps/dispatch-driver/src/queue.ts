import { api, ApiError, type DeliveryState, type Home, type Run, type TaskStep } from "./api";

/*
 * Working without signal (Driver App PRD sections 71 to 76). Each tap becomes a step with its own
 * operation id and the time it was taken, saved on the phone before anything is sent. Steps go up
 * in order; one that can't reach Crumb waits, with the ones after it, until the signal is back.
 * The last runs and home screen are kept too, so the run stays on screen offline.
 */

export interface QueuedStep {
  opId: string;
  taskId: string;
  action: TaskStep;
  occurredAt: string;
  pin?: string;
}

const QUEUE = "crumb-driver:queue";
const RUNS = "crumb-driver:runs";
const HOME = "crumb-driver:home";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: steps still go up while there's signal */
  }
}

export const queued = () => read<QueuedStep[]>(QUEUE, []);
export const savedRuns = () => read<Run[] | null>(RUNS, null);
export const saveRuns = (runs: Run[]) => write(RUNS, runs);
export const savedHome = () => read<Home | null>(HOME, null);
export const saveHome = (home: Home | null) => write(HOME, home);

/** Signing out forgets everything kept for this driver. */
export function forgetAll() {
  write(QUEUE, null);
  write(RUNS, null);
  write(HOME, null);
}

export const opId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

/** Saves a tap as a step to send, timed now. */
export function enqueue(step: Omit<QueuedStep, "opId" | "occurredAt">): QueuedStep {
  const s: QueuedStep = { ...step, opId: opId(), occurredAt: new Date().toISOString() };
  write(QUEUE, [...queued(), s]);
  return s;
}

const AFTER: Record<TaskStep, DeliveryState> = { ARRIVE_PICKUP: "at_pickup", PICK_UP: "picked_up", ARRIVE_CUSTOMER: "at_customer", COMPLETE_DELIVERY: "delivered" };

/** The runs as they'll be once the waiting steps reach Crumb, so the screen moves on offline. */
export function withQueued(runs: Run[], steps = queued()): Run[] {
  if (!steps.length) return runs;
  const state = new Map(steps.map((s) => [s.taskId, AFTER[s.action]]));
  return runs.map((r) => ({
    ...r,
    stops: r.stops.map((s) => ({
      ...s,
      tasks: s.tasks?.map((t) => (state.has(t.id) ? { ...t, state: state.get(t.id)! } : t)),
      task: s.task && state.has(s.task.id) ? { ...s.task, state: state.get(s.task.id)! } : s.task,
    })),
  }));
}

export interface FlushResult {
  /** Steps still waiting for signal. */
  waiting: number;
  /** Steps Crumb refused (the run changed, or a wrong PIN), already dropped from the queue. */
  refused: { step: QueuedStep; status: number; message: string }[];
  /** Steps that came too late and went to dispatch as a clash. */
  conflicts: number;
}

let flushing: Promise<FlushResult> | null = null;

/** Sends waiting steps in order. Safe to call often: one flush runs at a time. */
export function flush(): Promise<FlushResult> {
  // Cleared once settled, never inside: with nothing to send it settles before it's even stored.
  flushing ??= send().finally(() => {
    flushing = null;
  });
  return flushing;
}

async function send(): Promise<FlushResult> {
  const out: FlushResult = { waiting: 0, refused: [], conflicts: 0 };
  for (const step of queued()) {
    try {
      const r = await api.taskStep(step.taskId, step.action, step.opId, step.occurredAt, step.pin);
      if (r.conflict) out.conflicts++;
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      // No signal, or Crumb having a moment: keep it (and everything after it) for later.
      if (status === 0 || status >= 500 || status === 429 || status === 401) break;
      out.refused.push({ step, status, message: (err as Error).message });
    }
    write(QUEUE, queued().filter((s) => s.opId !== step.opId));
  }
  out.waiting = queued().length;
  return out;
}
