/*
 * The staff orders list (Mabroom delivery, Milestone 1): a branch's orders for one day, from every
 * source, so staff can find an order, see where its delivery is, and cancel one taken by mistake.
 * Pure helpers here; the screen is DispatchOrders.tsx.
 */

/** One order as GET /orders answers it. */
export interface ListedOrder {
  id: string;
  number: string;
  source: string;
  channel: "delivery" | "pickup" | "dine_in" | string;
  state: "pending" | "accepted" | "cancelled" | "completed";
  total: number;
  paymentType: string | null;
  placedAt: string;
  scheduledFor: string | null;
  customer: { name: string | null; phone: string | null } | null;
  address: { text: string; area: string | null } | null;
  units: number;
  delivery: { deliveryState: string; kitchenState: string } | null;
  editable: boolean;
}

export interface OrdersAnswer {
  orders: ListedOrder[];
  truncated: boolean;
}

/** A local calendar day as the API's since and until: midnight to the next midnight, in this computer's time zone. */
export function dayWindow(day: string): { since: Date; until: Date } {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return { since: new Date(y, m - 1, d), until: new Date(y, m - 1, d + 1) };
}

/** Today as a date input's value (YYYY-MM-DD), local time. */
export const today = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

/** Where an order is, in a few words staff know: the delivery's step, or the order's own state. */
export function progress(o: ListedOrder): string {
  if (o.state === "cancelled") return "Cancelled";
  if (o.state === "pending") return "Waiting to be accepted";
  const d = o.delivery?.deliveryState;
  if (d) return DELIVERY_PROGRESS[d] ?? d;
  if (o.state === "completed") return "Completed";
  return o.channel === "pickup" ? "Pickup" : "Open|orders";
}

const DELIVERY_PROGRESS: Record<string, string> = {
  planning: "Not assigned",
  assigned: "Assigned",
  at_pickup: "Driver at the branch",
  picked_up: "Picked up",
  at_customer: "At the customer",
  delivered: "Delivered",
  failed: "Delivery failed",
  cancelled: "Cancelled",
};

/** Which tone a progress pill takes: done, needs an eye, or neither. */
export function tone(o: ListedOrder): "ok" | "warn" | "" {
  if (o.state === "cancelled" || o.delivery?.deliveryState === "failed") return "warn";
  if (o.state === "completed" || o.delivery?.deliveryState === "delivered") return "ok";
  return "";
}

/** The source as staff say it. */
export const SOURCE_LABEL: Record<string, string> = { phone: "Phone|order-source", whatsapp: "WhatsApp", crumb_online: "Online|order-source", foodics: "Foodics" };

export type OrderFilter = "all" | "open" | "delivery" | "cancelled";

/** Open: not cancelled and not finished (delivered, or completed without a delivery). */
export const isOpen = (o: ListedOrder) => (o.state === "accepted" || o.state === "pending") && !["delivered", "failed", "cancelled"].includes(o.delivery?.deliveryState ?? "");

/** The orders a filter and a search keep: number, customer name, phone digits or address. */
export function filterOrders(orders: ListedOrder[], filter: OrderFilter, search: string): ListedOrder[] {
  const q = search.trim().toLowerCase();
  const digits = q.replace(/\D/g, "");
  return orders.filter((o) => {
    if (filter === "open" && !isOpen(o)) return false;
    if (filter === "delivery" && o.channel !== "delivery") return false;
    if (filter === "cancelled" && o.state !== "cancelled") return false;
    if (!q) return true;
    if (o.number.toLowerCase().includes(q)) return true;
    if (o.customer?.name?.toLowerCase().includes(q)) return true;
    if (digits.length >= 3 && o.customer?.phone?.replace(/\D/g, "").includes(digits)) return true;
    return !!(o.address && `${o.address.text} ${o.address.area ?? ""}`.toLowerCase().includes(q));
  });
}

/** The day at a glance: orders that count (not cancelled), their takings, and how many are still open. */
export function daySummary(orders: ListedOrder[]) {
  const live = orders.filter((o) => o.state !== "cancelled");
  return {
    count: live.length,
    total: live.reduce((n, o) => n + o.total, 0),
    open: orders.filter(isOpen).length,
    cancelled: orders.length - live.length,
    cash: live.filter((o) => o.paymentType === "cash").reduce((n, o) => n + o.total, 0),
  };
}
