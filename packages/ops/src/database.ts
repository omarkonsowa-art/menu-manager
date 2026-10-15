import { HOURLY_SHARE } from "./capacity";
import type { PriceList } from "./prices";

/**
 * How long the database was awake. Neon bills compute by the time it runs, and it sleeps after
 * `suspendMinutes` without work. Given the moments something touched it (saves, sign-ins, uptime checks,
 * analytics batches), each moment keeps it awake until `suspendMinutes` after the last one nearby.
 */
export function awakeMinutes(times: number[], suspendMinutes: number): number {
  if (!times.length) return 0;
  const sorted = [...times].sort((a, b) => a - b);
  const gap = suspendMinutes * 60_000;
  let total = 0;
  let start = sorted[0]!;
  let end = start + gap;
  for (const t of sorted.slice(1)) {
    if (t <= end) end = Math.max(end, t + gap);
    else {
      total += end - start;
      start = t;
      end = t + gap;
    }
  }
  return (total + end - start) / 60_000;
}

export interface DatabaseUsage {
  /** Awake time worked out from recorded activity, plus the unseen allowance. */
  awakeHours: number;
  computeHours: number;
  storageGb: number;
  /** True when the figures came from Neon itself rather than the estimate. */
  measured: boolean;
}

export interface DatabaseCost extends DatabaseUsage {
  plan: string;
  computeMicroUsd: number;
  storageMicroUsd: number;
  totalMicroUsd: number;
  /** On the Free plan: the share of the monthly compute allowance used, scaled to a 30-day month. */
  freeComputeUsed: number | null;
}

/** Database usage for a period from activity timestamps (ms) and the measured size of the database. */
export function databaseUsage(times: number[], storageBytes: number, prices: PriceList, days: number): DatabaseUsage {
  const d = prices.database;
  const awake = Math.min(days * 24, (awakeMinutes(times, d.suspendMinutes) + d.unseenMinutesPerDay * days) / 60);
  return { awakeHours: awake, computeHours: awake * d.computeUnits, storageGb: storageBytes / 1e9, measured: false };
}

/** What that usage costs on the chosen plan, in micro-dollars for the period. */
export function databaseCost(u: DatabaseUsage, prices: PriceList, days: number): DatabaseCost {
  const d = prices.database;
  const months = days / 30;
  const launch = d.plan === 1;
  const computeMicroUsd = launch ? Math.round(u.computeHours * d.computeHourMicroUsd) : 0;
  const storageMicroUsd = launch ? Math.round(u.storageGb * prices.storagePerGbMonthMicroUsd.database * months) : 0;
  return {
    ...u,
    plan: launch ? "Launch" : "Free",
    computeMicroUsd,
    storageMicroUsd,
    totalMicroUsd: computeMicroUsd + storageMicroUsd,
    freeComputeUsed: launch ? null : u.computeHours / Math.max(1e-9, d.freeComputeHours * months),
  };
}

/**
 * Awake hours in a 30-day month at a given traffic, for planning: in each hour of the day the database
 * is awake for the share of it in which a visit (about 6 minutes, posting events) or its sleep delay
 * falls, at Poisson arrivals. Only analytics makes guest visits reach the database; without it, the
 * dashboard, uptime checks and backups keep it awake for the unseen allowance plus the checks.
 */
export function plannedAwakeHours(visitsPerDay: number, analytics: boolean, prices: PriceList, uptimeEveryMinutes = 30, visitMinutes = 6): number {
  const d = prices.database;
  const checksAwake = Math.min(1, (60 / uptimeEveryMinutes) * (d.suspendMinutes / 60));
  let perDay = 0;
  for (const share of HOURLY_SHARE) {
    const perMinute = (visitsPerDay * share) / 60;
    const visits = analytics ? 1 - Math.exp(-perMinute * (visitMinutes + d.suspendMinutes)) : 0;
    perDay += Math.max(visits, checksAwake);
  }
  return Math.min(24, perDay + d.unseenMinutesPerDay / 60) * 30;
}
