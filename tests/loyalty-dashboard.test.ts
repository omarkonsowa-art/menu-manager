import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, configProblems } from "@crumb/loyalty";
import { badgeFrom, badgeToForm, challengeFrom, challengeToForm, changedFields, emptyChallenge, configFrom, emptyBadge, emptyReward, rewardEconomics, rewardFrom, rewardToForm, signed, stampFrom, stampToForm, toForm, type BadgeRow, type ChallengeRow, type RewardRow } from "../apps/dashboard/src/pages/loyaltyModel";

/** The Loyalty settings form: typed the way people read the rules, sent the way the API stores them. */
describe("loyalty settings form", () => {
  it("shows the launch settings in pounds, percent and ×, and sends back the same config", () => {
    const form = toForm(true, DEFAULT_CONFIG);
    expect(form).toMatchObject({ rewardPct: "7", tokenValue: "1", mode: "milestone", milestone: "100", validity: "12", xpPerPound: "1", ladder: "1, 1.25, 1.5, 1.75, 2, 2.5, 3", decay: "0.5", minOrder: "150", freezes: "1", dayEnds: "00:00" });
    const back = configFrom(form, DEFAULT_CONFIG);
    expect(back).toEqual(DEFAULT_CONFIG);
    expect(configProblems(back as typeof DEFAULT_CONFIG)).toEqual([]);
  });

  it("reads commas as decimals, empty expiry as never, and a day that ends at 5 AM", () => {
    const c = configFrom({ ...toForm(true, DEFAULT_CONFIG), rewardPct: "7,5", validity: "", dayEnds: "05:00", mode: "immediate", ladder: "1 1.5 2" }, DEFAULT_CONFIG);
    expect(c).toMatchObject({ rewardRateBp: 750, tokenValidityMonths: null, dayCutoffMinutes: 300, issuance: { mode: "immediate" }, streak: { ladderPct: [100, 150, 200] } });
  });

  it("names the first field that doesn't read", () => {
    const f = toForm(true, DEFAULT_CONFIG);
    expect(configFrom({ ...f, rewardPct: "60" }, DEFAULT_CONFIG)).toBe("rewardPct");
    expect(configFrom({ ...f, rewardPct: "7.125" }, DEFAULT_CONFIG)).toBe("rewardPct");
    expect(configFrom({ ...f, ladder: "1, 2, 1.5" }, DEFAULT_CONFIG)).toBe("ladder");
    expect(configFrom({ ...f, ladder: "0.5, 1" }, DEFAULT_CONFIG)).toBe("ladder");
    expect(configFrom({ ...f, validity: "0" }, DEFAULT_CONFIG)).toBe("validity");
    expect(configFrom({ ...f, dayEnds: "13:00" }, DEFAULT_CONFIG)).toBe("dayEnds");
    expect(configFrom({ ...f, freezes: "1.5" }, DEFAULT_CONFIG)).toBe("freezes");
    expect(configFrom({ ...f, milestone: "0" }, DEFAULT_CONFIG)).toBe("milestone");
    expect(configFrom({ ...f, mode: "immediate", milestone: "0" }, DEFAULT_CONFIG)).not.toBe("milestone");
  });

  it("lists what changed between versions", () => {
    const next = { ...DEFAULT_CONFIG, rewardRateBp: 800, streak: { ...DEFAULT_CONFIG.streak, freezesPerMonth: 2 } };
    expect(changedFields(DEFAULT_CONFIG, next)).toEqual(["Reward", "Streak"]);
    expect(changedFields(null, next)).toEqual([]);
    expect(changedFields(DEFAULT_CONFIG, DEFAULT_CONFIG)).toEqual([]);
  });
});

