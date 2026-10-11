import { describe, expect, it } from "vitest";
import { availability, DEFAULT_PRICES, estimateCosts, HOURLY_SHARE, loadPlan, normalizePrices, STRESS, type UptimeCheck } from "./index";

describe("cost estimate", () => {
  const usage = [
    { branchId: "a", brandId: "seekh", visits: 3000, events: 75_000, publishes: 10 },
    { branchId: "b", brandId: "seekh", visits: 1000, events: 25_000, publishes: 2 },
    { branchId: "c", brandId: "mabroom", visits: 0, events: 0, publishes: 1 },
  ];
  const ai = [{ id: "j1", brandId: "seekh", createdAt: "2026-10-01", status: "accepted", model: "m", costMicroUsd: 400_000 }];

  it("shares fixed plans by visits, and AI across the brand's branches", () => {
    const r = estimateCosts(usage, ai, DEFAULT_PRICES, 30);
    const [a, b, c] = r.branches;
    expect(a!.cost.fixedShare).toBe(18_000_000);
    expect(b!.cost.fixedShare).toBe(6_000_000);
    expect(c!.cost.fixedShare).toBe(0);
    expect(a!.cost.ai).toBe(300_000);
    expect(b!.cost.ai).toBe(100_000);
    expect(r.total.total).toBe(r.branches.reduce((s, x) => s + x.cost.total, 0));
    expect(r.aiJobs.costMicroUsd).toBe(400_000);
    expect(c!.per1000Visits).toBeNull();
  });

  it("charges nothing for usage inside the plans' allowances", () => {
    const r = estimateCosts(usage, [], DEFAULT_PRICES, 30);
    expect(r.total.menuDelivery).toBe(0);
    expect(r.total.publishing).toBe(0);
  });

  it("at 1.5 million visits a year, usage beyond the allowances is charged", () => {
    const month = [{ branchId: "all", brandId: "x", visits: 125_000, events: 3_125_000, publishes: 300 }];
    const r = estimateCosts(month, [], DEFAULT_PRICES, 30);
    // 625,000 worker requests stay inside 10M, but 1.125M queue operations pass the 1M allowance.
    expect(r.total.menuDelivery).toBe(0);
    expect(r.total.analytics).toBe(50_000);
    expect(r.total.fixedShare).toBe(24_000_000);
    expect(r.per1000Visits).toBe(192_400);
  });

  it("an edited price list keeps defaults for missing values and refuses bad ones", () => {
    const p = normalizePrices({ perVisit: { workerRequests: 7 } });
    expect(p.perVisit.workerRequests).toBe(7);
    expect(p.perVisit.kvReads).toBe(DEFAULT_PRICES.perVisit.kvReads);
    expect(() => normalizePrices({ perVisit: { kvReads: -1 } })).toThrow(/perVisit.kvReads/);
  });
});

describe("availability", () => {
  const t0 = Date.parse("2026-10-01T00:00:00Z");
  const day = 86_400_000;
  const every = (ms: number, n: number, fail: (i: number) => boolean): UptimeCheck[] =>
    Array.from({ length: n }, (_, i) => ({ checkedAt: t0 + i * ms, branchId: "a", ok: !fail(i), status: fail(i) ? 503 : 200, latencyMs: 100 + (i % 10), servedPublicationId: "p", livePublicationId: "p" }));

  it("one 30-minute outage in a day of minute checks is 97.9% and misses the target", () => {
    const [a] = availability(every(60_000, 1440, (i) => i >= 600 && i < 630), t0, t0 + day);
    expect(a!.downMinutes).toBe(30);
    expect(a!.availability).toBeCloseTo(1 - 30 / 1440, 5);
    expect(a!.meetsTarget).toBe(false);
    expect(a!.budgetLeftMinutes).toBeCloseTo(1.44 - 30, 1);
  });

  it("a day with no failures meets the target", () => {
    const [a] = availability(every(60_000, 1440, () => false), t0, t0 + day);
    expect(a!.meetsTarget).toBe(true);
    expect(a!.p95LatencyMs).toBe(109);
  });

  it("a checker that stopped half way can't prove the target", () => {
    const [a] = availability(every(60_000, 720, () => false), t0, t0 + day);
    expect(a!.coverage).toBeCloseTo(0.5, 1);
    expect(a!.meetsTarget).toBeNull();
  });

  it("the API timer's 30-minute checks cover the whole day", () => {
    const [a] = availability(every(30 * 60_000, 48, () => false), t0, t0 + day);
    expect(a!.coverage).toBe(1);
    expect(a!.meetsTarget).toBe(true);
  });

  it("counts checks that saw an older publication than the live one", () => {
    const checks = every(60_000, 10, () => false);
    checks[3]!.servedPublicationId = "old";
    expect(availability(checks, t0, t0 + day)[0]!.staleChecks).toBe(1);
  });
});

describe("capacity plan", () => {
  it("1.5 million visits a year peaks well under the PRD stress targets", () => {
    expect(HOURLY_SHARE.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    const p = loadPlan();
    expect(p.visitsPerDay).toBe(4110);
    expect(p.busiestHour).toBeGreaterThanOrEqual(19);
    expect(p.surgeVisitsPerSecond).toBeLessThan(STRESS.menuStartsPerSecond);
    expect(p.concurrentReaders).toBeLessThan(STRESS.concurrentReaders);
  });
});
