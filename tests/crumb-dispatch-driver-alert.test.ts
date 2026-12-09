import { describe, expect, it } from "vitest";
import { newRunIds } from "../apps/dispatch-driver/src/alert";

describe("driver app new-run alert", () => {
  it("stays quiet on the first load, when the driver is already looking", () => {
    expect(newRunIds(null, ["run_a"])).toEqual([]);
  });
  it("alerts for a run that wasn't there before", () => {
    expect(newRunIds(new Set(), ["run_a"])).toEqual(["run_a"]);
    expect(newRunIds(new Set(["run_a"]), ["run_a", "run_b"])).toEqual(["run_b"]);
  });
  it("stays quiet when the same run reloads or one ends", () => {
    expect(newRunIds(new Set(["run_a", "run_b"]), ["run_b"])).toEqual([]);
  });
});
