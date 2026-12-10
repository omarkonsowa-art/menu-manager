/**
 * The Crumb event envelope (vault: platform/Event layer). Every meaningful operational change is
 * recorded once, immutably, with who did it, where it came from and the state before and after.
 */
import { kindOf, newId } from "./ids";

export const EVENT_TYPES = [
  // Crumb Menu
  "ITEM_CREATED",
  "ITEM_UPDATED",
  "PRICE_CHANGED",
  "AVAILABILITY_CHANGED",
  "MENU_PUBLISHED",
  // Orders and payments (POS, integrations)
  "ORDER_CREATED",
  "ORDER_UPDATED",
  "ORDER_CANCELLED",
  "PAYMENT_CAPTURED",
  // Kitchen
  "PREPARATION_STARTED",
  "ITEM_COMPLETED",
  "ORDER_READY",
  // Pack
  "PACKAGING_PREPARED",
  // Dispatch
  "DRIVER_ASSIGNED",
  "ORDER_PICKED_UP",
  "DELIVERY_COMPLETED",
  // The customer's answer to "How was your order?" on the tracking page, with the delivery's context.
  // Crumb Care consumes it: it opens a case (COMPLAINT_RECEIVED) from the negative ones.
  "FEEDBACK_SUBMITTED",
  // Care, Stock, Service, Reputation
  "COMPLAINT_RECEIVED",
  "INVENTORY_ADJUSTED",
  "TABLE_CALL_CREATED",
  "TABLE_CALL_COMPLETED",
  "REVIEW_RECEIVED",
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

export const MODULES = ["core", "menu", "dispatch", "pack", "pos", "stock", "kitchen", "care", "service", "reputation", "control", "intelligence", "loyalty"] as const;
export type CrumbModule = (typeof MODULES)[number];

export interface Actor {
  kind: "user" | "staff" | "system" | "integration";
  /** User or staff id, the integration's name (e.g. "foodics"), or the system job's name. */
  id: string;
}

export interface CrumbEvent<T = Record<string, unknown>> {
  id: string;
  type: EventType;
  organizationId: string;
  brandId: string | null;
  branchId: string | null;
  /** The entity the event is about. */
  entityId: string;
  /** The module that recorded it. */
  source: CrumbModule;
  actor: Actor;
  before: T | null;
  after: T | null;
  metadata: Record<string, unknown>;
  /** Why, where an action requires one (e.g. overriding a warning). */
  reason: string | null;
  occurredAt: string;
}

export type NewEvent<T = Record<string, unknown>> = Omit<CrumbEvent<T>, "id" | "occurredAt" | "brandId" | "branchId" | "before" | "after" | "metadata" | "reason"> &
  Partial<Pick<CrumbEvent<T>, "brandId" | "branchId" | "before" | "after" | "metadata" | "reason" | "occurredAt">>;

/** Builds a complete event, refusing ones that couldn't be traced later. */
export function makeEvent<T>(e: NewEvent<T>, now = new Date()): CrumbEvent<T> {
  if (!(EVENT_TYPES as readonly string[]).includes(e.type)) throw new Error(`Unknown event type ${e.type}`);
  if (kindOf(e.organizationId) !== "organization") throw new Error("organizationId must be an organization id");
  if (!kindOf(e.entityId)) throw new Error(`entityId ${e.entityId} has no known prefix`);
  if (!e.actor.id) throw new Error("Every event needs an actor");
  return {
    id: newId("event"),
    brandId: null,
    branchId: null,
    before: null,
    after: null,
    metadata: {},
    reason: null,
    occurredAt: now.toISOString(),
    ...e,
  };
}