describe("reward form", () => {
  const base = { ...emptyReward(), nameEn: "EGP 50 off", nameAr: "خصم 50 ج.م", tokens: "50", value: "50", cost: "50" };

  it("sends pounds as piastres, empty limits as none, and dates as Cairo midnights", () => {
    expect(rewardFrom({ ...base, minOrder: "150", perGuestLimit: "", stock: "", starts: "2027-01-01", ends: "2027-02-01", status: "published" })).toMatchObject({
      kind: "discount",
      name: { en: "EGP 50 off", ar: "خصم 50 ج.م" },
      tokens: 50,
      valueMinor: 5000,
      costMinor: 5000,
      minOrderMinor: 15000,
      minLevel: 1,
      perGuestLimit: null,
      stock: null,
      status: "published",
      startsAt: "2027-01-01T00:00:00+02:00",
      endsAt: "2027-02-01T00:00:00+02:00",
    });
  });

  it("reads a saved reward back into the same form", () => {
    const row: RewardRow = { id: "lrw_1", kind: "product", name: { en: "Kunafa", ar: "كنافة" }, description: { en: "", ar: "" }, tokens: 80, valueMinor: 9050, costMinor: 3000, productId: null, minOrderMinor: 0, minLevel: 3, perGuestLimit: 1, stock: 12, status: "draft", startsAt: null, endsAt: "2027-02-28T22:00:00.000Z", sort: 0 };
    const f = rewardToForm(row);
    expect(f).toMatchObject({ kind: "product", tokens: "80", value: "90.5", cost: "30", minOrder: "", minLevel: "3", perGuestLimit: "1", stock: "12", ends: "2027-03-01" });
    expect(rewardFrom(f)).toMatchObject({ valueMinor: 9050, costMinor: 3000, perGuestLimit: 1, stock: 12 });
  });

  it("names the first field that doesn't read", () => {
    expect(rewardFrom({ ...base, nameAr: " " })).toBe("name");
    expect(rewardFrom({ ...base, tokens: "1.5" })).toBe("tokens");
    expect(rewardFrom({ ...base, value: "" })).toBe("value");
    expect(rewardFrom({ ...base, kind: "other", value: "" })).not.toBe("value");
    expect(rewardFrom({ ...base, perGuestLimit: "0" })).toBe("perGuestLimit");
    expect(rewardFrom({ ...base, starts: "2027-02-01", ends: "2027-01-01" })).toBe("dates");
  });

  it("shows what a reward costs against the spending that earned it", () => {
    // 7% back, 1 token = EGP 1: 50 tokens take EGP 714.29 of spending; an EGP 50 discount is 7% of it.
    expect(rewardEconomics(50, 5000, DEFAULT_CONFIG)).toEqual({ spendMinor: 71429, costPct: 7 });
    expect(rewardEconomics(80, 3000, DEFAULT_CONFIG)).toEqual({ spendMinor: 114286, costPct: 2.6 });
    expect(rewardEconomics(50, 5000, { ...DEFAULT_CONFIG, rewardRateBp: 0 })).toBeNull();
  });
});

describe("loyalty desk", () => {
  it("reads signed whole numbers for corrections", () => {
    expect(signed("+50")).toBe(50);
    expect(signed("-20")).toBe(-20);
    expect(signed("")).toBe(0);
    expect(signed("1.5")).toBeNull();
  });
});

describe("badge form", () => {
  const filled = { ...emptyBadge(), nameEn: "First week", nameAr: "أول أسبوع", kind: "streak" as const, goal: "7", xp: "300" };
  it("reads a badge and refuses what doesn't read", () => {
    expect(badgeFrom(filled, 40)).toMatchObject({ rule: { kind: "streak", target: 7 }, xpReward: 300, sort: 40, secret: false, status: "draft", startsAt: null, endsAt: null, icon: "⭐" });
    expect(badgeFrom({ ...filled, nameAr: " " })).toBe("name");
    expect(badgeFrom({ ...filled, goal: "0" })).toBe("goal");
    expect(badgeFrom({ ...filled, goal: "2.5" })).toBe("goal");
    expect(badgeFrom({ ...filled, xp: "-1" })).toBe("xp");
    expect(badgeFrom({ ...filled, starts: "2026-12-20", ends: "2026-12-10" })).toBe("dates");
  });
  it("takes spending goals in pounds and gives them back the same way", () => {
    const body = badgeFrom({ ...filled, kind: "spend", goal: "10,000".replace(",", "") }) as { rule: { target: number } };
    expect(body.rule.target).toBe(1_000_000);
    const row: BadgeRow = { id: "lac_1", name: { en: "Big", ar: "كبير" }, description: { en: "", ar: "" }, icon: "💎", rule: { kind: "spend", target: 1_250_050 }, xpReward: 500, secret: true, status: "published", startsAt: "2026-11-30T22:00:00.000Z", endsAt: null, sort: 0 };
    expect(badgeToForm(row)).toMatchObject({ kind: "spend", goal: "12500.5", xp: "500", secret: true, starts: "2026-12-01", ends: "" });
    expect(badgeFrom(badgeToForm(row))).toMatchObject({ rule: { kind: "spend", target: 1_250_050 }, secret: true, status: "published" });
  });
});

