import { and, desc, eq, inArray, max } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { phoneKey } from "./orders";

const { coreCustomers, coreAddresses, coreOrders, coreOrderItems, branches } = schema;

/** How many recent orders a lookup shows: enough to repeat a usual order, not a history screen. */
const RECENT_ORDERS = 5;

export interface CustomerLookup {
  customer: { id: string; name: string | null; phone: string | null; email: string | null; createdAt: Date } | null;
  /** Saved addresses, the most recently used first. */
  addresses: { id: string; text: string; area: string | null; lat: number | null; lng: number | null; notes: string | null; lastUsedAt: Date | null }[];
  /** Recent orders at branches the caller can see, newest first, with their lines for a quick repeat. */
  orders: {
    id: string;
    number: string;
    source: string;
    branchId: string;
    branchName: string;
    channel: string;
    state: string;
    total: number;
    placedAt: Date;
    items: { itemId: string | null; name: string; quantity: number; options: { optionId: string | null; name: string }[] }[];
  }[];
  /** All the customer's orders in the organization, for "regular" at a glance. */
  orderCount: number;
}

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/**
 * Finds a caller by phone, the way orders store them (one customer per organization and phone, see
 * phoneKey), with saved addresses and recent orders so staff can confirm the address and repeat an order.
 * `visibleBranch` limits recent orders to branches the caller can see.
 */
export async function lookupCustomer(db: Db, organizationId: string, phone: string, visibleBranch: (b: { id: string; brandId: string }) => boolean): Promise<CustomerLookup> {
  const key = phoneKey(phone);
  if (!key) throw fail(400, "Type the full phone number");
  const [customer] = await db.select().from(coreCustomers).where(and(eq(coreCustomers.organizationId, organizationId), eq(coreCustomers.phoneKey, key)));
  if (!customer) return { customer: null, addresses: [], orders: [], orderCount: 0 };

  const used = await db
    .select({ addressId: coreOrders.addressId, at: max(coreOrders.placedAt) })
    .from(coreOrders)
    .where(eq(coreOrders.customerId, customer.id))
    .groupBy(coreOrders.addressId);
  const lastUsed = new Map(used.map((u) => [u.addressId, u.at]));
  const addresses = (await db.select().from(coreAddresses).where(eq(coreAddresses.customerId, customer.id)))
    .map((a) => ({ id: a.id, text: a.text, area: a.area, lat: a.lat, lng: a.lng, notes: a.notes, lastUsedAt: lastUsed.get(a.id) ?? null, createdAt: a.createdAt }))
    .sort((a, b) => (b.lastUsedAt ?? b.createdAt).getTime() - (a.lastUsedAt ?? a.createdAt).getTime())
    .map(({ createdAt: _, ...a }) => a);

  const all = await db
    .select({ order: coreOrders, branchName: branches.nameEn, brandId: branches.brandId })
    .from(coreOrders)
    .innerJoin(branches, eq(branches.id, coreOrders.branchId))
    .where(eq(coreOrders.customerId, customer.id))
    .orderBy(desc(coreOrders.placedAt));
  const recent = all.filter((r) => visibleBranch({ id: r.order.branchId, brandId: r.brandId })).slice(0, RECENT_ORDERS);
  const lines = recent.length ? await db.select().from(coreOrderItems).where(inArray(coreOrderItems.orderId, recent.map((r) => r.order.id))).orderBy(coreOrderItems.sort) : [];

  return {
    customer: { id: customer.id, name: customer.name, phone: customer.phone, email: customer.email, createdAt: customer.createdAt },
    addresses,
    orders: recent.map(({ order: o, branchName }) => ({
      id: o.id,
      number: o.externalRef,
      source: o.source,
      branchId: o.branchId,
      branchName,
      channel: o.channel,
      state: o.commercialState,
      total: o.total,
      placedAt: o.placedAt,
      items: lines.filter((l) => l.orderId === o.id).map((l) => ({ itemId: l.itemId, name: l.name, quantity: l.quantity, options: l.options.map((x) => ({ optionId: x.optionId, name: x.name })) })),
    })),
    orderCount: all.length,
  };
}
