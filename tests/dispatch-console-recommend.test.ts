import { describe, expect, it } from "vitest";
import { bestPairs, partnerOf, routeOf, wholeMinutes, type BatchProposal } from "../apps/dashboard/src/pages/dispatchRecommend";

/** What Crumb recommends on the console: one batch per card, the route in words (vault: specs/Crumb Dispatch console layout, section 6). */
function pair(a: string, b: string, saving: number, driverId = "d1"): BatchProposal {
  return { taskIds: [a, b], driverId, name: driverId, stops: [], combinedMinutes: 10, separateMinutes: 10 + saving, savingMinutes: saving, delayMinutes: {}, marginMinutes: {}, holdMinutes: {} };
}

describe("Crumb Recommendation badge", () => {
  it("gives each order the best batch whose partner is still free, the same on both cards", () => {
    const pairs = bestPairs([pair("a", "b", 9), pair("a", "c", 7), pair("c", "d", 5), pair("b", "e", 4)]);
    expect(pairs.get("a")).toBe(pairs.get("b"));
    expect(partnerOf(pairs.get("a")!, "a")).toBe("b");
    expect(partnerOf(pairs.get("b")!, "b")).toBe("a");
    expect(partnerOf(pairs.get("c")!, "c")).toBe("d");
    expect(pairs.has("e")).toBe(false);
  });
});

describe("Recommended route", () => {
  it("names the branch once per visit and each drop-off by its order", () => {
    const ref = (id: string) => `#${id}`;
    expect(
      routeOf(
        [
          { kind: "pickup", branchId: "br_1" },
          { kind: "pickup", branchId: "br_1" },
          { kind: "dropoff", taskId: "1521" },
          { kind: "dropoff", taskId: "1524" },
        ],
        ref,
      ),
    ).toEqual([{ kind: "branch" }, { kind: "order", ref: "#1521" }, { kind: "order", ref: "#1524" }]);
  });

  it("shows any minute that counts as at least one", () => {
    expect(wholeMinutes(0.3)).toBe(1);
    expect(wholeMinutes(4.6)).toBe(5);
    expect(wholeMinutes(0)).toBe(0);
    expect(wholeMinutes(-2)).toBe(0);
  });
});
