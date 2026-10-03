import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, count, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import { schema } from "@menu/db";
import { isNotificationEvent, NOTIFICATION_EVENTS } from "../notify";
import type { ApiDeps, AppEnv, Ctx } from "../env";

const { notifications, notificationPreferences } = schema;

/** Anyone signed in has an inbox: restaurant people and platform admins alike. */
const signedIn = (c: Ctx) => {
  const p = c.get("principal");
  if (!p) throw new HTTPException(401, { message: "Sign in first" });
  return p;
};

/**
 * Your own notifications inbox and email preferences (permissions plan, section 8; PRD 11 and 18).
 * The inbox always gets everything; email is per person and per event, on unless switched off.
 */
export function registerNotificationRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  /** Newest first, 50 at a time: ?before=<ISO time> for older ones, ?unread=1 for unread only. */
  app.get("/notifications", async (c) => {
    const p = signedIn(c);
    const before = c.req.query("before");
    const beforeDate = before ? new Date(before) : null;
    if (beforeDate && Number.isNaN(beforeDate.getTime())) throw new HTTPException(400, { message: "before must be a date and time" });
    const items = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, p.user.id), ...(c.req.query("unread") ? [isNull(notifications.readAt)] : []), ...(beforeDate ? [lt(notifications.createdAt, beforeDate)] : [])))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(50);
    const [unread] = await db.select({ n: count() }).from(notifications).where(and(eq(notifications.userId, p.user.id), isNull(notifications.readAt)));
    return c.json({ items, unread: unread?.n ?? 0 });
  });

  /** Mark some ({ ids }) or all ({ all: true }) of your notifications read; { unread: true } marks them unread again. */
  app.post("/notifications/read", async (c) => {
    const p = signedIn(c);
    const b = await c.req.json<{ ids?: string[]; all?: boolean; unread?: boolean }>().catch(() => ({}) as { ids?: string[]; all?: boolean; unread?: boolean });
    if (!b.all && (!Array.isArray(b.ids) || !b.ids.length || b.ids.some((x) => typeof x !== "string"))) throw new HTTPException(400, { message: "Send ids (a list) or all: true" });
    const mine = eq(notifications.userId, p.user.id);
    const which = b.all ? mine : and(mine, inArray(notifications.id, b.ids!));
    const changed = await db
      .update(notifications)
      .set({ readAt: b.unread ? null : new Date() })
      .where(b.unread ? which : and(which, isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    const [unread] = await db.select({ n: count() }).from(notifications).where(and(mine, isNull(notifications.readAt)));
    return c.json({ updated: changed.length, unread: unread?.n ?? 0 });
  });

  /** Every event with its label and whether this person gets it by email. */
  const preferencesOf = async (userId: string) => {
    const rows = await db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId));
    const chosen = new Map(rows.map((r) => [r.event, r.email]));
    return Object.entries(NOTIFICATION_EVENTS).map(([event, info]) => ({ event, ...info, inApp: true, email: chosen.get(event) ?? true }));
  };

  app.get("/notifications/preferences", async (c) => c.json(await preferencesOf(signedIn(c).user.id)));

  /** Switch email on or off per event: { email: { "approval.requested": false, ... } }. The inbox can't be switched off. */
  app.put("/notifications/preferences", async (c) => {
    const p = signedIn(c);
    const b = await c.req.json<{ email?: Record<string, unknown> }>().catch(() => ({}) as { email?: Record<string, unknown> });
    if (!b.email || typeof b.email !== "object" || Array.isArray(b.email)) throw new HTTPException(400, { message: "Send email: { event: true or false }" });
    const entries = Object.entries(b.email);
    const unknown = entries.filter(([k]) => !isNotificationEvent(k)).map(([k]) => k);
    if (unknown.length) throw new HTTPException(400, { message: `Unknown events: ${unknown.join(", ")}` });
    if (entries.some(([, v]) => typeof v !== "boolean")) throw new HTTPException(400, { message: "Each event must be true or false" });
    for (const [event, email] of entries) {
      await db
        .insert(notificationPreferences)
        .values({ userId: p.user.id, event, email: email as boolean })
        .onConflictDoUpdate({ target: [notificationPreferences.userId, notificationPreferences.event], set: { email: email as boolean, updatedAt: new Date() } });
    }
    return c.json(await preferencesOf(p.user.id));
  });
}
