import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { newId } from "./ids";
import type { CardSaved } from "./payments";

const { coreSavedCards, corePayments } = schema;

/**
 * A signed-in guest's saved cards (core.saved_cards). The provider keeps the card; we keep its token
 * on the guest's account, found through the checkout it was saved in (the payment's draft names the
 * guest). A guest who wasn't signed in has no account to keep it on, so the token is dropped.
 */

/** What the guest app shows for a card. Never the token. */
export interface GuestCard {
  id: string;
  brand: string | null;
  last4: string;
  expMonth: number | null;
  expYear: number | null;
  lastUsedAt: string | null;
}

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/** Keeps a card from the provider's callback. Saving the same card again brings it back if it was removed. */
export async function saveCard(db: Db, provider: string, card: CardSaved, now = new Date()): Promise<string | null> {
  const [pay] = await db
    .select({ organizationId: corePayments.organizationId, draft: corePayments.draft })
    .from(corePayments)
    .where(and(eq(corePayments.provider, provider), eq(corePayments.providerRef, card.providerRef)));
  const customerId = (pay?.draft as { customerId?: string | null } | undefined)?.customerId ?? null;
  if (!pay || !customerId) return null;
  const [row] = await db
    .insert(coreSavedCards)
    .values({ id: newId("card"), organizationId: pay.organizationId, customerId, provider, token: card.token, brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear, createdAt: now })
    .onConflictDoUpdate({
      target: [coreSavedCards.provider, coreSavedCards.customerId, coreSavedCards.token],
      set: { removedAt: null, brand: card.brand, last4: card.last4, expMonth: card.expMonth, expYear: card.expYear },
    })
    .returning({ id: coreSavedCards.id });
  return row?.id ?? null;
}

/** The guest's cards for this provider, the one used last first (then the newest). Expired cards are left out. */
export async function guestCards(db: Db, customerId: string, provider: string, now = new Date()): Promise<GuestCard[]> {
  const rows = await db
    .select()
    .from(coreSavedCards)
    .where(and(eq(coreSavedCards.customerId, customerId), eq(coreSavedCards.provider, provider), isNull(coreSavedCards.removedAt)))
    .orderBy(sql`${coreSavedCards.lastUsedAt} desc nulls last`, desc(coreSavedCards.createdAt));
  const month = now.getUTCFullYear() * 12 + now.getUTCMonth() + 1;
  return rows
    .filter((r) => r.expYear == null || r.expMonth == null || r.expYear * 12 + r.expMonth >= month)
    .map((r) => ({ id: r.id, brand: r.brand, last4: r.last4, expMonth: r.expMonth, expYear: r.expYear, lastUsedAt: r.lastUsedAt?.toISOString() ?? null }));
}

/** Takes a card off the guest's account. */
export async function removeCard(db: Db, customerId: string, cardId: string, now = new Date()): Promise<void> {
  const [row] = await db
    .update(coreSavedCards)
    .set({ removedAt: now })
    .where(and(eq(coreSavedCards.id, cardId), eq(coreSavedCards.customerId, customerId), isNull(coreSavedCards.removedAt)))
    .returning({ id: coreSavedCards.id });
  if (!row) throw fail(404, "Card not found");
}

/** The token of the guest's own card, to pay with it. */
export async function cardToken(db: Db, customerId: string, provider: string, cardId: string): Promise<string> {
  const [row] = await db
    .select({ token: coreSavedCards.token })
    .from(coreSavedCards)
    .where(and(eq(coreSavedCards.id, cardId), eq(coreSavedCards.customerId, customerId), eq(coreSavedCards.provider, provider), isNull(coreSavedCards.removedAt)));
  if (!row) throw fail(404, "Card not found");
  return row.token;
}

/** Marks the card as the one the guest paid with last. */
export async function cardUsed(db: Db, cardId: string, at: Date): Promise<void> {
  await db.update(coreSavedCards).set({ lastUsedAt: at }).where(eq(coreSavedCards.id, cardId));
}
