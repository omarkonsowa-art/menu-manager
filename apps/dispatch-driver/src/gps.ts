import { useEffect, useRef, useState } from "react";
import { api, ApiError, type LocationPoint } from "./api";

/*
 * Operational GPS (Driver App PRD sections 65 to 70): the phone shares its position only while
 * the driver is on shift and working, and stops the moment the shift ends or a break starts.
 * Points are taken as the phone reports them, thinned out, and uploaded in small batches; each
 * keeps the time it was taken, so a batch that waited for signal still lands at the right time.
 */

/** What the driver sees about location sharing. */
export type GpsState = "starting" | "sharing" | "denied" | "unavailable" | "weak";

/** Keep a point when this long has passed since the last kept one, or the phone moved this far. */
const MIN_GAP_MS = 10_000;
const MIN_MOVE_M = 30;
/** How often kept points go up. */
const UPLOAD_MS = 15_000;
/** Points held while uploads fail; the oldest go first once it's full. */
const MAX_BUFFER = 500;
/** Worse than this is still sent, but the driver is told the signal is weak. */
const POOR_ACCURACY_M = 100;

function metres(a: LocationPoint, b: LocationPoint) {
  const rad = Math.PI / 180;
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  const y = (b.lat - a.lat) * rad;
  return Math.sqrt(x * x + y * y) * 6_371_000;
}

/**
 * Shares the phone's location while `on` is true. `onOffShift` runs when the API says the driver
 * is no longer on shift (ended from the console, say), so the app can reload what it shows.
 */
export function useGps(on: boolean, onOffShift: () => void): GpsState {
  const [state, setState] = useState<GpsState>("starting");
  const offShift = useRef(onOffShift);
  offShift.current = onOffShift;

  useEffect(() => {
    if (!on) return;
    if (!("geolocation" in navigator)) {
      setState("unavailable");
      return;
    }
    setState("starting");
    let buffer: LocationPoint[] = [];
    let last: LocationPoint | null = null;
    let sending = false;
    let stopped = false;

    const upload = async () => {
      if (sending || !buffer.length || stopped) return;
      sending = true;
      const batch = buffer;
      buffer = [];
      try {
        await api.sendLocations(batch);
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          // Not on shift any more: nothing is kept, so stop holding points.
          offShift.current();
        } else if (!(err instanceof ApiError && err.status === 400)) {
          // No signal or a hiccup: keep the points for the next try.
          buffer = [...batch, ...buffer].slice(-MAX_BUFFER);
        }
      } finally {
        sending = false;
      }
    };

    const watch = navigator.geolocation.watchPosition(
      (pos) => {
        const point: LocationPoint = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyM: Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null,
          heading: pos.coords.heading != null && Number.isFinite(pos.coords.heading) ? pos.coords.heading : null,
          speedKmh: pos.coords.speed != null && Number.isFinite(pos.coords.speed) ? Math.round(pos.coords.speed * 3.6) : null,
          recordedAt: new Date(pos.timestamp).toISOString(),
        };
        setState(point.accuracyM != null && point.accuracyM > POOR_ACCURACY_M ? "weak" : "sharing");
        const first = !last;
        if (last && pos.timestamp - Date.parse(last.recordedAt) < MIN_GAP_MS && metres(last, point) < MIN_MOVE_M) return;
        last = point;
        buffer = [...buffer, point].slice(-MAX_BUFFER);
        // The first fix goes up at once, so the dispatcher sees the driver as soon as the shift starts.
        if (first) void upload();
      },
      (err) => setState(err.code === err.PERMISSION_DENIED ? "denied" : "unavailable"),
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 },
    );
    const timer = setInterval(() => void upload(), UPLOAD_MS);
    // Going to the background may be the last chance to send for a while.
    const onHidden = () => document.visibilityState === "hidden" && void upload();
    document.addEventListener("visibilitychange", onHidden);

    return () => {
      void upload();
      stopped = true;
      navigator.geolocation.clearWatch(watch);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [on]);

  return state;
}
