import { describe, expect, it } from "vitest";
import { rulesFrom, toForm } from "../apps/dashboard/src/pages/loyaltyModel";

/** The Guest points screen's form: typed the way people read the rules, sent the way the API stores them. */
describe("guest points form", () => {
  const rules = { enabled: true, earnRateMilli: 7493, streakStepPct: 10, streakMaxPct: 150, redeemPoints: 1000, redeemValue: 1000, minRedeem: 1000, expiryMonths: 12 };

  it("shows 7.493 points, x1.5 and 10 EGP, and sends back the same rules", () => {
    const form = toForm(rules);
    expect(form).toMatchObject({ rate: "7.493", cap: "1.5", redeemValue: "10", expiry: "12" });
    expect(rulesFrom(form)).toEqual(rules);
  });

  it("takes an empty expiry as never and a comma as the decimal point", () => {
    expect(rulesFrom({ ...toForm(rules), expiry: "", rate: "7,5" })).toMatchObject({ expiryMonths: null, earnRateMilli: 7500 });
  });

  it("says what's wrong instead of sending a bad rule", () => {
    expect(typeof rulesFrom({ ...toForm(rules), rate: "" })).toBe("string");
    expect(typeof rulesFrom({ ...toForm(rules), step: "2.5" })).toBe("string");
    expect(typeof rulesFrom({ ...toForm(rules), cap: "0.5" })).toBe("string");
    expect(typeof rulesFrom({ ...toForm(rules), redeemValue: "0" })).toBe("string");
    expect(typeof rulesFrom({ ...toForm(rules), expiry: "200" })).toBe("string");
  });
});
