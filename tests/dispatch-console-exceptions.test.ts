import { describe, expect, it } from "vitest";
import { exceptionsFor, lateBy, nextStep, stepTarget } from "../apps/dashboard/src/pages/dispatchExceptions";
import type { DispatchException, DispatchTask } from "../apps/dashboard/src/pages/dispatchModel";

/** The exception drawer and Rescue mode: the next step per kind, what concerns a selection, how late an order runs (vault: specs/Crumb Dispatch console layout, sections 9 and 10). */
const e = (id: number, category: string, o: Partial<DispatchException> = {}): DispatchException => ({ id, category, severity: "warning", state: "open", deliveryTaskId: null, driverId: null, recommendedAction: "", openedAt: "2026-10-27T20:00:00Z", ...o });

describe("Exception next steps", () => {
  it("asks for the step each kind needs", () => {
    expect(nextStep(e(1, "gps_lost"))).toBe("contact_driver");
    expect(nextStep(e(1, "driver_breakdown"))).toBe("rescue");
    expect(nextStep(e(1, "sla_risk"))).toBe("rescue");
    expect(nextStep(e(1, "external_courier_rejected"))).toBe("reassign");
    expect(nextStep(e(1, "kitchen_delay"))).toBe("review");
    expect(nextStep(e(1, "customer_unreachable"))).toBe("resolve");
  });

  it("takes the dispatcher to the driver for driver trouble, otherwise to the order", () => {
    expect(stepTarget(e(1, "gps_lost", { driverId: "d1", deliveryTaskId: "t1" }))).toEqual({ kind: "driver", id: "d1" });
    expect(stepTarget(e(1, "customer_unreachable", { driverId: "d1", deliveryTaskId: "t1" }))).toEqual({ kind: "order", id: "t1" });
    expect(stepTarget(e(1, "capacity_problem"))).toBeNull();
  });
});

describe("Exceptions for a selection", () => {
  const all = [e(1, "customer_unreachable", { deliveryTaskId: "t1", driverId: "d1" }), e(2, "gps_lost", { driverId: "d1" }), e(3, "kitchen_delay", { deliveryTaskId: "t2" }), e(4, "wrong_address", { deliveryTaskId: "t1", state: "resolved" })];

  it("keeps an order's and a driver's own open ones", () => {
    expect(exceptionsFor({ kind: "order", id: "t1" }, all).map((x) => x.id)).toEqual([1]);
    expect(exceptionsFor({ kind: "driver", id: "d1" }, all).map((x) => x.id)).toEqual([1, 2]);
    expect(exceptionsFor(null, all)).toEqual([]);
  });

  it("gathers a run's driver and orders", () => {
    expect(exceptionsFor({ kind: "run", id: "r1" }, all, ["t2"], "d1").map((x) => x.id)).toEqual([1, 2, 3]);
  });
});

describe("Rescue mode", () => {
  it("says how far past the SLA target the order is heading", () => {
    const x = { predictedDeliveryAt: "2026-10-27T20:48:00Z", task: { slaTargetAt: "2026-10-27T20:44:00Z" } } as Pick<DispatchTask, "predictedDeliveryAt" | "task">;
    expect(lateBy(x)).toBe(4);
    expect(lateBy({ ...x, task: { ...x.task, slaTargetAt: null } })).toBeNull();
  });
});
