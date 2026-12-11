import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, configProblems } from "@crumb/loyalty";
import { changedFields, configFrom, toForm } from "../apps/dashboard/src/pages/loyaltyModel";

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
