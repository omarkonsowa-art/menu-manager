import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { ApiError, FINAL, fetchTracking, trackingSocketUrl, type Tracking } from "./api";

export type TrackState =
  | { kind: "loading" }
  | { kind: "ready"; data: Tracking; offline: boolean }
  | { kind: "ended" }
  | { kind: "error" };

/**
 * Follows one order live. The WebSocket only says "changed", then the view is fetched again; it
 * reconnects with growing waits, a slow poll covers a socket that never opens, and coming back to
 * the app refreshes at once. Stops once the order is delivered, failed or cancelled.
 */
export function useTracking(token: string | null | undefined, onStatus?: (t: Tracking) => void): TrackState {
  const [state, setState] = useState<TrackState>({ kind: "loading" });
  const last = useRef<Tracking | null>(null);
  const done = useRef(false);
  const notify = useRef(onStatus);
  notify.current = onStatus;

  const load = useCallback(
    async (reload: boolean) => {
      if (!token) return;
      try {
        const data = await fetchTracking(token, reload);
        last.current = data;
        done.current = FINAL.includes(data.status);
        notify.current?.(data);
        setState({ kind: "ready", data, offline: false });
      } catch (e) {
        if (e instanceof ApiError && (e.status === 404 || e.status === 410)) {
          done.current = true;
          setState({ kind: "ended" });
        } else setState(last.current ? { kind: "ready", data: last.current, offline: true } : { kind: "error" });
      }
    },
    [token],
  );

  useEffect(() => {
    if (!token) return;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let wait = 2_000;
    let closed = false;

    const connect = () => {
      if (closed || done.current) return;
      try {
        socket = new WebSocket(trackingSocketUrl(token));
      } catch {
        return schedule();
      }
      socket.onopen = () => (wait = 2_000);
      socket.onmessage = (m) => {
        if (typeof m.data === "string" && m.data.includes("changed")) void load(true);
      };
      socket.onclose = () => {
        socket = null;
        schedule();
      };
    };
    const schedule = () => {
      if (closed || done.current) return;
      retry = setTimeout(() => {
        void load(true);
        connect();
      }, wait);
      wait = Math.min(wait * 2, 60_000);
    };

    void load(false).then(connect);
    const poll = setInterval(() => !done.current && void load(true), 45_000);
    const app = AppState.addEventListener("change", (s) => {
      if (s === "active" && !done.current) {
        void load(true);
        if (!socket) connect();
      }
    });
    return () => {
      closed = true;
      clearInterval(poll);
      if (retry) clearTimeout(retry);
      app.remove();
      socket?.close();
    };
  }, [token, load]);

  return token ? state : { kind: "ended" };
}
