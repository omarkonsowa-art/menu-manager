import type { PriceList } from "./prices";

/** What one branch used in the period. */
export interface BranchUsage {
  branchId: string;
  brandId: string;
  /** Menu visits (sessions); when analytics is off, menus served. */
  visits: number;
  /** Guest analytics events stored. */
  events: number;
  publishes: number;
}

export interface AiJob {
  id: string;
  brandId: string;
  createdAt: string;
  status: string;
  model: string | null;
  costMicroUsd: number;
}

export interface CostLine {
  menuDelivery: number;
  media: number;
  analytics: number;
  publishing: number;
  fixedShare: number;
  ai: number;
  total: number;
}

export interface BranchCost extends BranchUsage {
  cost: CostLine;
  /** Cost per 1,000 menu visits (PRD section 20), null with no visits. */
  per1000Visits: number | null;
}

const ZERO: CostLine = { menuDelivery: 0, media: 0, analytics: 0, publishing: 0, fixedShare: 0, ai: 0, total: 0 };
const add = (a: CostLine, b: CostLine): CostLine => Object.fromEntries(Object.keys(ZERO).map((k) => [k, a[k as keyof CostLine] + b[k as keyof CostLine]])) as unknown as CostLine;

/**
 * Estimated running cost for a period, per branch, split the way the PRD asks (menu delivery, media and
 * analytics apart; AI per job). Usage beyond the plans' free allowances is charged at the marginal price and
 * shared by usage; fixed plans are shared by each branch's share of visits; AI is charged to the brand's
 * branches by visits too, and listed per job. Pure, so the console and the capacity model agree.
 */
export function estimateCosts(usage: BranchUsage[], aiJobs: AiJob[], prices: PriceList, days: number) {
  const months = days / 30;
  const v = prices.perVisit;
  const units = (u: BranchUsage) => ({
    workerRequests: u.visits * v.workerRequests,
    kvReads: u.visits * v.kvReads,
    r2ClassB: u.visits * v.r2ClassB,
    queueOperations: u.visits > 0 ? u.events / Math.max(1, v.analyticsRows) * v.queueOperations : 0,
    analyticsEngineDataPoints: u.visits * v.analyticsEngineDataPoints,
    kvWrites: u.publishes * prices.perPublish.kvWrites,
    r2ClassA: u.publishes * prices.perPublish.r2ClassA,
    databaseRowsWritten: u.events,
  });
  type Kind = keyof ReturnType<typeof units>;
  const totals = {} as Record<Kind, number>;
  for (const u of usage) for (const [k, n] of Object.entries(units(u))) totals[k as Kind] = (totals[k as Kind] ?? 0) + n;
  /** Marginal price per unit after the allowance, averaged over all units of that kind. */
  const unitPrice = (k: Kind) => {
    const total = totals[k] ?? 0;
    if (!total) return 0;
    const billable = Math.max(0, total - (prices.includedPerMonth[k] ?? 0) * months);
    return (billable * prices.perMillionMicroUsd[k]) / 1e6 / total;
  };
  const fixedTotal = Object.values(prices.fixedMonthlyMicroUsd).reduce((a, b) => a + b, 0) * months;
  const allVisits = usage.reduce((a, u) => a + u.visits, 0);
  const visitsByBrand = new Map<string, number>();
  for (const u of usage) visitsByBrand.set(u.brandId, (visitsByBrand.get(u.brandId) ?? 0) + u.visits);
  const aiByBrand = new Map<string, number>();
  for (const j of aiJobs) aiByBrand.set(j.brandId, (aiByBrand.get(j.brandId) ?? 0) + j.costMicroUsd);
  const branchesOfBrand = (brandId: string) => usage.filter((u) => u.brandId === brandId).length;

  const branches: BranchCost[] = usage.map((u) => {
    const n = units(u);
    const c = (k: Kind) => n[k] * unitPrice(k);
    const brandVisits = visitsByBrand.get(u.brandId) ?? 0;
    const aiShare = brandVisits ? u.visits / brandVisits : 1 / Math.max(1, branchesOfBrand(u.brandId));
    const line: CostLine = {
      menuDelivery: c("workerRequests") + c("kvReads") + c("r2ClassB"),
      media: 0,
      analytics: c("queueOperations") + c("analyticsEngineDataPoints") + c("databaseRowsWritten"),
      publishing: c("kvWrites") + c("r2ClassA"),
      fixedShare: allVisits ? (fixedTotal * u.visits) / allVisits : fixedTotal / Math.max(1, usage.length),
      ai: (aiByBrand.get(u.brandId) ?? 0) * aiShare,
      total: 0,
    };
    line.total = line.menuDelivery + line.media + line.analytics + line.publishing + line.fixedShare + line.ai;
    return { ...u, cost: round(line), per1000Visits: u.visits ? Math.round((line.total / u.visits) * 1000) : null };
  });
  const total = round(branches.reduce((a, b) => add(a, b.cost), ZERO));
  // AI for a brand with no branches yet isn't in any branch line; show it rather than lose it.
  const aiUnallocated = [...aiByBrand].filter(([b]) => !branchesOfBrand(b)).reduce((a, [, c]) => a + c, 0);
  return {
    days,
    note: prices.note,
    total: { ...total, ai: total.ai + aiUnallocated, total: total.total + aiUnallocated },
    visits: allVisits,
    per1000Visits: allVisits ? Math.round(((total.total + aiUnallocated) / allVisits) * 1000) : null,
    branches,
    aiJobs: { count: aiJobs.length, costMicroUsd: aiJobs.reduce((a, j) => a + j.costMicroUsd, 0), jobs: aiJobs },
  };
}

const round = (l: CostLine): CostLine => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, Math.round(v)])) as unknown as CostLine;
