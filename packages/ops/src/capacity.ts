/**
 * Traffic planning from PRD section 17: 1.5 million visits a year across the group, one menu session per
 * visit at full adoption, with stress targets of 10 menu starts a second, 1,000 concurrent readers and
 * 200 event ingestions a second.
 */
export const ANNUAL_VISITS = 1_500_000;
export const STRESS = { menuStartsPerSecond: 10, concurrentReaders: 1_000, eventIngestionsPerSecond: 200 };

/**
 * Share of a day's visits per hour, Cairo time: a lunch peak (13:00-16:00) and a bigger dinner peak
 * (19:00-23:00), quiet mornings. An assumption until the pilot measures real hours (PRD 21); sums to 1.
 */
export const HOURLY_SHARE: readonly number[] = (() => {
  const w = [0.2, 0.1, 0.05, 0.02, 0.02, 0.02, 0.05, 0.2, 0.6, 1, 1.2, 1.5, 2.5, 5, 6, 5, 3, 2.5, 3.5, 6.5, 8, 8, 6, 2.5];
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / sum);
})();

export interface LoadPlan {
  adoption: number;
  visitsPerDay: number;
  busiestHour: number;
  busiestHourVisits: number;
  /** Visits per second in the busiest hour, and with a weekend/holiday factor on top. */
  peakVisitsPerSecond: number;
  surgeVisitsPerSecond: number;
  /** Readers with the menu open at once at the surge rate (Little's law: rate x time spent). */
  concurrentReaders: number;
  eventBatchesPerSecond: number;
}

/** Peak load implied by the annual figure. Surge = busiest hour on a day this many times the average. */
export function loadPlan({ adoption = 1, dayFactor = 2, minutesPerVisit = 6, batchesPerVisit = 3 } = {}): LoadPlan {
  const visitsPerDay = (ANNUAL_VISITS * adoption) / 365;
  const busiestHour = HOURLY_SHARE.indexOf(Math.max(...HOURLY_SHARE));
  const busiestHourVisits = visitsPerDay * HOURLY_SHARE[busiestHour]!;
  const peak = busiestHourVisits / 3600;
  const surge = peak * dayFactor;
  return {
    adoption,
    visitsPerDay: Math.round(visitsPerDay),
    busiestHour,
    busiestHourVisits: Math.round(busiestHourVisits),
    peakVisitsPerSecond: Math.round(peak * 1000) / 1000,
    surgeVisitsPerSecond: Math.round(surge * 1000) / 1000,
    concurrentReaders: Math.round(surge * minutesPerVisit * 60),
    eventBatchesPerSecond: Math.round(surge * batchesPerVisit * 1000) / 1000,
  };
}
