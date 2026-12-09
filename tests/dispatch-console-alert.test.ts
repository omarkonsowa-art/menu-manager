import { describe, expect, it } from "vitest";
import { alertPhrase, alertTitle, newArrivals, tasksToWatch } from "../apps/dashboard/src/pages/dispatchAlert";
import type { DispatchTask } from "../apps/dashboard/src/pages/dispatchModel";
import { AR } from "../apps/dashboard/src/i18n/ar";

/** The Dispatcher Console's new-order alert: which orders are new, and what the alert says. */
const at = new Date(Date.UTC(2026, 11, 9, 12, 0)).toISOString();

function task(id: string, source?: string, externalRef: string | null = `O-261209-${id}`): DispatchTask {
  return {
    task: { id, deliveryState: "planning", kitchenState: "preparing", predictedReadyAt: null, readyAt: null, codAmount: 0, version: 1, instructions: null, customerComingAt: null, pin: null },
    order: { id: `ord_${id}`, externalRef, source, total: 10000, placedAt: at },
    sla: null,
    predictedDeliveryAt: at,
    readyWaitMinutes: null,
    rescue: null,
    queue: "preparing",
  };
}

describe("new arrivals", () => {
  it("never rings on the first load: what's already there is known", () => {
    const { seen, fresh } = newArrivals(null, [task("1"), task("2")]);
    expect(fresh).toEqual([]);
    expect([...seen].sort()).toEqual(["1", "2"]);
  });

  it("finds the orders that weren't there before", () => {
    const first = newArrivals(null, [task("1")]);
    const next = newArrivals(first.seen, [task("1"), task("2"), task("3")]);
    expect(next.fresh.map((x) => x.task.id)).toEqual(["2", "3"]);
    expect(newArrivals(next.seen, [task("1"), task("2"), task("3")]).fresh).toEqual([]);
  });

  it("doesn't call an order new again after it left the queue and came back", () => {
    const a = newArrivals(null, [task("1"), task("2")]);
    const b = newArrivals(a.seen, [task("2")]);
    expect(newArrivals(b.seen, [task("1"), task("2")]).fresh).toEqual([]);
  });
});

describe("switching branch", () => {
  it("watches nothing until the new branch's orders have loaded", () => {
    const old = { branchId: "b1", tasks: ["t1", "t2"] };
    expect(tasksToWatch("b2", old)).toBeUndefined();
    expect(tasksToWatch("b2", null)).toBeUndefined();
    expect(tasksToWatch("b2", { branchId: "b2", tasks: ["t3"] })).toEqual(["t3"]);
  });
});

describe("alert words", () => {
  it("names online, phone and WhatsApp orders with their number", () => {
    expect(alertPhrase(task("15", "crumb_online"))).toEqual({ phrase: "New online order {ref}", ref: "O-261209-15" });
    expect(alertPhrase(task("3", "phone", "P-261209-3")).phrase).toBe("New phone order {ref}");
    expect(alertPhrase(task("4", "whatsapp", "W-261209-4")).phrase).toBe("New WhatsApp order {ref}");
    expect(alertPhrase(task("abcdefgh", "foodics", null))).toEqual({ phrase: "New order {ref}", ref: "cdefgh" });
  });

  it("has Arabic for every alert phrase", () => {
    for (const s of ["crumb_online", "phone", "whatsapp", undefined]) expect(AR[alertPhrase(task("1", s)).phrase]).toBeTruthy();
  });

  it("counts new orders in the tab title", () => {
    expect(alertTitle("Dispatch", 2, "New orders")).toBe("(2) New orders · Dispatch");
    expect(alertTitle("Dispatch", 0, "New orders")).toBe("Dispatch");
  });
});
