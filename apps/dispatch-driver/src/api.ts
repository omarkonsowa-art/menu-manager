/** The driver app's calls to /api/driver/*. The sign-in cookie rides along on its own (same origin). */

export interface Branch {
  id: string;
  nameEn: string;
  nameAr: string;
}

export interface Home {
  driver: { id: string; name: string; vehicle: string; homeBranchId: string };
  /** Home branch first. */
  branches: Branch[];
  shift: { id: string; state: "on_shift" | "on_break"; branchId: string; startedAt: string } | null;
}

/** One GPS fix. `recordedAt` is when the phone took it, not when it was sent. */
export interface LocationPoint {
  lat: number;
  lng: number;
  accuracyM: number | null;
  heading: number | null;
  speedKmh: number | null;
  recordedAt: string;
}

export type DeliveryState = "planning" | "assigned" | "at_pickup" | "picked_up" | "at_customer" | "delivered" | "failed" | "cancelled";

export interface RunTask {
  id: string;
  version: number;
  state: DeliveryState;
  orderRef: string;
}

/** One stop of a run: a pickup at a branch, or a drop-off at one customer. Money is in piasters. */
export interface Stop {
  id: string;
  sequence: number;
  kind: "pickup" | "dropoff";
  arrivedAt: string | null;
  completedAt: string | null;
  branch?: { id: string; nameEn: string; nameAr: string; address: string | null; lat: number | null; lng: number | null };
  tasks?: RunTask[];
  task?: RunTask & { codAmount: number; paymentType: string | null; total: number; pinNeeded: boolean; notes: string | null };
  customer?: { name: string | null; phone: string | null };
  address?: { text: string | null; area: string | null; notes: string | null; lat: number | null; lng: number | null; instructions: { floor?: string; apartment?: string; landmark?: string; callOnArrival?: boolean } };
}

export interface Run {
  id: string;
  state: "locked" | "active";
  version: number;
  stops: Stop[];
}

export type TaskStep = "ARRIVE_PICKUP" | "PICK_UP" | "ARRIVE_CUSTOMER" | "COMPLETE_DELIVERY";

export type OrderIssue = "not_ready" | "customer_unreachable" | "wrong_location" | "payment_problem" | "order_damaged";
export type DriverIssue = "vehicle_problem" | "accident";

export type ShiftAction = "START_BREAK" | "END_BREAK" | "END_SHIFT";

/** A refused call. The app words it from the status, in the driver's language. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/driver${path}`, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "offline");
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, json.error ?? res.statusText);
  return json;
}

export const api = {
  signIn: (phone: string, pin: string) => call<{ ok: true }>("POST", "/auth/login", { phone, pin }),
  signOut: () => call<{ ok: true }>("POST", "/auth/logout"),
  me: () => call<Home>("GET", "/me"),
  startShift: (branchId: string) => call<Home>("POST", "/shift", { branchId }),
  shiftAction: (action: ShiftAction) => call<Home>("POST", "/shift/actions", { action }),
  runs: () => call<{ runs: Run[] }>("GET", "/runs"),
  /** One step, named by its operation id and the time the driver tapped. `conflict`: it came too late and dispatch was told. */
  taskStep: (taskId: string, action: TaskStep, opId: string, occurredAt: string, pin?: string) =>
    call<{ state?: DeliveryState; version?: number; conflict?: boolean }>("POST", `/tasks/${taskId}/actions`, { action, opId, occurredAt, pin }),
  reportIssue: (issue: OrderIssue | DriverIssue, deliveryTaskId?: string, note?: string) => call<{ id: number; state: string }>("POST", "/issues", { issue, deliveryTaskId, note }),
  cash: () => call<{ held: number; pending: number }>("GET", "/cash"),
  sendLocations: (points: LocationPoint[]) => call<{ recorded: number }>("POST", "/locations", { points }),
};

/**
 * Follows the driver's live updates: `onChange` whenever dispatch changes their runs or shift (or
 * after reconnecting, when something may have been missed), `onState` as the socket opens and
 * drops. Reconnects with a growing wait; returns a function that stops it.
 */
export function followLive(onChange: () => void, onState: (live: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let retry = 1000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ping: ReturnType<typeof setInterval> | undefined;
  const open = () => {
    if (stopped) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/api/driver/live`);
    ws.onopen = () => {
      retry = 1000;
      onState(true);
      ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send("ping"), 30_000);
    };
    ws.onmessage = (e) => {
      const m = (() => {
        try {
          return JSON.parse(String(e.data)) as { type?: string };
        } catch {
          return null;
        }
      })();
      // "hello" and "reset" also mean: load afresh, something may have been missed.
      if (m && (m.type === "changed" || m.type === "reset" || m.type === "hello")) onChange();
    };
    ws.onclose = (e) => {
      clearInterval(ping);
      onState(false);
      // 4001: the hour is up, come back through the API, which checks the session again.
      if (stopped) return;
      timer = setTimeout(open, e.code === 4001 ? 0 : retry);
      retry = Math.min(retry * 2, 60_000);
    };
  };
  open();
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearInterval(ping);
    ws?.close();
  };
}
