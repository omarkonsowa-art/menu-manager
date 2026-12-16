import { stampRules, type LoyaltyConfig } from "@crumb/loyalty";

/**
 * The Loyalty settings form, typed the way people read the rules (7 %, EGP 100, ×1.25) and sent the
 * way the API stores them (basis points, piastres, percent). Pure, so tests can run it without a page.
 */
export interface LoyaltyForm {
  enabled: boolean;
  /** Percent of eligible spending that comes back as tokens. */
  rewardPct: string;
  /** What one token takes off, in pounds. */
  tokenValue: string;
  mode: "milestone" | "immediate";
  /** Spending that releases tokens, in pounds. */
  milestone: string;
  /** Months tokens last; empty for never. */
  validity: string;
  /** XP per pound of eligible spending. */
  xpPerPound: string;
  /** Streak multipliers for day 1, 2, 3…, e.g. "1, 1.25, 1.5". */
  ladder: string;
  /** Taken off the multiplier per missed day, e.g. "0.5". */
  decay: string;
  /** Smallest order that keeps a streak, in pounds. */
  minOrder: string;
  freezes: string;
  /** When the loyalty day ends, "HH:MM" from 00:00 to 12:00. */
  dayEnds: string;
  excludeDeliveryFee: boolean;
  /** Stamp passport: points for each piece, and pieces that finish a stamp. */
  piecePoints: string;
  piecesPerStamp: string;
  note: string;
}

export type FormProblem = "rewardPct" | "tokenValue" | "milestone" | "validity" | "xpPerPound" | "ladder" | "decay" | "minOrder" | "freezes" | "dayEnds" | "piecePoints" | "piecesPerStamp";

/** "7,5" and "7.5" both read as 7.5; empty or junk is NaN. */
const num = (s: string) => (/^\s*\d+([.,]\d+)?\s*$/.test(s) ? Number(s.trim().replace(",", ".")) : NaN);
const plain = (n: number) => String(Math.round(n * 1000) / 1000);
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

export function toForm(enabled: boolean, c: LoyaltyConfig, note = ""): LoyaltyForm {
  return {
    enabled,
    rewardPct: plain(c.rewardRateBp / 100),
    tokenValue: plain(c.tokenValueMinor / 100),
    mode: c.issuance.mode,
    milestone: plain((c.issuance.mode === "milestone" ? c.issuance.milestoneMinor : 10_000) / 100),
    validity: c.tokenValidityMonths === null ? "" : String(c.tokenValidityMonths),
    xpPerPound: plain(c.xpRateMilli / 1000),
    ladder: c.streak.ladderPct.map((p) => plain(p / 100)).join(", "),
    decay: plain(c.streak.decayPct / 100),
    minOrder: plain(c.streak.qualifyingMinor / 100),
    freezes: String(c.streak.freezesPerMonth),
    dayEnds: hhmm(c.dayCutoffMinutes),
    excludeDeliveryFee: c.eligibility.excludeDeliveryFee,
    piecePoints: String(stampRules(c).piecePoints),
    piecesPerStamp: String(stampRules(c).piecesPerStamp),
    note,
  };
}

/**
 * The configuration to save: the form's numbers over `base` (timezone, levels and ranks stay as they
 * are), or the first field that doesn't read.
 */
