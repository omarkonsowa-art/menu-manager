import { describe, expect, it } from "vitest";
import {
  accrue,
  applyOrder,
  businessDay,
  carriedSpend,
  configProblems,
  DEFAULT_CONFIG,
  EMPTY_ACCRUAL,
  EMPTY_GUEST,
  EMPTY_STREAK,
  levelFor,
  pendingValue,
  processOrder,
  streakOn,
  VALUE_SCALE,
  wholeXp,
  type GuestState,
  type LoyaltyConfig,
  type OrderInput,
} from "@crumb/loyalty";

/** Crumb Loyalty's rules, checked against the acceptance tests in the loyalty spec (section 23). */
const cfg = DEFAULT_CONFIG;
const noFreezes: LoyaltyConfig = { ...cfg, streak: { ...cfg.streak, freezesPerMonth: 0 } };
const EGP = (n: number) => Math.round(n * 100);
/** An order of `egp` of food placed at 8 PM Cairo (18:00 UTC) on a December day. */
const orderOn = (day: number, egp: number): OrderInput => ({ placedAt: new Date(`2026-12-${String(day).padStart(2, "0")}T18:00:00Z`), subtotal: EGP(egp), discount: 0, deliveryFee: 1500 });
const pounds = (value: number) => value / VALUE_SCALE / 100;

/** Runs orders through the engine and returns the state and each outcome. */
function run(config: LoyaltyConfig, orders: OrderInput[], from: GuestState = EMPTY_GUEST()) {
  let state = from;
  const outcomes = orders.map((o) => {
    const r = processOrder(config, state, o);
    state = r.state;
    return r;
  });
  return { state, outcomes };
}

describe("configuration", () => {
  it("accepts the launch configuration", () => expect(configProblems(DEFAULT_CONFIG)).toEqual([]));
  it("refuses levels that don't strictly increase and ladders that go down", () => {
    expect(configProblems({ ...cfg, levelThresholds: [0, 500, 500] })).toContain("Level XP starts at 0 and strictly increases");
    expect(configProblems({ ...cfg, streak: { ...cfg.streak, ladderPct: [100, 200, 150] } })).toHaveLength(1);
    expect(configProblems({ ...cfg, timezone: "Mars/Olympus" })).toHaveLength(1);
  });
});

