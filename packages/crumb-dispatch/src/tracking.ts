/**
 * Customer tracking (vault: specs/Crumb Dispatch Customer PRD). Pure rules: how the internal
 * kitchen, delivery and exception states read to the customer, the ETA range they see, and how
 * precisely they see the driver. The API loads the data; nothing here knows about other customers.
 */

import { haversineMeters, type LatLng } from "./maps";
import type { PinRule } from "./settings";
import type { DeliveryState, KitchenState } from "./states";

/** What the customer is told (section 9). Soft assignments never show: only a locked run is "driver assigned". */
export const CUSTOMER_STATUSES = ["confirmed", "preparing", "ready", "driver_assigned", "on_the_way", "arriving", "arrived", "delivered", "failed", "cancelled"] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

/** The steps on the page's timeline (section 8). */
export const TIMELINE = ["confirmed", "preparing", "driver_assigned", "on_the_way", "delivered"] as const;

/** "Arriving" once the driver is this close in time (section 9). */
export const ARRIVING_MINUTES = 5;
/** Farther than this the driver's position is rounded to about 100 m (section 17). */
export const EXACT_WITHIN_METERS = 1000;

export function customerStatus(t: { deliveryState: DeliveryState; kitchenState: KitchenState }, minutesAway: number | null): CustomerStatus {
  switch (t.deliveryState) {
    case "cancelled":
    case "failed":
    case "delivered":
      return t.deliveryState;
    case "at_customer":
      return "arrived";
    case "picked_up":
      return minutesAway !== null && minutesAway <= ARRIVING_MINUTES ? "arriving" : "on_the_way";
    case "assigned":
    case "at_pickup":
      return "driver_assigned";
    case "planning":
      return t.kitchenState === "queued" ? "confirmed" : t.kitchenState === "preparing" ? "preparing" : "ready";
  }
}

/** How far along the timeline a status is (0-based); ended orders that weren't delivered stay where they stopped. */
export function timelineStep(s: CustomerStatus): number {
  switch (s) {
    case "confirmed":
    case "cancelled":
      return 0;
    case "preparing":
    case "ready":
      return 1;
    case "driver_assigned":
      return 2;
    case "on_the_way":
    case "arriving":
    case "arrived":
    case "failed":
      return 3;
    case "delivered":
      return 4;
  }
}

/** Where the order is for the ETA (section 11): each stage knows more, so its range is narrower. */
export type EtaStage = "before_assignment" | "assigned" | "picked_up";

const MIN = 60_000;
const WIDTH: Record<EtaStage, number> = { before_assignment: 10, assigned: 8, picked_up: 4 };

/**
 * The arrival window shown to the customer (sections 10 to 12): a range around the estimate, wider
 * when less is known or the driver's GPS is stale. Far out its middle snaps to 5-minute marks, so it
 * doesn't jump with every minute of noise; within 10 minutes it moves by the minute.
 */
export function etaRange(stage: EtaStage, estimate: Date, now: Date, gpsStale = false): { earliest: Date; latest: Date } {
  const remaining = Math.max(0, (estimate.getTime() - now.getTime()) / MIN);
  let width = WIDTH[stage];
  if (stage === "picked_up") width = Math.min(8, Math.max(2, Math.round(remaining / 4)));
  if (gpsStale) width += 4;
  const step = (remaining > 10 ? 5 : 1) * MIN;
  const center = Math.round(estimate.getTime() / step) * step;
  const half = Math.ceil(((width / 2) * MIN) / step) * step;
  const earliest = Math.max(now.getTime(), center - half);
  const latest = Math.max(earliest + step, center + half);
  return { earliest: new Date(earliest), latest: new Date(latest) };
}

/**
 * Late enough to tell the customer (sections 9 and 14): the estimate is past the promise made at
 * acceptance (the SLA target) by the threshold. The internal SLA itself never moves (section 13).
 */
export function isDelayed(estimate: Date, promisedAt: Date | null, thresholdMinutes: number): boolean {
  return !!promisedAt && estimate.getTime() - promisedAt.getTime() > thresholdMinutes * MIN;
}

/**
 * The driver's position as the customer may see it (section 17): about 100 m precision until the
 * driver is within EXACT_WITHIN_METERS, then exact.
 */