export function configFrom(f: LoyaltyForm, base: LoyaltyConfig): LoyaltyConfig | FormProblem {
  const reward = num(f.rewardPct);
  if (!(reward >= 0 && reward <= 50) || Math.abs(Math.round(reward * 100) - reward * 100) > 1e-6) return "rewardPct";
  const token = num(f.tokenValue);
  if (!(token >= 0.01)) return "tokenValue";
  const milestone = num(f.milestone);
  if (f.mode === "milestone" && !(milestone >= 1)) return "milestone";
  const validity = f.validity.trim() === "" ? null : num(f.validity);
  if (validity !== null && !(Number.isInteger(validity) && validity >= 1 && validity <= 120)) return "validity";
  const xp = num(f.xpPerPound);
  if (!(xp >= 0)) return "xpPerPound";
  // Commas separate the steps here, so each step takes a dot for its decimals.
  const ladder = f.ladder.split(/[\s,،;]+/).filter(Boolean).map(num);
  if (!ladder.length || ladder.length > 60 || ladder.some((x, i) => !(x >= 1 && x <= 20) || (i > 0 && x < ladder[i - 1]!))) return "ladder";
  const decay = num(f.decay);
  if (!(decay >= 0 && decay <= 20)) return "decay";
  const minOrder = num(f.minOrder);
  if (!(minOrder >= 0)) return "minOrder";
  const freezes = num(f.freezes);
  if (!(Number.isInteger(freezes) && freezes >= 0 && freezes <= 31)) return "freezes";
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(f.dayEnds);
  const cutoff = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  if (!(m && Number(m[2]) < 60 && cutoff >= 0 && cutoff <= 720)) return "dayEnds";
  const piecePoints = num(f.piecePoints);
  if (!(Number.isInteger(piecePoints) && piecePoints >= 1 && piecePoints <= 1_000_000)) return "piecePoints";
  const piecesPerStamp = num(f.piecesPerStamp);
  if (!(Number.isInteger(piecesPerStamp) && piecesPerStamp >= 2 && piecesPerStamp <= 24)) return "piecesPerStamp";

  return {
    ...base,
    dayCutoffMinutes: cutoff,
    eligibility: { ...base.eligibility, excludeDeliveryFee: f.excludeDeliveryFee },
    rewardRateBp: Math.round(reward * 100),
    tokenValueMinor: Math.round(token * 100),
    issuance: f.mode === "milestone" ? { mode: "milestone", milestoneMinor: Math.round(milestone * 100) } : { mode: "immediate" },
    tokenValidityMonths: validity,
    xpRateMilli: Math.round(xp * 1000),
    streak: {
      ...base.streak,
      ladderPct: ladder.map((x) => Math.round(x * 100)),
      decayPct: Math.round(decay * 100),
      qualifyingMinor: Math.round(minOrder * 100),
      freezesPerMonth: freezes,
    },
    stamps: { piecePoints, piecesPerStamp },
  };
}

/** What changed between two saved versions, as field names a person reads (for the history list). */
export function changedFields(before: LoyaltyConfig | null, after: LoyaltyConfig): string[] {
  if (!before) return [];
  const out: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (before.rewardRateBp !== after.rewardRateBp) out.push("Reward");
  if (before.tokenValueMinor !== after.tokenValueMinor) out.push("Token value");
  if (!same(before.issuance, after.issuance)) out.push("Token drops");
  if (before.tokenValidityMonths !== after.tokenValidityMonths) out.push("Token expiry");
  if (before.xpRateMilli !== after.xpRateMilli) out.push("XP");
  if (!same(before.streak, after.streak)) out.push("Streak");
  if (before.dayCutoffMinutes !== after.dayCutoffMinutes || before.timezone !== after.timezone) out.push("Business day");
  if (!same(before.eligibility, after.eligibility)) out.push("Eligible spending");
  if (!same(stampRules(before), stampRules(after))) out.push("Stamps");
  if (!same(before.levelThresholds, after.levelThresholds) || !same(before.ranks, after.ranks)) out.push("Levels and ranks");
  return out;
}

/** "×1.25" for 125. */
export const times = (pct: number) => `×${String(pct / 100)}`;

/* ---------------------------------------------------------------- rewards */