describe("spec acceptance tests", () => {
  it("A: a EGP 500 order at 1x earns 500 XP and 35 tokens (7%)", () => {
    const { outcomes, state } = run(cfg, [orderOn(1, 500)]);
    expect(outcomes[0]).toMatchObject({ multiplierPct: 100, eligibleMinor: 50_000, tokensIssued: 35 });
    expect(wholeXp(state.xpMilli)).toBe(500);
    expect(pounds(outcomes[0]!.accruedValue)).toBe(35);
  });

  it("B: the same order at 3x earns 1,500 XP and still exactly 35 tokens", () => {
    const at3: GuestState = { ...EMPTY_GUEST(), streak: { ...EMPTY_STREAK, lastDay: "2026-12-06", lastDayPct: 300, days: 7, longest: 7 } };
    const { outcomes } = run(cfg, [orderOn(7, 500)], at3);
    expect(outcomes[0]).toMatchObject({ multiplierPct: 300, tokensIssued: 35 });
    expect(wholeXp(outcomes[0]!.xpMilli)).toBe(1_500);
    expect(pounds(outcomes[0]!.accruedValue)).toBe(35);
  });

  it("C: EGP 470 a day for seven days", () => {
    const { state, outcomes } = run(cfg, [1, 2, 3, 4, 5, 6, 7].map((d) => orderOn(d, 470)));
    expect(outcomes.map((o) => o.multiplierPct)).toEqual([100, 125, 150, 175, 200, 250, 300]);
    expect(wholeXp(state.xpMilli)).toBe(6_110);
    expect(levelFor(cfg, wholeXp(state.xpMilli)).level).toBe(5);
    expect(pounds(outcomes.reduce((n, o) => n + o.accruedValue, 0))).toBeCloseTo(230.3, 10);
    expect(outcomes.reduce((n, o) => n + o.milestones, 0)).toBe(32);
    expect(outcomes.reduce((n, o) => n + o.tokensIssued, 0)).toBe(224);
    expect(pendingValue(state.accrual)).toBe(EGP(6.3) * VALUE_SCALE);
    expect(carriedSpend(state.accrual)).toBe(EGP(90));
    expect(state.streak).toMatchObject({ days: 7, lastDayPct: 300 });
  });

  it("D: two missed days decay 3x to 2x; the next two days climb 2.5x then 3x", () => {
    const { state } = run(noFreezes, [1, 2, 3, 4, 5, 6, 7].map((d) => orderOn(d, 470)));
    const xpBefore = state.xpMilli;
    const view = streakOn(noFreezes.streak, state.streak, "2026-12-10");
    expect(view).toMatchObject({ days: 0, activePct: 200, nextPct: 250 });
    expect(state.xpMilli).toBe(xpBefore);
    const after = run(noFreezes, [orderOn(10, 470), orderOn(11, 470)], state);
    expect(after.outcomes.map((o) => o.multiplierPct)).toEqual([250, 300]);
    expect(after.state.streak.days).toBe(2);
    expect(after.state.streak.longest).toBe(7);
  });

  it("D (spec table): Mon 3x, Tue 3x, Wed and Thu missed, Fri 2.5x, Sat 3x", () => {
    const top: GuestState = { ...EMPTY_GUEST(), streak: { ...EMPTY_STREAK, lastDay: "2026-12-06", lastDayPct: 300, days: 7, longest: 7 } };
    const { outcomes } = run(noFreezes, [orderOn(7, 200), orderOn(8, 200), orderOn(11, 200), orderOn(12, 200)], top);
    expect(outcomes.map((o) => o.multiplierPct)).toEqual([300, 300, 250, 300]);
  });

  it("E: tokens keep coming at 7% without reaching the next level", () => {
    const at20: GuestState = { ...EMPTY_GUEST(), xpMilli: 90_000 * 1000 };
    const { state, outcomes } = run(cfg, [orderOn(1, 300), orderOn(3, 300)], at20);
    expect(outcomes.reduce((n, o) => n + o.tokensIssued, 0)).toBe(42);
    expect(levelFor(cfg, wholeXp(state.xpMilli)).level).toBe(20);
    expect(wholeXp(state.xpMilli)).toBeGreaterThan(90_000);
  });

  it("F: at level 50 XP and tokens keep accruing and the level stays 50", () => {
    const top: GuestState = { ...EMPTY_GUEST(), xpMilli: 1_000_000 * 1000 };
    const { state, outcomes } = run(cfg, [orderOn(1, 500)], top);
    expect(wholeXp(state.xpMilli)).toBe(1_000_500);
    expect(levelFor(cfg, wholeXp(state.xpMilli))).toMatchObject({ level: 50, nextXp: null, remaining: 0, nextRank: null });
    expect(levelFor(cfg, wholeXp(state.xpMilli)).rank.key).toBe("legend");
    expect(outcomes[0]!.tokensIssued).toBe(35);
    expect(state.streak.days).toBe(1);
  });

  it("G: a rate change applies only to spending after it; carried spending keeps its old rate", () => {
    const first = accrue(cfg, EMPTY_ACCRUAL, EGP(470)); // 28 tokens, EGP 70 carried at 7% = 4.90 pending
    expect(first.tokensIssued).toBe(28);
    expect(pendingValue(first.state)).toBe(EGP(4.9) * VALUE_SCALE);
    const at5 = { ...cfg, rewardRateBp: 500 };
    const second = accrue(at5, first.state, EGP(30)); // completes the milestone: 70 @ 7% + 30 @ 5% = 6.40
    expect(second.tokensIssued).toBe(6);
    expect(pendingValue(second.state)).toBe(EGP(0.4) * VALUE_SCALE);
    const third = accrue(at5, second.state, EGP(100));
    expect(third.tokensIssued).toBe(5);
  });
});

describe("token milestones (spec 5.4)", () => {
  it("carries unfinished milestones across orders", () => {
    const a = accrue(cfg, EMPTY_ACCRUAL, EGP(470));
    expect([a.milestones, a.tokensIssued, carriedSpend(a.state)]).toEqual([4, 28, EGP(70)]);
    const b = accrue(cfg, a.state, EGP(350));
    expect([b.milestones, b.tokensIssued, carriedSpend(b.state)]).toEqual([4, 28, EGP(20)]);
    expect(pendingValue(b.state)).toBe(EGP(1.4) * VALUE_SCALE);
  });

  it("releases whole tokens right away in immediate mode and carries the fraction", () => {
    const now = { ...cfg, issuance: { mode: "immediate" as const } };
    const a = accrue(now, EMPTY_ACCRUAL, EGP(470)); // 32.90
    expect(a.tokensIssued).toBe(32);
    expect(pendingValue(a.state)).toBe(EGP(0.9) * VALUE_SCALE);
    expect(accrue(now, a.state, EGP(10)).tokensIssued).toBe(1); // 0.90 + 0.70
  });

  it("counts food after discounts, not the delivery fee or tokens paid", () => {
    const { outcomes } = run(cfg, [{ ...orderOn(1, 500), discount: EGP(50), tokensPaidMinor: EGP(50) }]);
    expect(outcomes[0]!.eligibleMinor).toBe(EGP(400));
  });
});

