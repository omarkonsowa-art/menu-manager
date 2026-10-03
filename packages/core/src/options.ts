import type { Localized, OptionGroupKind } from "./types";

/**
 * How many options a guest picks from a group. Sizes are always exactly one. Choices default to
 * exactly one and extras to any number, unless the brand set its own minimum and maximum.
 * max null means no limit.
 */
export interface GroupLimits {
  min: number;
  max: number | null;
}

export function groupLimits(g: { kind: OptionGroupKind; min?: number | null; max?: number | null }): GroupLimits {
  if (g.kind === "size") return { min: 1, max: 1 };
  const min = g.min ?? (g.kind === "choice" ? 1 : 0);
  const max = g.max ?? (g.kind === "choice" ? Math.max(1, min) : null);
  return { min, max };
}

/** The group must be answered before the dish can go on the Order. */
export const isRequired = (g: { kind: OptionGroupKind; min?: number | null; max?: number | null }) => groupLimits(g).min > 0;

/**
 * Problems with a group's limits, in plain language. `offered` is how many options guests can
 * pick from (at a branch: the ones not hidden there). Empty when the group is fine.
 */
export function optionGroupProblems(g: { kind: OptionGroupKind; name: Localized; min?: number | null; max?: number | null }, offered: number): string[] {
  const label = g.name.en || g.name.ar || (g.kind === "size" ? "Sizes" : g.kind === "choice" ? "Choices" : "Extras");
  const out: string[] = [];
  const whole = (v: number | null | undefined) => v == null || (Number.isInteger(v) && v >= 0);
  if (!whole(g.min) || !whole(g.max)) return [`${label}: minimum and maximum must be whole numbers, 0 or more`];
  if (g.kind !== "size" && g.max === 0) out.push(`${label}: the maximum must be at least 1`);
  const { min, max } = groupLimits(g);
  if (max !== null && min > max) out.push(`${label}: the minimum (${min}) is more than the maximum (${max})`);
  else if (min > offered) out.push(`${label}: guests must choose ${min}, but only ${offered} ${offered === 1 ? "option is" : "options are"} offered`);
  return out;
}

/** "Choose 1", "Choose up to 3", "Choose 2 to 4", "Choose at least 2", or "" for any number. */
export function limitsLabel(l: GroupLimits, lang: "en" | "ar"): string {
  const { min, max } = l;
  if (lang === "ar") {
    if (max !== null && min === max) return `اختر ${min}`;
    if (min === 0) return max === null ? "" : `اختر حتى ${max}`;
    return max === null ? `اختر ${min} على الأقل` : `اختر من ${min} إلى ${max}`;
  }
  if (max !== null && min === max) return `Choose ${min}`;
  if (min === 0) return max === null ? "" : `Choose up to ${max}`;
  return max === null ? `Choose at least ${min}` : `Choose ${min} to ${max}`;
}