/** A reward as GET /loyalty/rewards sends it. Money in piastres. */
export interface RewardRow {
  id: string;
  kind: "discount" | "product" | "other";
  name: { en: string; ar: string };
  description: { en: string; ar: string };
  tokens: number;
  valueMinor: number;
  costMinor: number;
  productId: string | null;
  minOrderMinor: number;
  minLevel: number;
  perGuestLimit: number | null;
  stock: number | null;
  status: "draft" | "published" | "archived";
  startsAt: string | null;
  endsAt: string | null;
  sort: number;
}

/** The reward form: pounds and plain numbers as typed; empty means "no limit" where that applies. */
export interface RewardForm {
  kind: RewardRow["kind"];
  nameEn: string;
  nameAr: string;
  descriptionEn: string;
  descriptionAr: string;
  tokens: string;
  /** What it's worth to the guest (the discount, or the item's menu price), in pounds. */
  value: string;
  /** What it costs the business to give, in pounds. */
  cost: string;
  minOrder: string;
  minLevel: string;
  perGuestLimit: string;
  stock: string;
  status: RewardRow["status"];
  /** "YYYY-MM-DD" or empty. */
  starts: string;
  ends: string;
}

export type RewardProblem = "name" | "tokens" | "value" | "cost" | "minOrder" | "minLevel" | "perGuestLimit" | "stock" | "dates";

export const emptyReward = (): RewardForm => ({ kind: "discount", nameEn: "", nameAr: "", descriptionEn: "", descriptionAr: "", tokens: "", value: "", cost: "", minOrder: "", minLevel: "1", perGuestLimit: "", stock: "", status: "draft", starts: "", ends: "" });

/** The Cairo calendar day of a stored time (the API sends UTC, so a Cairo midnight reads as the day before in UTC). */
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) : "");

export function rewardToForm(r: RewardRow): RewardForm {
  return {
    kind: r.kind,
    nameEn: r.name.en,
    nameAr: r.name.ar,
    descriptionEn: r.description.en,
    descriptionAr: r.description.ar,
    tokens: String(r.tokens),
    value: r.valueMinor ? plain(r.valueMinor / 100) : "",
    cost: r.costMinor ? plain(r.costMinor / 100) : "",
    minOrder: r.minOrderMinor ? plain(r.minOrderMinor / 100) : "",
    minLevel: String(r.minLevel),
    perGuestLimit: r.perGuestLimit === null ? "" : String(r.perGuestLimit),
    stock: r.stock === null ? "" : String(r.stock),
    status: r.status,
    starts: day(r.startsAt),
    ends: day(r.endsAt),
  };
}

/** Pounds as typed ("50", "12.5", "12,5") to piastres; empty is 0. */
const piastres = (s: string) => (s.trim() === "" ? 0 : Math.round(num(s) * 100));
const count = (s: string) => (/^\s*\d+\s*$/.test(s) ? Number(s.trim()) : NaN);

