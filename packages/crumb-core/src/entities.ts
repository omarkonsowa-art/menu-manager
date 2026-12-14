/**
 * Canonical Crumb Core entities (vault: platform/Shared data model). Modules reference these by id
 * and never keep their own copy. Only the fields every module needs live here; a module attaches
 * its own data in its own tables, keyed by the same id.
 */
export interface Bilingual {
  en: string;
  ar: string;
}

export interface Organization {
  id: string;
  name: string;
  status: "active" | "suspended" | "deleted";
}

/** Optional operating group inside an organization. Holds shared resources (fleet, warehouse, central kitchen). */
export interface Group {
  id: string;
  organizationId: string;
  name: Bilingual;
}

export interface Brand {
  id: string;
  organizationId: string;
  groupId: string | null;
  name: Bilingual;
  currency: string;
}

/** A physical site. Several brands' branches can share one (multi-brand and cloud kitchens). */
export interface Location {
  id: string;
  organizationId: string;
  name: Bilingual;
  address: string | null;
  lat: number | null;
  lng: number | null;
  timezone: string;
}

/** A brand operating at a location, physical or virtual. */
export interface Branch {
  id: string;
  brandId: string;
  locationId: string | null;
  name: Bilingual;
  timezone: string;
}

/** Anyone who works for the organization. A dashboard account (user) is optional: drivers and cooks may only use devices. */
export interface StaffMember {
  id: string;
  organizationId: string;
  userId: string | null;
  name: string;
  phone: string | null;
  branchIds: string[];
  status: "active" | "inactive";
}

/** A sellable item. Crumb Menu holds its menu content; Kitchen, Stock, Pack and Care attach to the same id. */
export interface ItemRef {
  id: string;
  brandId: string;
  name: Bilingual;
  sku: string | null;
}

export interface Customer {
  id: string;
  organizationId: string;
  name: string | null;
  phone: string | null;
}

export interface Address {
  id: string;
  customerId: string;
  text: string;
  lat: number | null;
  lng: number | null;
}

/** Where an order came from. Foodics and other POS are sources; Crumb keeps its own order. */
export type OrderSource = "foodics" | "deyafa" | "crumb_pos" | "crumb_online" | "phone" | "whatsapp" | "manual" | "aggregator";
export type OrderChannel = "delivery" | "pickup" | "dine_in";

/**
 * A Crumb order. Commercial state only: kitchen, delivery, assignment and run states belong to
 * their own modules and are never folded into one status (Dispatch PRD section 74).
 */
export interface Order {
  id: string;
  organizationId: string;
  branchId: string;
  source: OrderSource;
  /** The order's id in the source system, so re-imports update rather than duplicate. */
  externalRef: string | null;
  channel: OrderChannel;
  /** pending: waiting for the branch to accept it (branches that accept online orders by hand). */
  commercialState: "pending" | "accepted" | "cancelled" | "completed";
  customerId: string | null;
  addressId: string | null;
  /** Minor units (piastres for EGP), like every price in Crumb. */
  total: number;
  paymentType: "cash" | "card" | "online" | "other" | null;
  createdAt: string;
}

export interface OrderItem {
  id: string;
  orderId: string;
  itemId: string | null;
  name: string;
  quantity: number;
  unitPrice: number;
  optionIds: string[];
}
