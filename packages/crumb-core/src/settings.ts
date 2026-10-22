/**
 * Configuration inheritance (foundation section 7): organization → group → brand → branch. A
 * higher level sets the default, a lower level inherits it unless it overrides it, and an override
 * can be temporary. Screens show which of the three a value is.
 */
export const SETTING_LEVELS = ["organization", "group", "brand", "branch"] as const;
export type SettingLevel = (typeof SETTING_LEVELS)[number];

export interface SettingValue<T> {
  level: SettingLevel;
  value: T;
  /** Temporary overrides stop applying at this time. */
  until?: string | null;
}

export interface ResolvedSetting<T> {
  value: T;
  /** Level the value comes from; "default" when no level sets it. */
  from: SettingLevel | "default";
  state: "default" | "inherited" | "overridden" | "temporary";
}

/**
 * The value that applies at `at` (the level being viewed, usually a branch), from the values set
 * along its chain. Expired temporary overrides are ignored.
 */
export function resolveSetting<T>(fallback: T, values: SettingValue<T>[], at: SettingLevel = "branch", now = new Date()): ResolvedSetting<T> {
  const depth = SETTING_LEVELS.indexOf(at);
  const live = values.filter((v) => SETTING_LEVELS.indexOf(v.level) <= depth && (!v.until || new Date(v.until) > now));
  live.sort((a, b) => SETTING_LEVELS.indexOf(b.level) - SETTING_LEVELS.indexOf(a.level));
  const hit = live[0];
  if (!hit) return { value: fallback, from: "default", state: "default" };
  const state = hit.level !== at ? "inherited" : hit.until ? "temporary" : "overridden";
  return { value: hit.value, from: hit.level, state };
}
