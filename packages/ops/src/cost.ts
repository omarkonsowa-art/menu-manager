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
  database: number;
  fixedShare: number;
  ai: number;
  total: number;
}

export interface BranchCost extends BranchUsage {
  cost: CostLine;
  /** Cost per 1,000 menu visits (PRD section 20), null with no visits. */
  per1000Visits: number | null;
}

const ZERO: CostLine = { menuDelivery: 0, media: 0, analytics: 0, publishing: 0, database: 0, fixedShare: 0, ai: 0, total: 0 };
const add = (a: CostLine, b: CostLine): CostLine => Object.fromEntries(Object.keys(ZERO).map((k) => [k, a[k as keyof CostLine] + b[k as keyof CostLine]])) as unknown as CostLine;

type Unit = keyof PriceList["perMillionMicroUsd"];
type Line = "menuDelivery" | "media" | "analytics" | "publishing";
/** Billable units one branch used, by the cost line they belong to. */
type Units = Partial<Record<Line, Partial<Record<Unit, number>>>>;

/** Billable Cloudflare units for one branch's usage. Analytics units only count where analytics ran. */
export function unitsFor(u: BranchUsage, prices: PriceList, analytics = u.events > 0): Units {
  const v = prices.perVisit;
  const menuRequests = u.visits * v.workerRequests;
  const photoRequests = u.visits * v.photos;
  const analyticsRequests = analytics ? u.visits * v.analyticsRequests : 0;
  return {
    menuDelivery: { workerRequests: menuRequests, cpuMs: menuRequests * v.cpuMsPerRequest, kvReads: u.visits * v.kvReads, r2ClassB: u.visits * v.r2ClassB, analyticsEngineDataPoints: u.visits * v.analyticsEngineDataPoints },
    media: { workerRequests: photoRequests, cpuMs: photoRequests * v.cpuMsPerRequest, r2ClassB: photoRequests },
    analytics: { workerRequests: analyticsRequests, cpuMs: analyticsRequests * v.cpuMsPerRequest, queueOperations: analytics ? u.visits * v.queueOperations : 0, databaseRowsWritten: u.events },
    publishing: { kvWrites: u.publishes * prices.perPublish.kvWrites, r2ClassA: u.publishes * prices.perPublish.r2ClassA },
  };
}

export interface CostOptions {
  /** The database's cost for the period, shared by visits like the fixed plans. */
  database?: { totalMicroUsd: number } | null;
  /** Count analytics units for every branch (planning), not only where events were recorded. */
  analytics?: boolean;
}

/**
 * Estimated running cost for a period, per branch, split the way the PRD asks (menu delivery, photos and
 * analytics apart; AI per job). Usage beyond the plans' free allowances is charged at the marginal price and
 * shared by usage; fixed plans and the database are shared by each branch's share of visits; AI is charged
 * to the brand's branches by visits too, and listed per job. Pure, so the console and the capacity model agree.
 */
export function estimateCosts(usage: BranchUsage[], aiJobs: AiJob[], prices: PriceList, days: number, opts: CostOptions = {}) {
  const months = days / 30;
  const perBranch = usage.map((u) => unitsFor(u, prices, opts.analytics ?? u.events > 0));
  const totals = {} as Record<Unit, number>;
  for (const units of perBranch) for (const line of Object.values(units)) for (const [k, n] of Object.entries(line)) totals[k as Unit] = (totals[k as Unit] ?? 0) + n;
  /** Marginal price per unit after the allowance, averaged over all units of that kind. */
  const unitPrice = (k: Unit) => {
    const total = totals[k] ?? 0;
    if (!total) return 0;
    const billable = Math.max(0, total - (prices.includedPerMonth[k] ?? 0) * months);
    return (billable * prices.perMillionMicroUsd[k]) / 1e6 / total;
  };
  const lineCost = (units: Units, line: Line) => Object.entries(units[line] ?? {}).reduce((a, [k, n]) => a + n * unitPrice(k as Unit), 0);
  const fixedTotal = Object.values(prices.fixedMonthlyMicroUsd).reduce((a, b) => a + b, 0) * months;
  const databaseTotal = opts.database?.totalMicroUsd ?? 0;
  const allVisits = usage.reduce((a, u) => a + u.visits, 0);
  const visitsByBrand = new Map<string, number>();
  for (const u of usage) visitsByBrand.set(u.brandId, (visitsByBrand.get(u.brandId) ?? 0) + u.visits);
  const aiByBrand = new Map<string, number>();
  for (const j of aiJobs) aiByBrand.set(j.brandId, (aiByBrand.get(j.brandId) ?? 0) + j.costMicroUsd);
  const branchesOfBrand = (brandId: string) => usage.filter((u) => u.brandId === brandId).length;
  const shareOf = (u: BranchUsage) => (allVisits ? u.visits / allVisits : 1 / Math.max(1, usage.length));

  const branches: BranchCost[] = usage.map((u, i) => {
    const units = perBranch[i]!;
    const brandVisits = visitsByBrand.get(u.brandId) ?? 0;
    const aiShare = brandVisits ? u.visits / brandVisits : 1 / Math.max(1, branchesOfBrand(u.brandId));
    const line: CostLine = {
      menuDelivery: lineCost(units, "menuDelivery"),
      media: lineCost(units, "media"),
      analytics: lineCost(units, "analytics"),
      publishing: lineCost(units, "publishing"),
      database: databaseTotal * shareOf(u),
      fixedShare: fixedTotal * shareOf(u),
      ai: (aiByBrand.get(u.brandId) ?? 0) * aiShare,
      total: 0,
    };
    line.total = line.menuDelivery + line.media + line.analytics + line.publishing + line.database + line.fixedShare + line.ai;
    return { ...u, cost: round(line), per1000Visits: u.visits ? Math.round((line.total / u.visits) * 1000) : null };
  });
  const total = round(branches.reduce((a, b) => add(a, b.cost), ZERO));
  // AI for a brand with no branches yet isn't in any branch line; show it rather than lose it.
  const aiUnallocated = [...aiByBrand].filter(([b]) => !branchesOfBrand(b)).reduce((a, [, c]) => a + c, 0);
  return {
    days,
    note: prices.note,
    egpPerUsd: prices.egpPerUsd,
    total: { ...total, ai: total.ai + aiUnallocated, total: total.total + aiUnallocated },
    visits: allVisits,
    per1000Visits: allVisits ? Math.round(((total.total + aiUnallocated) / allVisits) * 1000) : null,
    /** Billable units for the whole period, so the page can show what the estimate is made of. */
    units: Object.fromEntries(Object.entries(totals).map(([k, n]) => [k, Math.round(n)])) as Record<Unit, number>,
    branches,
    aiJobs: { count: aiJobs.length, costMicroUsd: aiJobs.reduce((a, j) => a + j.costMicroUsd, 0), jobs: aiJobs },
  };
}

const round = (l: CostLine): CostLine => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, Math.round(v)])) as unknown as CostLine;