describe("streaks (spec 6)", () => {
  it("doesn't advance twice in a day; later orders share the day's multiplier", () => {
    const { outcomes, state } = run(cfg, [orderOn(1, 200), orderOn(2, 200), orderOn(2, 300)]);
    expect(outcomes.map((o) => [o.multiplierPct, o.streakAdvanced])).toEqual([
      [100, true],
      [125, true],
      [125, false],
    ]);
    expect(state.streak.days).toBe(2);
  });

  it("needs EGP 150 in one order to qualify; smaller orders keep the multiplier but don't move the streak", () => {
    const { outcomes, state } = run(cfg, [orderOn(1, 200), orderOn(2, 149), orderOn(3, 200)]);
    expect(outcomes.map((o) => o.multiplierPct)).toEqual([100, 100, 125]);
    expect(outcomes[1]!.streakAdvanced).toBe(false);
    // Day 2 had no qualifying order: the free freeze covers it and the streak goes on.
    expect(outcomes[2]!.frozenDays).toEqual(["2026-12-02"]);
    expect(state.streak.days).toBe(2);
  });

  it("uses one free freeze a month for a single missed day, then breaks", () => {
    const { outcomes, state } = run(cfg, [orderOn(1, 200), orderOn(2, 200), orderOn(4, 200), orderOn(6, 200)]);
    // Day 5 is missed with no freeze left: 1.5x decays to 1x, so day 6 starts again at 1x.
    expect(outcomes.map((o) => o.multiplierPct)).toEqual([100, 125, 150, 100]);
    expect(outcomes[2]!.frozenDays).toEqual(["2026-12-03"]);
    expect(state.streak).toMatchObject({ days: 1, longest: 3, freezesUsed: 1 });
    expect(streakOn(cfg.streak, state.streak, "2026-12-07").freezesLeft).toBe(0);
    expect(streakOn(cfg.streak, state.streak, "2027-01-01").freezesLeft).toBe(1);
  });

  it("keeps the freeze when the streak breaks anyway", () => {
    const { state } = run(cfg, [orderOn(1, 200), orderOn(5, 200)]);
    expect(state.streak).toMatchObject({ days: 1, freezesUsed: 0 });
  });

  it("starts again at 1x once fully decayed", () => {
    const { outcomes } = run(noFreezes, [orderOn(1, 200), orderOn(2, 200), orderOn(9, 200)]);
    expect(outcomes.map((o) => o.multiplierPct)).toEqual([100, 125, 100]);
  });

  it("counts business days in Cairo, with an optional late-night cutoff", () => {
    expect(businessDay(new Date("2026-12-10T22:30:00Z"), "Africa/Cairo")).toBe("2026-12-11");
    expect(businessDay(new Date("2026-12-10T22:30:00Z"), "Africa/Cairo", 300)).toBe("2026-12-10");
    expect(businessDay(new Date("2026-12-11T03:30:00Z"), "Africa/Cairo", 300)).toBe("2026-12-11");
  });

  it("refuses orders out of day order (the caller replays history instead)", () => {
    const s = applyOrder(cfg.streak, EMPTY_STREAK, "2026-12-05", EGP(200)).state;
    expect(() => applyOrder(cfg.streak, s, "2026-12-04", EGP(200))).toThrow(/day order/);
  });
});

describe("levels and ranks (spec 7, 8)", () => {
  it("reads the level, the XP to go and the rank from lifetime XP", () => {
    expect(levelFor(cfg, 0)).toMatchObject({ level: 1, nextXp: 500, remaining: 500 });
    expect(levelFor(cfg, 32_400)).toMatchObject({ level: 12, levelXp: 30_000, nextXp: 36_000, remaining: 3_600 });
    expect(levelFor(cfg, 32_400).rank.key).toBe("regular");
    expect(levelFor(cfg, 100_000)).toMatchObject({ level: 21 });
    expect(levelFor(cfg, 100_000).rank.key).toBe("insider");
    expect(levelFor(cfg, 99_999).nextRank?.key).toBe("insider");
  });
});
