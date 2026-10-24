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

interface Definition<T> {
  fallback: T;
  valid: (v: unknown) => v is T;
}

const oneOf = <T extends string>(values: readonly T[]) => (v: unknown): v is T => typeof v === "string" && (values as readonly string[]).includes(v);

export const DISPATCH_SETTINGS = {
  "dispatch.fleet_mode": { fallback: "owned", valid: oneOf(FLEET_MODES) } as Definition<FleetMode>,
  "dispatch.hybrid_preference": { fallback: "internal_first", valid: oneOf(HYBRID_PREFERENCES) } as Definition<(typeof HYBRID_PREFERENCES)[number]>,
  "dispatch.automation_mode": { fallback: "assisted", valid: oneOf(AUTOMATION_MODES) } as Definition<(typeof AUTOMATION_MODES)[number]>,
  /** Drivers a branch keeps for itself: a shared driver isn't sent away if that would leave fewer (section 45). */
  "dispatch.protected_drivers": { fallback: 0, valid: (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 50 } as Definition<number>,
} as const;

export type DispatchSettingKey = keyof typeof DISPATCH_SETTINGS;
export type DispatchSettings = { [K in DispatchSettingKey]: (typeof DISPATCH_SETTINGS)[K]["fallback"] };

export const isDispatchSetting = (k: unknown): k is DispatchSettingKey => typeof k === "string" && k in DISPATCH_SETTINGS;

/** Whether drivers from this branch's pools may be used here. */
export const sharesFleet = (mode: FleetMode) => mode === "shared" || mode === "hybrid";