describe("challenge form", () => {
  const filled = { ...emptyChallenge(), nameEn: "Sweet tooth", nameAr: "بتحب الحلو", steps: [{ kind: "orders" as const, goal: "2", categoryId: "" }, { kind: "category" as const, goal: "1", categoryId: "cat_1" }], xp: "80", period: "week" as const };
  it("reads steps, and refuses what doesn't read", () => {
    expect(challengeFrom(filled, 10)).toMatchObject({ steps: [{ kind: "orders", target: 2 }, { kind: "category", target: 1, categoryId: "cat_1" }], period: "week", xpReward: 80, minLevel: 1, branchIds: [], sort: 10 });
    expect(challengeFrom({ ...filled, nameEn: "" })).toBe("name");
    expect(challengeFrom({ ...filled, steps: [] })).toBe("steps");
    expect(challengeFrom({ ...filled, steps: [{ kind: "orders", goal: "0", categoryId: "" }] })).toBe("goal");
    expect(challengeFrom({ ...filled, steps: [{ kind: "category", goal: "1", categoryId: "" }] })).toBe("section");
    expect(challengeFrom({ ...filled, minLevel: "0" })).toBe("minLevel");
    expect(challengeFrom({ ...filled, starts: "2027-01-10", ends: "2027-01-01" })).toBe("dates");
  });
  it("round-trips a saved challenge, spending in pounds", () => {
    const row: ChallengeRow = { id: "lch_1", name: { en: "Big month", ar: "شهر تقيل" }, description: { en: "", ar: "" }, icon: "💰", steps: [{ kind: "spend", target: 150_000 }], branchIds: ["br_1"], period: "month", minLevel: 3, xpReward: 200, status: "published", startsAt: null, endsAt: "2026-12-31T22:00:00.000Z", sort: 0 };
    const form = challengeToForm(row);
    expect(form).toMatchObject({ steps: [{ kind: "spend", goal: "1500", categoryId: "" }], minLevel: "3", ends: "2027-01-01", branchIds: ["br_1"] });
    expect(challengeFrom(form)).toMatchObject({ steps: [{ kind: "spend", target: 150_000 }], branchIds: ["br_1"], minLevel: 3, endsAt: "2027-01-01T00:00:00+02:00" });
  });
});

describe("stamp passport settings and designs", () => {
  it("shows the stamp rules and checks them", () => {
    const f = toForm(true, DEFAULT_CONFIG);
    expect(f).toMatchObject({ piecePoints: "100", piecesPerStamp: "6" });
    expect(configFrom({ ...f, piecePoints: "150", piecesPerStamp: "8" }, DEFAULT_CONFIG)).toMatchObject({ stamps: { piecePoints: 150, piecesPerStamp: 8 } });
    expect(configFrom({ ...f, piecePoints: "0" }, DEFAULT_CONFIG)).toBe("piecePoints");
    expect(configFrom({ ...f, piecesPerStamp: "1" }, DEFAULT_CONFIG)).toBe("piecesPerStamp");
    // Versions saved before stamps read the defaults, and a change shows in the history.
    const { stamps: _old, ...before } = DEFAULT_CONFIG;
    expect(toForm(true, before).piecePoints).toBe("100");
    expect(changedFields(DEFAULT_CONFIG, { ...DEFAULT_CONFIG, stamps: { piecePoints: 200, piecesPerStamp: 6 } })).toEqual(["Stamps"]);
  });

  it("reads a reveal order counted from 1 and sends it from 0", () => {
    const form = { nameEn: "Qaitbay Citadel", nameAr: "قلعة قايتباي", art: "qaitbay", order: "5, 6, 2, 3, 4, 1", status: "active" as const };
    expect(stampFrom(form, 6, 10)).toEqual({ name: { en: "Qaitbay Citadel", ar: "قلعة قايتباي" }, art: "qaitbay", revealOrder: [4, 5, 1, 2, 3, 0], status: "active", sort: 10 });
    expect(stampFrom({ ...form, order: "" }, 6)).toMatchObject({ revealOrder: null });
    expect(stampFrom({ ...form, order: "1 2 3" }, 6)).toBe("order");
    expect(stampFrom({ ...form, order: "1, 1, 2, 3, 4, 5" }, 6)).toBe("order");
    expect(stampFrom({ ...form, nameAr: " " }, 6)).toBe("name");
    expect(stampToForm({ id: "s", name: form.nameEn ? { en: form.nameEn, ar: form.nameAr } : { en: "", ar: "" }, art: "qaitbay", revealOrder: [4, 5, 1, 2, 3, 0], status: "active", sort: 0 }).order).toBe("5, 6, 2, 3, 4, 1");
  });
});
