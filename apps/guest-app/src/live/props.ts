import type { Tracking } from "../api";
import type { Strings } from "../i18n";

/**
 * What the iOS Live Activity and the Android live notification draw. Same shape as liveProps() in
 * apps/api/src/customer-push.ts, so the server's pushes and the app's own updates look alike.
 */
export interface LiveProps {
  number: string;
  status: Tracking["status"];
  title: string;
  body: string;
  step: number;
  steps: number;
  etaEarliest: string | null;
  etaLatest: string | null;
  driver: string | null;
  pin: string | null;
  rtl: boolean;
}

const clock = (iso: string, lang: "ar" | "en") => new Date(iso).toLocaleTimeString(lang === "ar" ? "ar-EG" : "en-GB", { hour: "numeric", minute: "2-digit" });

/** Builds the props from the tracking view while the app is open. */
export function livePropsFrom(v: Tracking, t: Strings, lang: "ar" | "en"): LiveProps {
  const going = !["delivered", "failed", "cancelled"].includes(v.status);
  const parts: string[] = [];
  if (going && v.eta) parts.push(t.eta(clock(v.eta.earliest, lang), clock(v.eta.latest, lang)));
  if (going && v.driver?.firstName && (v.status === "on_the_way" || v.status === "arriving")) parts.push(t.driverIs(v.driver.firstName));
  return {
    number: v.order.number,
    status: v.status,
    title: t.status[v.status],
    body: parts.join(" · ") || `${t.number} ${v.order.number}`,
    step: v.step,
    steps: v.timeline.length,
    etaEarliest: v.eta?.earliest ?? null,
    etaLatest: v.eta?.latest ?? null,
    driver: v.driver?.firstName ?? null,
    pin: going ? v.pin : null,
    rtl: lang === "ar",
  };
}

export const FINAL_STATUSES = ["delivered", "failed", "cancelled"] as const;
export const isFinal = (s: string) => (FINAL_STATUSES as readonly string[]).includes(s);
