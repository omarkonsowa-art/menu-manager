import { describe, expect, it } from "vitest";
import { dayWindow, daySummary, filterOrders, isOpen, progress, today, tone, type ListedOrder } from "../apps/dashboard/src/pages/ordersList";

/** The Dispatcher Console's orders list: a day's window, where each order is, filters and the day's totals. */
const order = (o: Partial<ListedOrder> = {}): ListedOrder => ({
  id: "o1",
  number: "P-261209-1",
  source: "phone",
  channel: "delivery",
  state: "accepted",
  total: 25000,
  paymentType: "cash",
  placedAt: "2026-12-09T10:00:00Z",
  scheduledFor: null,
  customer: { name: "Mona", phone: "0100 555 1234" },
  address: { text: "12 Syria St", area: "Roushdy" },
  units: 3,
  delivery: { deliveryState: "planning", kitchenState: "new" },
  editable: true,
  ...o,
});

describe("orders list", () => {
  it("asks for one local day, midnight to midnight", () => {
    const { since, until } = dayWindow("2026-12-09");
    expect([since.getFullYear(), since.getMonth(), since.getDate(), since.getHours()]).toEqual([2026, 11, 9, 0]);
    expect([until.getDate(), until.getHours()]).toEqual([10, 0]);
    expect(dayWindow("2026-12-31").until.getFullYear()).toBe(2027);
    expect(today(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });

  it("says where an order is: its delivery step, else its own state", () => {
    expect(progress(order())).toBe("Not assigned");
    expect(progress(order({ delivery: { deliveryState: "picked_up", kitchenState: "ready" } }))).toBe("Picked up");
    expect(progress(order({ state: "cancelled" }))).toBe("Cancelled");
    expect(progress(order({ channel: "pickup", delivery: null }))).toBe("Pickup");
    expect(progress(order({ delivery: null, state: "completed" }))).toBe("Completed");
    expect(tone(order({ delivery: { deliveryState: "delivered", kitchenState: "ready" } }))).toBe("ok");
    expect(tone(order({ delivery: { deliveryState: "failed", kitchenState: "ready" } }))).toBe("warn");
    expect(tone(order())).toBe("");
  });

  it("filters by open, delivery and cancelled, and finds by number, name, phone digits or address", () => {
    const orders = [
      order({ id: "a" }),
      order({ id: "b", number: "W-261209-2", source: "whatsapp", channel: "pickup", delivery: null, customer: { name: "Hoda", phone: "01229998877" }, address: null }),
      order({ id: "c", number: "P-261209-3", state: "cancelled", delivery: { deliveryState: "cancelled", kitchenState: "new" } }),
      order({ id: "d", number: "P-261209-4", delivery: { deliveryState: "delivered", kitchenState: "ready" }, address: { text: "5 Fouad St", area: "Raml" } }),
    ];
    const ids = (xs: ListedOrder[]) => xs.map((o) => o.id);
    expect(ids(filterOrders(orders, "open", ""))).toEqual(["a", "b"]);
    expect(ids(filterOrders(orders, "delivery", ""))).toEqual(["a", "c", "d"]);
    expect(ids(filterOrders(orders, "cancelled", ""))).toEqual(["c"]);
    expect(ids(filterOrders(orders, "all", "w-2612"))).toEqual(["b"]);
    expect(ids(filterOrders(orders, "all", "hoda"))).toEqual(["b"]);
    expect(ids(filterOrders(orders, "all", "998 877"))).toEqual(["b"]);
    expect(ids(filterOrders(orders, "all", "raml"))).toEqual(["d"]);
    // Two digits are too few to search phones by.
    expect(ids(filterOrders(orders, "all", "55"))).toEqual([]);
    expect(ids(filterOrders(orders, "all", "555"))).toEqual(["a", "c", "d"]);
    expect(isOpen(orders[3]!)).toBe(false);
  });

  it("totals the day without cancelled orders, with cash apart", () => {
    const sum = daySummary([order({ total: 20000 }), order({ total: 15000, paymentType: "card" }), order({ total: 9000, state: "cancelled" })]);
    expect(sum).toEqual({ count: 2, total: 35000, open: 2, cancelled: 1, cash: 20000 });
  });
});
