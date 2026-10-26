/**
 * Dispatch settings that follow Crumb's organization → group → brand → branch inheritance
 * (stored in Core settings, resolved with resolveSetting from @crumb/core).
 */

/** Fleet modes (PRD section 6). Pools only share drivers into shared or hybrid branches. */
export const FLEET_MODES = ["owned", "shared", "hybrid", "external"] as const;
export type FleetMode = (typeof FLEET_MODES)[number];

/** How a hybrid branch picks between its own drivers and couriers (section 6.3). */
export const HYBRID_PREFERENCES = ["internal_first", "fastest", "lowest_cost", "balanced"] as const;

/** Section 30. V1 is assisted dispatch; automatic execution isn't offered yet. */
export const AUTOMATION_MODES = ["manual", "assisted"] as const;
/** Which orders need the customer's delivery PIN at the door (Customer PRD section 85). A dispatcher can also ask for one on any order. */
export const PIN_RULES = ["never", "always", "order_above", "cod_above"] as const;
export type PinRule = (typeof PIN_RULES)[number];

interface Definition<T> {
  fallback: T;
  valid: (v: unknown) => v is T;
}

const minutes = (lo: number, hi: number) => (v: unknown): v is number => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

const yesNo = (v: unknown): v is boolean => typeof v === "boolean";

const oneOf = <T extends string>(values: readonly T[]) => (v: unknown): v is T => typeof v === "string" && (values as readonly string[]).includes(v);

export const DISPATCH_SETTINGS = {
  "dispatch.fleet_mode": { fallback: "owned", valid: oneOf(FLEET_MODES) } as Definition<FleetMode>,
  "dispatch.hybrid_preference": { fallback: "internal_first", valid: oneOf(HYBRID_PREFERENCES) } as Definition<(typeof HYBRID_PREFERENCES)[number]>,
  "dispatch.automation_mode": { fallback: "assisted", valid: oneOf(AUTOMATION_MODES) } as Definition<(typeof AUTOMATION_MODES)[number]>,
  /** Drivers a branch keeps for itself: a shared driver isn't sent away if that would leave fewer (section 45). */
  "dispatch.protected_drivers": { fallback: 0, valid: (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 50 } as Definition<number>,
  /** SLA policy (section 57). Each order keeps the times it was given when it arrived. */
  "dispatch.sla_target_minutes": { fallback: 40, valid: minutes(5, 240) } as Definition<number>,
  "dispatch.sla_warning_minutes": { fallback: 10, valid: minutes(0, 120) } as Definition<number>,
  "dispatch.sla_critical_minutes": { fallback: 5, valid: minutes(0, 120) } as Definition<number>,
  /** Longest cooked food should wait for a driver before the order counts as at risk. */
  "dispatch.max_ready_wait_minutes": { fallback: 10, valid: minutes(0, 120) } as Definition<number>,
  /** Static preparation time for the predicted-ready estimate, until Crumb Kitchen predicts it (section 14). */
  "dispatch.prep_minutes": { fallback: 15, valid: minutes(0, 240) } as Definition<number>,
  /** Flat travel estimate until a routing provider gives real times. */
  "dispatch.travel_minutes": { fallback: 15, valid: minutes(1, 240) } as Definition<number>,
  /** Batching (section 56). Most orders Crumb puts on one run; dispatchers may build bigger ones up to capacity. */
  "dispatch.batch_max": { fallback: 2, valid: minutes(1, 3) } as Definition<number>,
  /** Longest ready food may wait at the branch for the other order in its batch. */
  "dispatch.batch_max_ready_hold_minutes": { fallback: 5, valid: minutes(0, 30) } as Definition<number>,
  /** Most one customer's delivery may slip because their order is batched. */
  "dispatch.batch_max_detour_minutes": { fallback: 7, valid: minutes(0, 60) } as Definition<number>,
  /** Most a batch may add to the longer of its orders' solo trips, in percent. */
  "dispatch.batch_max_detour_percent": { fallback: 25, valid: minutes(0, 200) } as Definition<number>,
  /** Customer tracking (Customer PRD section 84). Days the link keeps working after the order ends (section 60). */
  "dispatch.track_days": { fallback: 7, valid: minutes(1, 30) } as Definition<number>,
  /** The driver's position on the tracking page once the order is on the way (section 15). */
  "dispatch.track_live_map": { fallback: true, valid: yesNo } as Definition<boolean>,
  /** The customer may call the driver once the order is picked up (section 19). Off until number masking exists. */
  "dispatch.track_driver_calls": { fallback: false, valid: yesNo } as Definition<boolean>,
  /** Minutes past the promised arrival before the page says the order is delayed (section 14). */
  "dispatch.track_delay_minutes": { fallback: 8, valid: minutes(1, 60) } as Definition<number>,
  /** A corrected drop-off point within this many meters applies without a dispatcher (section 86). */
  "dispatch.track_auto_approve_meters": { fallback: 150, valid: minutes(0, 2000) } as Definition<number>,
  /** Customers may correct their location and add delivery instructions on the tracking page (section 84). */
  "dispatch.track_location_editing": { fallback: true, valid: yesNo } as Definition<boolean>,
  /** "How was your order?" after delivery (sections 47 and 84), and how many minutes after delivery it asks. */
  "dispatch.track_feedback": { fallback: true, valid: yesNo } as Definition<boolean>,
  "dispatch.track_feedback_delay_minutes": { fallback: 2, valid: minutes(0, 120) } as Definition<number>,
  /** Delivery PIN (sections 28, 29 and 85): which orders need one, and the amount for the "above" rules, in piasters. */
  "dispatch.pin_rule": { fallback: "never", valid: oneOf(PIN_RULES) } as Definition<PinRule>,
  "dispatch.pin_threshold": { fallback: 100_000, valid: (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100_000_000 } as Definition<number>,
} as const;

export type DispatchSettingKey = keyof typeof DISPATCH_SETTINGS;
export type DispatchSettings = { [K in DispatchSettingKey]: (typeof DISPATCH_SETTINGS)[K]["fallback"] };

export const isDispatchSetting = (k: unknown): k is DispatchSettingKey => typeof k === "string" && k in DISPATCH_SETTINGS;

/** Whether drivers from this branch's pools may be used here. */
export const sharesFleet = (mode: FleetMode) => mode === "shared" || mode === "hybrid";