/** The body for POST/PUT /loyalty/rewards, or the first field that doesn't read. Dates are Cairo midnights. */
export function rewardFrom(f: RewardForm, sort = 0): Record<string, unknown> | RewardProblem {
  if (!f.nameEn.trim() || !f.nameAr.trim()) return "name";
  const tokens = count(f.tokens);
  if (!(tokens >= 1)) return "tokens";
  const valueMinor = piastres(f.value);
  if (Number.isNaN(valueMinor) || (f.kind === "discount" && valueMinor < 1)) return "value";
  const costMinor = piastres(f.cost);
  if (Number.isNaN(costMinor)) return "cost";
  const minOrderMinor = piastres(f.minOrder);
  if (Number.isNaN(minOrderMinor)) return "minOrder";
  const minLevel = count(f.minLevel || "1");
  if (!(minLevel >= 1)) return "minLevel";
  const perGuestLimit = f.perGuestLimit.trim() === "" ? null : count(f.perGuestLimit);
  if (perGuestLimit !== null && !(perGuestLimit >= 1)) return "perGuestLimit";
  const stock = f.stock.trim() === "" ? null : count(f.stock);
  if (stock !== null && Number.isNaN(stock)) return "stock";
  const date = (s: string) => (s ? (/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00+02:00` : undefined) : null);
  const startsAt = date(f.starts);
  const endsAt = date(f.ends);
  if (startsAt === undefined || endsAt === undefined || (startsAt && endsAt && endsAt <= startsAt)) return "dates";
  return {
    kind: f.kind,
    name: { en: f.nameEn.trim(), ar: f.nameAr.trim() },
    description: { en: f.descriptionEn.trim(), ar: f.descriptionAr.trim() },
    tokens,
    valueMinor,
    costMinor,
    minOrderMinor,
    minLevel,
    perGuestLimit,
    stock,
    status: f.status,
    startsAt,
    endsAt,
    sort,
  };
}

/**
 * What a reward costs against what earned it: the tokens took this much eligible spending to earn
 * (tokens × token value ÷ reward rate), and giving it costs this share of that spending. Null when
 * the program gives nothing back (rate 0).
 */
export function rewardEconomics(tokens: number, costMinor: number, c: Pick<LoyaltyConfig, "rewardRateBp" | "tokenValueMinor">): { spendMinor: number; costPct: number } | null {
  if (!(c.rewardRateBp > 0) || !(tokens > 0)) return null;
  const spendMinor = Math.round((tokens * c.tokenValueMinor * 10_000) / c.rewardRateBp);
  return { spendMinor, costPct: spendMinor ? Math.round((costMinor / spendMinor) * 1000) / 10 : 0 };
}

/** A correction as typed: whole numbers with an optional sign ("+50", "-20"); empty is 0, anything else null. */
export const signed = (s: string): number | null => (/^\s*[+-]?\d+\s*$/.test(s) ? Number(s.trim().replace("+", "")) : s.trim() === "" ? 0 : null);

/* ---------------------------------------------------------------- badges (achievements) */

export type BadgeKind = "orders" | "spend" | "streak" | "level" | "redemptions" | "branches" | "dishes";
export const BADGE_KINDS: BadgeKind[] = ["orders", "spend", "streak", "level", "redemptions", "branches", "dishes"];

/** A row of GET /loyalty/achievements. */
export interface BadgeRow {
  id: string;
  name: { en: string; ar: string };
  description: { en: string; ar: string };
  icon: string;
  rule: { kind: BadgeKind; target: number };
  xpReward: number;
  secret: boolean;
  status: "draft" | "published" | "archived";
  startsAt: string | null;
  endsAt: string | null;
  sort: number;
}

/** The badge form as typed. The goal is pounds for spending, a plain count otherwise. */
export interface BadgeForm {
  kind: BadgeKind;
  goal: string;
  nameEn: string;
  nameAr: string;
  descriptionEn: string;
  descriptionAr: string;
  icon: string;
  xp: string;
  secret: boolean;
  status: BadgeRow["status"];
  starts: string;
  ends: string;
}

export type BadgeProblem = "name" | "goal" | "xp" | "dates";

export const emptyBadge = (): BadgeForm => ({ kind: "orders", goal: "", nameEn: "", nameAr: "", descriptionEn: "", descriptionAr: "", icon: "⭐", xp: "0", secret: false, status: "draft", starts: "", ends: "" });

export function badgeToForm(b: BadgeRow): BadgeForm {
  return {
    kind: b.rule.kind,
    goal: b.rule.kind === "spend" ? plain(b.rule.target / 100) : String(b.rule.target),
    nameEn: b.name.en,
    nameAr: b.name.ar,
    descriptionEn: b.description.en,
    descriptionAr: b.description.ar,
    icon: b.icon,
    xp: String(b.xpReward),
    secret: b.secret,
    status: b.status,
    starts: day(b.startsAt),
    ends: day(b.endsAt),
  };
}

/** The body for POST/PUT /loyalty/achievements, or the first field that doesn't read. Dates are Cairo midnights. */
export function badgeFrom(f: BadgeForm, sort = 0): Record<string, unknown> | BadgeProblem {
  if (!f.nameEn.trim() || !f.nameAr.trim()) return "name";
  const target = f.kind === "spend" ? piastres(f.goal) : count(f.goal);
  if (!(target >= 1) || !Number.isInteger(target)) return "goal";
  const xpReward = count(f.xp || "0");
  if (!(xpReward >= 0)) return "xp";
  const date = (s: string) => (s ? (/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00+02:00` : undefined) : null);
  const startsAt = date(f.starts);
  const endsAt = date(f.ends);
  if (startsAt === undefined || endsAt === undefined || (startsAt && endsAt && endsAt <= startsAt)) return "dates";
  return {
    name: { en: f.nameEn.trim(), ar: f.nameAr.trim() },
    description: { en: f.descriptionEn.trim(), ar: f.descriptionAr.trim() },
    icon: f.icon.trim() || "⭐",
    rule: { kind: f.kind, target },
    xpReward,
    secret: f.secret,
    status: f.status,
    startsAt,
    endsAt,
    sort,
  };
}

