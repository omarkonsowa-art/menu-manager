import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { makeEvent, newId, type Actor, type CrumbEvent, type OrderChannel, type OrderSource } from "@crumb/core";
import { schema, type Db } from "@menu/db";
import { activeModules } from "./accounts";
import { syncDeliveryTask } from "./dispatch";
import { recordEvents } from "./events";

const { coreOrders, coreOrderItems, coreCustomers, coreAddresses, branches, brands, products, optionGroups, options } = schema;

/**
 * One order as a source sends it, already mapped to Crumb's shape by that source's adapter
 * (Foodics first). Money in minor units. Items are matched to Crumb items by POS reference, then SKU.
 */
export interface OrderInput {
  source: OrderSource;
  externalRef: string;
  branchId: string;
  channel: OrderChannel;
  state: "pending" | "accepted" | "cancelled" | "completed";
  placedAt: string;
  /** When the customer wants it, for an order placed ahead. Leave out for as soon as possible. */
  scheduledFor?: string | null;
  subtotal: number;
  discount?: number;
  deliveryFee?: number;
  total: number;
  paymentType?: "cash" | "card" | "online" | "other" | null;
  notes?: string | null;
  customer?: { name?: string | null; phone?: string | null; email?: string | null } | null;
  address?: { text: string; area?: string | null; lat?: number | null; lng?: number | null; notes?: string | null } | null;
  items: {
    /** The Crumb item itself, for orders taken in Crumb (phone, WhatsApp, online). Must be the branch brand's. */
    itemId?: string | null;
    externalRef?: string | null;
    sku?: string | null;
    name: string;
    quantity: number;
    unitPrice: number;
    notes?: string | null;
    options?: { optionId?: string | null; externalRef?: string | null; name: string; price: number }[];
  }[];
}

export interface IngestResult {
  orderId: string;
  created: boolean;
  /** Source lines that matched no Crumb item: listed for review, never created (same rule as POS menu imports). */
  unmatched: string[];
}

/** Digits with the country code, for matching the same phone across sources. Egyptian local numbers (01…) get 20. */
export function phoneKey(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "").replace(/^00/, "");
  if (digits.length < 8) return null;
  return digits.startsWith("0") ? `20${digits.slice(1)}` : digits;
}

const bad = (message: string) => Object.assign(new Error(message), { status: 400 });

function check(input: OrderInput) {
  const money = (n: unknown) => Number.isInteger(n) && (n as number) >= 0;
  if (!input.externalRef?.trim()) throw bad("Order needs its source reference");
  if (!money(input.subtotal) || !money(input.total) || !money(input.discount ?? 0) || !money(input.deliveryFee ?? 0)) throw bad("Amounts must be whole, non-negative minor units");
  if (Number.isNaN(Date.parse(input.placedAt))) throw bad("placedAt must be a date");
  if (input.scheduledFor != null && Number.isNaN(Date.parse(input.scheduledFor))) throw bad("scheduledFor must be a date");
  for (const i of input.items) if (!Number.isInteger(i.quantity) || i.quantity < 1 || !money(i.unitPrice)) throw bad(`Bad quantity or price on ${i.name}`);
}

/**
 * Records an order from a source in the shared Crumb order tables, idempotently: the same source
 * reference updates the same order. Writes ORDER_CREATED, ORDER_UPDATED or ORDER_CANCELLED to the
 * event log in the same transaction.
 */