export function customerDriverPosition(driver: LatLng, destination: LatLng | null): LatLng & { approximate: boolean } {
  if (destination && haversineMeters(driver, destination) <= EXACT_WITHIN_METERS) return { lat: driver.lat, lng: driver.lng, approximate: false };
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return { lat: round(driver.lat), lng: round(driver.lng), approximate: true };
}

/** First name only (section 18): never the full name, and nothing at all when the name is empty. */
export const driverFirstName = (name: string | null | undefined): string | null => name?.trim().split(/\s+/)[0] || null;

/** Most drop-off points one order may receive from its tracking page. */
export const MAX_LOCATION_UPDATES = 10;

/**
 * What happens to a drop-off point the customer sends (sections 24, 25 and 86): with no point in use,
 * or within the auto-approve distance, it applies at once; farther, a dispatcher decides. Finished
 * orders take none.
 */
export function locationChange(deliveryState: DeliveryState, current: LatLng | null, next: LatLng, autoApproveMeters: number): { outcome: "applied" | "pending" | "refused"; metersMoved: number | null } {
  if (deliveryState === "delivered" || deliveryState === "failed" || deliveryState === "cancelled") return { outcome: "refused", metersMoved: null };
  if (!current) return { outcome: "applied", metersMoved: null };
  const metersMoved = Math.round(haversineMeters(current, next));
  return { outcome: metersMoved <= autoApproveMeters ? "applied" : "pending", metersMoved };
}

/** Floor, apartment and landmark change only before the driver has the food (section 22). */
export const instructionsEditable = (deliveryState: DeliveryState) => deliveryState === "planning" || deliveryState === "assigned" || deliveryState === "at_pickup";

/** Wrong PINs a driver may enter before the order needs a dispatcher to finish it (section 80). */
export const PIN_MAX_ATTEMPTS = 5;

/** Whether the branch's rule asks this order for a delivery PIN (section 85). Amounts are in piasters. */
export function pinRuleApplies(rule: PinRule, threshold: number, order: { total: number; codAmount: number }): boolean {
  if (rule === "always") return true;
  if (rule === "order_above") return order.total >= threshold;
  if (rule === "cod_above") return order.codAmount > 0 && order.codAmount >= threshold;
  return false;
}

/** The customer sees their PIN only once the food is on its way, and never after (section 29). */
export const pinVisible = (deliveryState: DeliveryState) => deliveryState === "picked_up" || deliveryState === "at_customer";

/** Four digits from any random source; the default is the platform's crypto. */
export function newDeliveryPin(random: () => number = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32): string {
  return String(Math.floor(random() * 10_000)).padStart(4, "0");
}

/** The PIN a driver typed, with spaces dropped and Arabic-Indic digits read as Western ones. */
export function pinMatches(expected: string, typed: unknown): boolean {
  if (typeof typed !== "string") return false;
  const western = typed.replace(/\s/g, "").replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  return western === expected;
}

/**
 * "How was your order?" after delivery (Customer PRD sections 47 to 51). Each answer offers its own
 * reasons: what could be better for "okay", what went wrong for "not good".
 */
export const FEEDBACK_RATINGS = ["great", "okay", "not_good"] as const;
export type FeedbackRating = (typeof FEEDBACK_RATINGS)[number];
export const FEEDBACK_REASONS = {
  great: [],
  okay: ["food", "delivery", "packaging", "missing_item", "service", "other"],
  not_good: ["food_quality", "temperature", "missing_item", "wrong_item", "packaging", "late_delivery", "driver", "payment", "other"],
} as const satisfies Record<FeedbackRating, readonly string[]>;
export const FEEDBACK_COMMENT_MAX = 1000;

/** When the page asks: a short while after delivery, never for an order that wasn't delivered. */
export const feedbackAskAt = (deliveryState: DeliveryState, deliveredAt: Date | null, delayMinutes: number): Date | null =>
  deliveryState === "delivered" && deliveredAt ? new Date(deliveredAt.getTime() + delayMinutes * MIN) : null;

/** The reasons kept from what the customer picked: only the ones offered for their answer, once each. */
export function feedbackReasons(rating: FeedbackRating, picked: unknown): string[] {
  if (!Array.isArray(picked)) return [];
  const offered: readonly string[] = FEEDBACK_REASONS[rating];
  return [...new Set(picked.filter((r): r is string => typeof r === "string" && offered.includes(r)))];
}