/* ---------------------------------------------------------------- challenges */

export type StepKind = "orders" | "spend" | "dishes" | "branches" | "category";
export const STEP_KINDS: StepKind[] = ["orders", "spend", "dishes", "branches", "category"];

/** A row of GET /loyalty/challenges. */
export interface ChallengeRow {
  id: string;
  name: { en: string; ar: string };
  description: { en: string; ar: string };
  icon: string;
  steps: { kind: StepKind; target: number; categoryId?: string | null }[];
  branchIds: string[];
  period: "once" | "week" | "month";
  minLevel: number;
  xpReward: number;
  status: "draft" | "published" | "archived";
  startsAt: string | null;
  endsAt: string | null;
  sort: number;
}

/** The challenge form as typed. A spending goal is in pounds. */
export interface ChallengeForm {
  nameEn: string;
  nameAr: string;
  descriptionEn: string;
  descriptionAr: string;
  icon: string;
  steps: { kind: StepKind; goal: string; categoryId: string }[];
  branchIds: string[];
  period: ChallengeRow["period"];
  minLevel: string;
  xp: string;
  status: ChallengeRow["status"];
  starts: string;
  ends: string;
}

export type ChallengeProblem = "name" | "steps" | "goal" | "section" | "minLevel" | "xp" | "dates";

export const emptyStep = (): ChallengeForm["steps"][number] => ({ kind: "orders", goal: "", categoryId: "" });
export const emptyChallenge = (): ChallengeForm => ({ nameEn: "", nameAr: "", descriptionEn: "", descriptionAr: "", icon: "🎯", steps: [emptyStep()], branchIds: [], period: "once", minLevel: "1", xp: "0", status: "draft", starts: "", ends: "" });

export function challengeToForm(c: ChallengeRow): ChallengeForm {
  return {
    nameEn: c.name.en,
    nameAr: c.name.ar,
    descriptionEn: c.description.en,
    descriptionAr: c.description.ar,
    icon: c.icon,
    steps: c.steps.map((s) => ({ kind: s.kind, goal: s.kind === "spend" ? plain(s.target / 100) : String(s.target), categoryId: s.categoryId ?? "" })),
    branchIds: [...c.branchIds],
    period: c.period,
    minLevel: String(c.minLevel),
    xp: String(c.xpReward),
    status: c.status,
    starts: day(c.startsAt),
    ends: day(c.endsAt),
  };
}