export async function ingestOrder(db: Db, organizationId: string, input: OrderInput, actor: Actor): Promise<IngestResult> {
  check(input);
  return db.transaction(async (tx) => {
    const [branch] = await tx
      .select({ id: branches.id, brandId: branches.brandId })
      .from(branches)
      .innerJoin(brands, eq(brands.id, branches.brandId))
      .where(and(eq(branches.id, input.branchId), eq(brands.organizationId, organizationId)));
    if (!branch) throw bad("Branch not found in this organization");

    // Customer: one per organization and phone; a name or email learnt later fills the gaps.
    let customerId: string | null = null;
    const key = phoneKey(input.customer?.phone);
    if (input.customer && key) {
      const [found] = await tx.select().from(coreCustomers).where(and(eq(coreCustomers.organizationId, organizationId), eq(coreCustomers.phoneKey, key)));
      if (found) {
        customerId = found.id;
        const fill = { name: found.name ?? input.customer.name ?? null, email: found.email ?? input.customer.email ?? null };
        if (fill.name !== found.name || fill.email !== found.email) await tx.update(coreCustomers).set({ ...fill, updatedAt: new Date() }).where(eq(coreCustomers.id, found.id));
      } else {
        customerId = newId("customer");
        await tx.insert(coreCustomers).values({ id: customerId, organizationId, name: input.customer.name ?? null, phone: input.customer.phone ?? null, phoneKey: key, email: input.customer.email ?? null });
      }
    }
    let addressId: string | null = null;
    if (customerId && input.address?.text.trim()) {
      const text = input.address.text.trim();
      const [same] = await tx.select({ id: coreAddresses.id }).from(coreAddresses).where(and(eq(coreAddresses.customerId, customerId), eq(coreAddresses.text, text)));
      addressId = same?.id ?? newId("address");
      const { lat, lng } = input.address;
      if (!same) await tx.insert(coreAddresses).values({ id: addressId, customerId, text, area: input.address.area ?? null, lat: lat ?? null, lng: lng ?? null, notes: input.address.notes ?? null });
      // A pin sent with a saved address is the newest word on where its door is (staff just placed it,
      // or the customer just shared it), so it moves the saved pin. An order without one leaves it.
      else if (lat != null && lng != null) await tx.update(coreAddresses).set({ lat, lng }).where(eq(coreAddresses.id, same.id));
    }

    // Items: match each line to the brand's catalog by Crumb id, then POS reference, then SKU.
    const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))];
    const refs = uniq(input.items.flatMap((i) => [i.externalRef, i.sku]));
    const itemIds = uniq(input.items.map((i) => i.itemId));
    const catalog = refs.length || itemIds.length
      ? await tx.select({ id: products.id, posRef: products.posRef, sku: products.sku }).from(products).where(and(eq(products.brandId, branch.brandId), or(...(itemIds.length ? [inArray(products.id, itemIds)] : []), ...(refs.length ? [inArray(products.posRef, refs), inArray(products.sku, refs)] : [])), isNull(products.archivedAt)))
      : [];
    const optRefs = uniq(input.items.flatMap((i) => (i.options ?? []).map((o) => o.externalRef)));
    const optIds = uniq(input.items.flatMap((i) => (i.options ?? []).map((o) => o.optionId)));
    const optionRows = optRefs.length || optIds.length
      ? await tx.select({ id: options.id, posRef: options.posRef }).from(options).innerJoin(optionGroups, eq(optionGroups.id, options.groupId)).innerJoin(products, eq(products.id, optionGroups.productId)).where(and(eq(products.brandId, branch.brandId), or(...(optIds.length ? [inArray(options.id, optIds)] : []), ...(optRefs.length ? [inArray(options.posRef, optRefs)] : []))))
      : [];
    const unmatched: string[] = [];
    const lines = input.items.map((i, sort) => {
      const item = catalog.find((p) => (i.itemId && p.id === i.itemId) || (i.externalRef && p.posRef === i.externalRef) || (i.sku && p.sku === i.sku));
      if (!item) unmatched.push(i.name);
      return {
        itemId: item?.id ?? null,
        externalItemRef: i.externalRef ?? i.sku ?? null,
        name: i.name,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        notes: i.notes ?? null,
        sort,
        options: (i.options ?? []).map((o) => ({ optionId: optionRows.find((r) => (o.optionId && r.id === o.optionId) || (o.externalRef && r.posRef === o.externalRef))?.id ?? null, externalRef: o.externalRef ?? null, name: o.name, price: o.price })),
      };
    });

    const values = {
      organizationId,
      branchId: branch.id,
      source: input.source,
      externalRef: input.externalRef.trim(),
      channel: input.channel,
      commercialState: input.state,
      customerId,
      addressId,
      subtotal: input.subtotal,
      discount: input.discount ?? 0,
      deliveryFee: input.deliveryFee ?? 0,
      total: input.total,
      paymentType: input.paymentType ?? null,
      notes: input.notes ?? null,
      placedAt: new Date(input.placedAt),
      scheduledFor: input.scheduledFor == null ? null : new Date(input.scheduledFor),
    };
    const [existing] = await tx.select().from(coreOrders).where(and(eq(coreOrders.organizationId, organizationId), eq(coreOrders.source, input.source), eq(coreOrders.externalRef, values.externalRef)));
    const orderId = existing?.id ?? newId("order");
    if (existing) {
      await tx.update(coreOrders).set({ ...values, updatedAt: new Date() }).where(eq(coreOrders.id, orderId));
      await tx.delete(coreOrderItems).where(eq(coreOrderItems.orderId, orderId));
    } else {
      await tx.insert(coreOrders).values({ id: orderId, ...values });
    }
    if (lines.length) await tx.insert(coreOrderItems).values(lines.map((l) => ({ id: newId("orderItem"), orderId, ...l })));

    const summary = (o: { commercialState: string; total: number; channel: string; scheduledFor: Date | null }) => ({ state: o.commercialState, total: o.total, channel: o.channel, ...(o.scheduledFor ? { scheduledFor: o.scheduledFor.toISOString() } : {}) });
    const type = !existing ? "ORDER_CREATED" : input.state === "cancelled" && existing.commercialState !== "cancelled" ? "ORDER_CANCELLED" : "ORDER_UPDATED";
    const changed = !existing || JSON.stringify(summary(existing)) !== JSON.stringify(summary(values));
    const events: CrumbEvent[] = changed
      ? [makeEvent({ type, organizationId, brandId: branch.brandId, branchId: branch.id, entityId: orderId, source: "core", actor, before: existing ? summary(existing) : null, after: summary(values), metadata: { source: input.source, externalRef: values.externalRef, items: lines.length, unmatched: unmatched.length } })]
      : [];
    await recordEvents(tx as unknown as Db, events);
    if ((await activeModules(tx as unknown as Db, organizationId)).includes("dispatch")) await syncDeliveryTask(tx as unknown as Db, { id: orderId, ...values });
    return { orderId, created: !existing, unmatched };
  });
}

/**
 * An order source connection. Each POS gets one adapter that turns its orders into OrderInput;
 * everything after that (customers, item matching, events) is shared. Foodics and Deyafa API
 * access is being arranged, so their adapters are slots until credentials and API docs arrive.
 */
export interface OrderSourceAdapter {
  source: OrderSource;
  /** Maps one order as the source's API returns it. branchFor resolves the source's branch id to a Crumb branch. */
  mapOrder(raw: unknown, branchFor: (sourceBranchId: string) => string | null): OrderInput | null;
}

export const ORDER_SOURCES: Record<"foodics" | "deyafa", OrderSourceAdapter | null> = {
  foodics: null,
  deyafa: null,
};
