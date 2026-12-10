import { eq } from "drizzle-orm";
import { makeEvent, type Actor, type CrumbEvent } from "@crumb/core";
import type { MenuSnapshot } from "@menu/core";
import { schema, type Db } from "@menu/db";
import type { AuditActor } from "./audit";
import { noteEvents } from "./live";
import { onLoyaltyEvents } from "./loyalty";

/**
 * Writes Crumb events to the shared event log (core.events), where other Crumb modules pick them up.
 * Loyalty reacts here, in the caller's transaction, so points land with the delivery that earned them.
 */
export async function recordEvents(db: Db, events: CrumbEvent[]): Promise<void> {
  if (!events.length) return;
  noteEvents(events);
  await db.insert(schema.coreEvents).values(
    events.map((e) => ({
      id: e.id,
      organizationId: e.organizationId,
      brandId: e.brandId,
      branchId: e.branchId,
      type: e.type,
      entityId: e.entityId,
      source: e.source,
      actorKind: e.actor.kind,
      actorId: e.actor.id,
      before: e.before,
      after: e.after,
      metadata: e.metadata,
      reason: e.reason,
      occurredAt: new Date(e.occurredAt),
    })),
  );
  await onLoyaltyEvents(db, events);
}

export const eventActor = (by: AuditActor): Actor => ({ kind: by.actorKind === "system" ? "system" : "user", id: by.actor });

type Shown = { price: number | null; availability: string };

/** What guests could see of each dish: its price and availability, "hidden" when it's offered but not shown. */
function shown(snapshot: MenuSnapshot): Map<string, Shown> {
  const out = new Map<string, Shown>();
  for (const p of Object.values(snapshot.products)) out.set(p.id, { price: p.displayPrice, availability: p.availability });
  for (const u of snapshot.unavailable) if (!out.has(u.id)) out.set(u.id, { price: null, availability: "hidden" });
  return out;
}

/**
 * The events one branch publication makes: MENU_PUBLISHED, plus PRICE_CHANGED and
 * AVAILABILITY_CHANGED for each dish whose live price or availability it changed. Dishes that
 * join or leave the menu count as an availability change (from or to "off").
 */
export function publishEvents(
  ctx: { organizationId: string; brandId: string; branchId: string; actor: Actor; kind: string },
  previous: MenuSnapshot | null,
  next: MenuSnapshot,
  now = new Date(),
): CrumbEvent[] {
  const base = { organizationId: ctx.organizationId, brandId: ctx.brandId, branchId: ctx.branchId, source: "menu" as const, actor: ctx.actor };
  const events: CrumbEvent[] = [
    makeEvent({ ...base, type: "MENU_PUBLISHED", entityId: ctx.branchId, after: { publicationId: next.publicationId }, before: previous ? { publicationId: previous.publicationId } : null, metadata: { kind: ctx.kind } }, now),
  ];
  const before = previous ? shown(previous) : new Map<string, Shown>();
  const after = shown(next);
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const b = before.get(id);
    const a = after.get(id);
    if (a && b && a.price !== b.price && a.price !== null && b.price !== null) {
      events.push(makeEvent({ ...base, type: "PRICE_CHANGED", entityId: id, before: { price: b.price }, after: { price: a.price } }, now));
    }
    const was = b?.availability ?? "off";
    const is = a?.availability ?? "off";
    if (was !== is && previous) events.push(makeEvent({ ...base, type: "AVAILABILITY_CHANGED", entityId: id, before: { availability: was }, after: { availability: is } }, now));
  }
  return events;
}

/** Records a publication's events. Never fails the publish: guests already see the new menu by now. */
export async function recordPublishEvents(db: Db, args: { brandId: string; branchId: string; by: AuditActor; kind: string; previous: MenuSnapshot | null; next: MenuSnapshot }): Promise<void> {
  try {
    const [brand] = await db.select({ organizationId: schema.brands.organizationId }).from(schema.brands).where(eq(schema.brands.id, args.brandId));
    if (!brand) return;
    await recordEvents(db, publishEvents({ organizationId: brand.organizationId, brandId: args.brandId, branchId: args.branchId, actor: eventActor(args.by), kind: args.kind }, args.previous, args.next));
  } catch (err) {
    console.error("[events] could not record publish events", err);
  }
}
