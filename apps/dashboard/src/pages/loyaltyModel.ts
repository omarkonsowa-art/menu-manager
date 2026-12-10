import { minorOf } from "./dispatchCod";

const toPounds = (minor: number) => (minor / 100).toFixed(minor % 100 ? 2 : 0);

/** Which field is wrong, for the screen to say so in the person's language. */
export type FormProblem = "rate" | "step" | "cap" | "points" | "value" | "expiry";

/** The organization's points rules, as GET/PUT /loyalty/program speaks them. Money in minor units. */
export interface ProgramRules {
  enabled: boolean;
  earnRateMilli: number;
  streakStepPct: number;
  streakMaxPct: number;
  redeemPoints: number;
  redeemValue: number;
  minRedeem: number;
  expiryMonths: number | null;
}

/** The form's text fields, typed as people read them: 7.493 points, x1.5, 10 EGP. */
export interface Form {
  enabled: boolean;
  rate: string;
  step: string;
  cap: string;
  redeemPoints: string;
  redeemValue: string;
  minRedeem: string;
  expiry: string;
}

export const toForm = (r: ProgramRules): Form => ({
  enabled: r.enabled,
  rate: String(r.earnRateMilli / 1000),
  step: String(r.streakStepPct),
  cap: String(r.streakMaxPct / 100),
  redeemPoints: String(r.redeemPoints),
  redeemValue: toPounds(r.redeemValue),
  minRedeem: String(r.minRedeem),
  expiry: r.expiryMonths == null ? "" : String(r.expiryMonths),
});

const num = (s: string) => Number(s.trim().replace(",", "."));

/** The form as the API wants it, or the first thing wrong with it. */
export function rulesFrom(f: Form): ProgramRules | FormProblem {
  const rate = num(f.rate);
  if (!f.rate.trim() || !Number.isFinite(rate) || rate < 0 || rate > 1000) return "rate";
  const step = num(f.step);
  if (!Number.isInteger(step) || step < 0 || step > 100) return "step";
  const cap = num(f.cap);
  if (!Number.isFinite(cap) || cap < 1 || cap > 5) return "cap";
  const redeemPoints = num(f.redeemPoints);
  const minRedeem = num(f.minRedeem);
  if (!Number.isInteger(redeemPoints) || redeemPoints < 1 || !Number.isInteger(minRedeem) || minRedeem < 1) return "points";
  const redeemValue = minorOf(f.redeemValue);
  if (!redeemValue) return "value";
  const expiry = f.expiry.trim() ? num(f.expiry) : null;
  if (expiry !== null && (!Number.isInteger(expiry) || expiry < 1 || expiry > 120)) return "expiry";
  return { enabled: f.enabled, earnRateMilli: Math.round(rate * 1000), streakStepPct: step, streakMaxPct: Math.round(cap * 100), redeemPoints, redeemValue, minRedeem, expiryMonths: expiry };
}