/** The body for POST/PUT /loyalty/challenges, or the first field that doesn't read. Dates are Cairo midnights. */
export function challengeFrom(f: ChallengeForm, sort = 0): Record<string, unknown> | ChallengeProblem {
  if (!f.nameEn.trim() || !f.nameAr.trim()) return "name";
  if (f.steps.length < 1 || f.steps.length > 5) return "steps";
  const steps: { kind: StepKind; target: number; categoryId?: string }[] = [];
  for (const s of f.steps) {
    const target = s.kind === "spend" ? piastres(s.goal) : count(s.goal);
    if (!(target >= 1) || !Number.isInteger(target)) return "goal";
    if (s.kind === "category" && !s.categoryId) return "section";
    steps.push(s.kind === "category" ? { kind: s.kind, target, categoryId: s.categoryId } : { kind: s.kind, target });
  }
  const minLevel = count(f.minLevel || "1");
  if (!(minLevel >= 1)) return "minLevel";
  const xpReward = count(f.xp || "0");
  if (!(xpReward >= 0)) return "xp";
  const date = (s: string) => (s ? (/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00+02:00` : undefined) : null);
  const startsAt = date(f.starts);
  const endsAt = date(f.ends);
  if (startsAt === undefined || endsAt === undefined || (startsAt && endsAt && endsAt <= startsAt)) return "dates";
  return {
    name: { en: f.nameEn.trim(), ar: f.nameAr.trim() },
    description: { en: f.descriptionEn.trim(), ar: f.descriptionAr.trim() },
    icon: f.icon.trim() || "🎯",
    steps,
    branchIds: f.branchIds,
    period: f.period,
    minLevel,
    xpReward,
    status: f.status,
    startsAt,
    endsAt,
    sort,
  };
}

/* ---------------------------------------------------------------- the brand's program */

let program: string | null = null;

/** The loyalty program picked on the Loyalty page (each brand has its own); null = the first brand's. */
export function setLoyaltyProgram(id: string | null) {
  program = id;
}

/** A loyalty API path for the program picked on the Loyalty page. */
export function lp(path: string): string {
  return program ? `${path}${path.includes("?") ? "&" : "?"}program=${encodeURIComponent(program)}` : path;
}

/* ----- stamp passport designs: mirrors loyalty-stamps.ts in apps/api ----- */

/** The designs the guest app draws; any other key shows as a plain stamp. */
export const STAMP_ARTS = ["qaitbay", "tram", "bridge", "library"] as const;

export interface StampRow {
  id: string;
  name: { en: string; ar: string };
  art: string;
  /** 0-based piece indexes in the order they appear. */
  revealOrder: number[] | null;
  status: "active" | "archived";
  sort: number;
}

export interface StampForm {
  nameEn: string;
  nameAr: string;
  art: string;
  /** Pieces in the order they appear, counted from 1, like "5, 6, 2, 3, 4, 1"; empty for 1, 2, 3… */
  order: string;
  status: StampRow["status"];
}

export type StampProblem = "name" | "art" | "order";

export const emptyStamp = (): StampForm => ({ nameEn: "", nameAr: "", art: "qaitbay", order: "", status: "active" });

export const stampToForm = (r: StampRow): StampForm => ({ nameEn: r.name.en, nameAr: r.name.ar, art: r.art, order: r.revealOrder ? r.revealOrder.map((i) => i + 1).join(", ") : "", status: r.status });

/** The body to save, or what's wrong. The order must list each piece once (1 to `pieces`). */
export function stampFrom(f: StampForm, pieces: number, sort = 0): Record<string, unknown> | StampProblem {
  if (!f.nameEn.trim() || !f.nameAr.trim()) return "name";
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(f.art.trim())) return "art";
  let revealOrder: number[] | null = null;
  if (f.order.trim()) {
    const list = f.order.split(/[\s,،;]+/).filter(Boolean).map((x) => (/^\d+$/.test(x) ? Number(x) - 1 : NaN));
    if (list.length !== pieces || new Set(list).size !== pieces || list.some((i) => !(i >= 0 && i < pieces))) return "order";
    revealOrder = list;
  }
  return { name: { en: f.nameEn.trim(), ar: f.nameAr.trim() }, art: f.art.trim(), revealOrder, status: f.status, sort };
}
