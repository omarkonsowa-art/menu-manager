/** The tracking page's calls to /api/track/<token>. The token in the page's address is the only key. */

export type Status = "confirmed" | "preparing" | "ready" | "driver_assigned" | "on_the_way" | "arriving" | "arrived" | "delivered" | "failed" | "cancelled";
export type Notice = "delayed" | "driver_trying_to_reach_you" | "driver_cant_find_you" | "unexpected_delay" | "other_delivery_first" | "location_unavailable" | "confirming_location" | "share_location" | "coming";
export type Rating = "great" | "okay" | "not_good";
/** Mirrors FEEDBACK_REASONS in @crumb/dispatch: what each answer offers. */
export const REASONS = {
  great: [],
  okay: ["food", "delivery", "packaging", "missing_item", "service", "other"],
  not_good: ["food_quality", "temperature", "missing_item", "wrong_item", "packaging", "late_delivery", "driver", "payment", "other"],
} as const;
export type Reason = (typeof REASONS)[keyof typeof REASONS][number];
export interface Instructions {
  floor?: string;
  apartment?: string;
  landmark?: string;
  callOnArrival?: boolean;
}
export interface LatLng {
  lat: number;
  lng: number;
}

/** Mirrors TrackingView in apps/api/src/dispatch-track.ts. */
export interface Tracking {
  brand: { name: { en: string; ar: string }; accent: string | null; defaultLocale: string; currency: string };
  branch: { name: { en: string; ar: string }; phone: string | null; whatsapp: string | null };
  order: {
    number: string;
    placedAt: string;
    items: { name: string; quantity: number; options: string[] }[];
    total: number;
    payment: { kind: "paid" | "cash" | "card"; amountDue: number } | null;
  };
  status: Status;
  step: number;
  timeline: Status[];
  notices: Notice[];
  eta: { earliest: string; latest: string } | null;
  deliveredAt: string | null;
  driver: { firstName: string | null; vehicle: "motorbike" | "car" | "bicycle" | "on_foot"; phone: string | null } | null;
  map: { driver: (LatLng & { approximate: boolean; recordedAt: string }) | null; destination: LatLng | null } | null;
  can: { shareLocation: boolean; editInstructions: boolean; sayComing: boolean };
  instructions: Instructions;
  pin: string | null;
  feedback: { askAt: string | null; given: Rating | null };
  updatedAt: string;
}

/** The token from /t/<token>, or null on any other address. */
export const tokenFromPath = (path: string): string | null => path.match(/^\/t\/([A-Za-z0-9_-]{20,100})\/?$/)?.[1] ?? null;

export class ApiError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

export async function loadTracking(token: string, reload: boolean): Promise<Tracking> {
  let res: Response;
  try {
    res = await fetch(`/api/track/${token}${reload ? "?reload=1" : ""}`, { cache: "no-store", credentials: "omit" });
  } catch {
    throw new ApiError(0);
  }
  if (!res.ok) throw new ApiError(res.status);
  return (await res.json()) as Tracking;
}

async function send<T>(method: string, token: string, path: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/track/${token}/${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store", credentials: "omit" });
  } catch {
    throw new ApiError(0);
  }
  if (!res.ok) throw new ApiError(res.status);
  return (await res.json()) as T;
}

/** Shares where the customer is. "pending" means the restaurant confirms it first. */
export const sendLocation = (token: string, point: LatLng & { accuracyM?: number }) => send<{ outcome: "applied" | "pending"; view: Tracking }>("POST", token, "location", point);
export const saveInstructions = (token: string, i: Instructions) => send<Tracking>("PUT", token, "instructions", i);
export const sayComing = (token: string) => send<Tracking>("POST", token, "coming", {});
export const sendFeedback = (token: string, f: { rating: Rating; reasons: Reason[]; comment: string }) => send<Tracking>("POST", token, "feedback", f);

/** The order's live socket: calls onChange on every update, and onState as it connects and drops. */
export function followLive(token: string, onChange: (ephemeral: boolean) => void, onState: (live: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let retry = 1000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ping: ReturnType<typeof setInterval> | undefined;
  const open = () => {
    if (stopped) return;
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/api/track/${token}/live`);
    ws.onopen = () => {
      retry = 1000;
      onState(true);
      ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send("ping"), 30_000);
    };
    ws.onmessage = (e) => {
      const m = (() => {
        try {
          return JSON.parse(String(e.data)) as { type?: string; seq?: number };
        } catch {
          return null;
        }
      })();
      // "hello" and "reset" also mean: load the view afresh, something may have been missed.
      if (m && (m.type === "changed" || m.type === "reset" || m.type === "hello")) onChange(m.type === "changed" && m.seq === undefined);
    };
    ws.onclose = (e) => {
      clearInterval(ping);
      onState(false);
      // 4001: the hour is up, come back through the API. A gone link (410/404) won't upgrade: the poll notices.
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
