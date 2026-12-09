import { describe, expect, it } from "vitest";
import { newRunIds, wakeLocker, type WakeLockSentinelLike } from "../apps/dispatch-driver/src/alert";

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

describe("driver app screen wake lock", () => {
  const fakeLocks = () => {
    const made: { released: boolean }[] = [];
    const resolvers: (() => void)[] = [];
    const request = () =>
      new Promise<WakeLockSentinelLike>((resolve) => {
        const s = { released: false };
        made.push(s);
        resolvers.push(() => resolve({ release: async () => void (s.released = true), addEventListener: () => undefined }));
      });
    return { made, resolvers, request };
  };

  it("asks once while a request is pending, so a burst of taps holds one lock", async () => {
    const f = fakeLocks();
    const locker = wakeLocker(f.request, () => true);
    const a = locker.take();
    const b = locker.take();
    f.resolvers.forEach((r) => r());
    await Promise.all([a, b]);
    expect(f.made).toHaveLength(1);
    locker.stop();
    expect(f.made.every((s) => s.released)).toBe(true);
  });

  it("gives back a lock granted after the shift ended", async () => {
    const f = fakeLocks();
    const locker = wakeLocker(f.request, () => true);
    const a = locker.take();
    locker.stop();
    f.resolvers[0]!();
    await a;
    await Promise.resolve();
    expect(f.made[0]!.released).toBe(true);
  });
});
