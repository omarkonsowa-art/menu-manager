import { and, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { schema, type Db } from "@menu/db";

const { coreAddresses, coreCustomers, coreOrders, dispatchDeliveryTasks } = schema;

const OPEN = ["planning", "assigned", "at_pickup", "picked_up", "at_customer"] as const;
const LIMIT = 8;

export interface SearchHit {
  taskId: string;
  /** What the words matched, so the console can say why the order came up. */
  match: "order" | "phone" | "name" | "area" | "address";
  orderRef: string;
  customerName: string | null;
  area: string | null;
}

/** A LIKE pattern for text as typed: its own % and _ are literal. */
const containing = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * The Dispatcher Console's search for a branch's open orders (vault: specs/Crumb Dispatch console
 * layout, section 7): by order number, the customer's phone (any run of four or more digits, with or
 * without the leading 0 or country code), the customer's name, the area or the address. Useful when
 * a customer calls. The phone itself never comes back, only the order it belongs to.
 */
export async function searchOrders(db: Db, organizationId: string, branchId: string, query: string): Promise<SearchHit[]> {
  const q = query.trim().slice(0, 80);
  if (q.length < 2) return [];
  const words = containing(q);
  const digits = q.replace(/\D/g, "").replace(/^00/, "").replace(/^20(?=1)/, "").replace(/^0/, "");
  const phone = digits.length >= 4 && /^[\d\s()+-]+$/.test(q) ? sql`${coreCustomers.phoneKey} like ${containing(digits)}` : null;
  const matches: SQL[] = [ilike(coreOrders.externalRef, containing(q.replace(/^#/, ""))), ilike(coreCustomers.name, words), ilike(coreAddresses.area, words), ilike(coreAddresses.text, words)];
  if (phone) matches.push(phone);

  const rows = await db
    .select({
      taskId: dispatchDeliveryTasks.id,
      orderRef: coreOrders.externalRef,
      customerName: coreCustomers.name,
      phoneKey: coreCustomers.phoneKey,
      area: coreAddresses.area,
      address: coreAddresses.text,
    })
    .from(dispatchDeliveryTasks)
    .innerJoin(coreOrders, eq(coreOrders.id, dispatchDeliveryTasks.orderId))
    .leftJoin(coreCustomers, eq(coreCustomers.id, coreOrders.customerId))
    .leftJoin(coreAddresses, eq(coreAddresses.id, coreOrders.addressId))
    .where(and(eq(dispatchDeliveryTasks.organizationId, organizationId), eq(dispatchDeliveryTasks.branchId, branchId), inArray(dispatchDeliveryTasks.deliveryState, [...OPEN]), or(...matches)))
    .limit(50);

  const lower = q.toLowerCase();
  const has = (v: string | null) => !!v && v.toLowerCase().includes(lower);
  const hits = rows.map((r): SearchHit => {
    const match: SearchHit["match"] = has(r.orderRef) || has(`#${r.orderRef}`) ? "order" : phone && r.phoneKey?.includes(digits) ? "phone" : has(r.customerName) ? "name" : has(r.area) ? "area" : "address";
    return { taskId: r.taskId, match, orderRef: r.orderRef, customerName: r.customerName, area: r.area };
  });
  // The most specific match first: an order number or a phone names one order; an area names many.
  const rank: Record<SearchHit["match"], number> = { order: 0, phone: 1, name: 2, area: 3, address: 4 };
  return hits.sort((a, b) => rank[a.match] - rank[b.match]).slice(0, LIMIT);
}
