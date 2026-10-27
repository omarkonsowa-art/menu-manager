import { describe, expect, it } from "vitest";
import type { DispatchDriver, DispatchTask } from "../apps/dashboard/src/pages/dispatchModel";
import type { Candidate, Recommendation } from "../apps/dashboard/src/pages/dispatchRecommend";
import { placeStop, type RunStop } from "../apps/dashboard/src/pages/dispatchRun";
import { dropVerdict, localResults, mergeResults, SLOWER_MINUTES } from "../apps/dashboard/src/pages/dispatchSearch";

/** The console's search and drag-and-drop (vault: specs/Crumb Dispatch console layout, section 7). */
const task = (id: string, ref: string) => ({ task: { id }, order: { id: `ord_${id}`, externalRef: ref } }) as unknown as DispatchTask;
const driver = (id: string, name: string, phone: string | null = null) => ({ driver: { id }, name, phone, status: "available" }) as unknown as DispatchDriver;
const tasks = [task("t1", "1521"), task("t2", "1524"), task("t3", "2210")];
const drivers = [driver("d1", "Ahmed Fathy", "0100 555 1234"), driver("d2", "Karim", "0111 222 3333")];

describe("Console search", () => {
  it("finds orders by number, with or without #, and drivers by name or phone, orders first", () => {
    expect(localResults("152", tasks, drivers).map((r) => r.id)).toEqual(["t1", "t2"]);
    expect(localResults("#1524", tasks, drivers).map((r) => r.id)).toEqual(["t2"]);
    expect(localResults("ahm", tasks, drivers).map((r) => [r.kind, r.id])).toEqual([["driver", "d1"]]);
    expect(localResults("01005551234", tasks, drivers).map((r) => r.id)).toEqual(["d1"]);
    expect(localResults("1234", tasks, drivers).map((r) => r.id)).toEqual(["d1"]);
    expect(localResults("  ", tasks, drivers)).toEqual([]);
  });

  it("adds the server's customer matches after the local ones, each order once", () => {
    const local = localResults("1521", tasks, drivers);
    const merged = mergeResults(local, [
      { taskId: "t1", match: "order", orderRef: "1521", customerName: "Mona Adel", area: "Roushdy" },
      { taskId: "t3", match: "phone", orderRef: "2210", customerName: "Hany", area: null },
    ]);
    expect(merged).toEqual([
      { kind: "order", id: "t1", ref: "1521", why: "order", customerName: "Mona Adel", area: "Roushdy" },
      { kind: "order", id: "t3", ref: "2210", why: "phone", customerName: "Hany", area: null },
    ]);
  });
});

const at = (min: number) => new Date(Date.UTC(2026, 9, 27, 20, min)).toISOString();
const candidate = (driverId: string, arrives: number, margin: number, o: Partial<Candidate> = {}): Candidate => ({
  driverId,
  name: driverId,
  runId: null,
  taskIds: ["t1"],
  stops: [{ kind: "pickup", branchId: "br" }, { kind: "dropoff", taskId: "t1" }],
  deliveredAt: at(arrives),
  marginMinutes: margin,
  approachMinutes: 3,
  addedDrivingMinutes: 10,
  otherDelayMinutes: 0,
  positives: [],
  tradeoffs: [],
  recommended: false,
  ...o,
});
const rec = (candidates: Candidate[], excluded: Recommendation["excluded"] = []): Recommendation => ({ taskId: "t1", externalOnly: false, candidates, excluded });

describe("Dropping an order on a driver", () => {
  const best = candidate("ahmed", 20, 12, { recommended: true });

  it("confirms Crumb's own pick, or one as good", () => {
    expect(dropVerdict(rec([best]), "ahmed")).toMatchObject({ kind: "ok", harms: [] });
    expect(dropVerdict(rec([best, candidate("karim", 22, 10)]), "karim")).toMatchObject({ kind: "ok", harms: [] });
  });

  it("says what's worse about another driver and names Crumb's pick as the alternative", () => {
    const late = dropVerdict(rec([best, candidate("sami", 40, -6)]), "sami");
    expect(late).toMatchObject({ kind: "not_recommended", harms: [{ code: "late", minutes: 6 }] });
    expect(late.best?.driverId).toBe("ahmed");
    const slow = dropVerdict(rec([best, candidate("karim", 20 + SLOWER_MINUTES, 7)]), "karim");
    expect(slow).toMatchObject({ kind: "not_recommended", harms: [{ code: "slower", minutes: SLOWER_MINUTES }] });
    const busy = dropVerdict(rec([best, candidate("omar", 21, 11, { runId: "r1", otherDelayMinutes: 4.4, tradeoffs: [{ code: "changes_locked_run", runId: "r1" }] })]), "omar");
    expect(busy).toMatchObject({ kind: "not_recommended", harms: [{ code: "delays_others", minutes: 4 }, { code: "changes_locked_run" }] });
  });

  it("keeps Crumb's pick confirmable even when every choice is late, and says so", () => {
    expect(dropVerdict(rec([candidate("ahmed", 30, -3, { recommended: true })]), "ahmed")).toMatchObject({ kind: "ok", harms: [{ code: "late", minutes: 3 }] });
  });

  it("explains a driver Crumb rules out, and one not on shift", () => {
    expect(dropVerdict(rec([best], [{ driverId: "karim", reason: "over_capacity", name: "Karim" }]), "karim")).toMatchObject({ kind: "excluded", reason: "over_capacity" });
    expect(dropVerdict(rec([best]), "nobody")).toMatchObject({ kind: "excluded", reason: "off_shift" });
  });
});

describe("Dragging a stop in the route editor", () => {
  const stop = (id: string, kind: RunStop["kind"], done = false): RunStop => ({ id, kind, branchId: kind === "pickup" ? "br" : null, deliveryTaskId: kind === "dropoff" ? id : null, sequence: 0, arrivedAt: null, completedAt: done ? at(0) : null });
  const stops = [stop("p", "pickup"), stop("a", "dropoff"), stop("b", "dropoff"), stop("c", "dropoff")];
  const order = ["p", "a", "b", "c"];

  it("moves a stop several places at once", () => {
    expect(placeStop(order, stops, 3, 1)).toEqual(["p", "c", "a", "b"]);
    expect(placeStop(order, stops, 1, 3)).toEqual(["p", "b", "c", "a"]);
  });

  it("refuses the same moves the arrows refuse", () => {
    expect(placeStop(order, stops, 2, 0)).toBeNull();
    expect(placeStop(order, stops, 2, 2)).toBeNull();
    const done = [stop("p", "pickup", true), stop("a", "dropoff", true), stop("b", "dropoff"), stop("c", "dropoff")];
    expect(placeStop(order, done, 3, 1)).toBeNull();
    expect(placeStop(order, done, 3, 2)).toEqual(["p", "a", "c", "b"]);
  });
});
