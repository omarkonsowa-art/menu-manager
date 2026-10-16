import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, desc, eq, sql } from "drizzle-orm";
import { schema } from "@menu/db";
import { platform, type ApiDeps, type AppEnv, type Ctx } from "../env";
import { newId } from "../ids";
import { notificationEmail } from "../email/templates";

const { featureSuggestions, users, organizations } = schema;

export const IMPORTANCE = ["low", "medium", "high", "urgent"] as const;
type Importance = (typeof IMPORTANCE)[number];
const TITLE_MAX = 120;
const DETAILS_MAX = 4000;

/** Most important first: urgent, high, medium, low. */
const LABEL: Record<Importance, string> = { low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };

const rank = sql`case ${featureSuggestions.importance} when 'urgent' then 0 when 'high' then 1 when 'medium' then 2 else 3 end`;

/**
 * Feature suggestions: anyone signed in sends one from Your account with how important it is to them,
 * and sees what they sent. Super admins get an email for each one and read all of them in the platform console.
 */
export function registerSuggestionRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  /** The person sending, as themselves. A support session is someone else's organization, read-only. */
  const sender = (c: Ctx) => {
    const p = c.get("principal");
    if (!p) throw new HTTPException(401, { message: "Sign in first" });
    if (p.support) throw new HTTPException(403, { message: "Support access is read-only" });
    if (p.organizationSuspended) throw new HTTPException(403, { message: "Your organization's access has been suspended by the platform. Contact support to restore it." });
    return p;
  };

  /** Each active super admin gets an email per new suggestion. A failed send never fails the suggestion. */
  const emailSuperAdmins = async (s: typeof featureSuggestions.$inferSelect, name: string, email: string, orgId: string | null) => {
    const admins = await db.select({ email: users.email }).from(users).where(and(eq(users.platformRole, "super_admin"), eq(users.status, "active")));
    if (!admins.length) return;
    const [org] = orgId ? await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId)) : [];
    const title = `Feature suggestion (${LABEL[s.importance]}): ${s.title}`;
    const body = [`From ${name} (${email}), ${org?.name ?? "platform"}.`, ...(s.details ? [s.details] : [])].join("\n\n");
    for (const a of admins) {
      try {
        await deps.mailer.send(notificationEmail({ to: a.email, tag: "feature-suggestion", title, body, link: `${deps.appBaseUrl}/console/suggestions` }));
      } catch (e) {
        console.error("feature suggestion email not sent", e instanceof Error ? e.message : e);
      }
    }
  };

  app.get("/suggestions/mine", async (c) => {
    const p = sender(c);
    const rows = await db
      .select({ id: featureSuggestions.id, title: featureSuggestions.title, importance: featureSuggestions.importance, createdAt: featureSuggestions.createdAt })
      .from(featureSuggestions)
      .where(eq(featureSuggestions.userId, p.user.id))
      .orderBy(desc(featureSuggestions.createdAt))
      .limit(20);
    return c.json(rows);
  });

  app.post("/suggestions", async (c) => {
    const p = sender(c);
    const body = await c.req.json<{ title?: unknown; details?: unknown; importance?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    // One line: it becomes the subject of the super admins' email.
    const title = typeof body.title === "string" ? body.title.replace(/\s+/g, " ").trim() : "";
    const details = typeof body.details === "string" ? body.details.trim() : "";
    if (!title) throw new HTTPException(400, { message: "Give your suggestion a short title" });
    if (title.length > TITLE_MAX) throw new HTTPException(400, { message: "Keep the title under 120 characters" });
    if (details.length > DETAILS_MAX) throw new HTTPException(400, { message: "Keep the details under 4,000 characters" });
    if (!IMPORTANCE.includes(body.importance as Importance)) throw new HTTPException(400, { message: "Choose how important it is" });
    const [row] = await db
      .insert(featureSuggestions)
      .values({ id: newId("sug"), userId: p.user.id, organizationId: p.user.organizationId, title, details, importance: body.importance as Importance })
      .returning();
    await emailSuperAdmins(row!, p.user.name || p.user.email, p.user.email, p.user.organizationId);
    return c.json(row, 201);
  });

  /** Super admin: every suggestion, most important first, then newest. */
  app.get("/platform/suggestions", async (c) => {
    platform(c, true);
    const rows = await db
      .select({
        id: featureSuggestions.id,
        title: featureSuggestions.title,
        details: featureSuggestions.details,
        importance: featureSuggestions.importance,
        createdAt: featureSuggestions.createdAt,
        senderName: users.name,
        senderEmail: users.email,
        organizationName: organizations.name,
      })
      .from(featureSuggestions)
      .innerJoin(users, eq(users.id, featureSuggestions.userId))
      .leftJoin(organizations, eq(organizations.id, featureSuggestions.organizationId))
      .orderBy(rank, desc(featureSuggestions.createdAt))
      .limit(500);
    return c.json(rows);
  });
}
