import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { deleteCookie, setCookie } from "hono/cookie";
import { and, count, desc, eq, gt, inArray } from "drizzle-orm";
import { schema } from "@menu/db";
import { canAnywhere } from "../auth/access";
import { CAPABILITIES, type Capability } from "../auth/capabilities";
import { hashPassword, passwordProblem, verifyPassword } from "../auth/password";
import { consumeEmailToken, createSession, issueEmailToken, RESET_MINUTES, revokeAllSessions, revokeSession, SESSION_COOKIE } from "../auth/sessions";
import { resetEmail } from "../email/templates";
import { normalizeEmail, publicUser, sendInvite } from "../accounts";
import { audit } from "../audit";
import type { ApiDeps, AppEnv, Ctx } from "../env";

const { auditLog, users } = schema;

/** Wrong passwords allowed per account in LOCK_MINUTES before sign-in pauses for it (PRD 16: rate limits). */
export const MAX_FAILED_LOGINS = 10;
export const LOCK_MINUTES = 15;

/** Sign-in, sign-out, invitations and password resets. Shared by restaurant people and platform admins. */
export function registerAuthRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  const startSession = async (c: Ctx, userId: string) => {
    const { token, expiresAt } = await createSession(db, userId);
    setCookie(c, SESSION_COOKIE, token, { httpOnly: true, secure: deps.secureCookies ?? true, sameSite: "Lax", path: "/", expires: expiresAt });
  };

  const body = async <T>(c: Ctx) => {
    try {
      return await c.req.json<T>();
    } catch {
      throw new HTTPException(400, { message: "Send a JSON body" });
    }
  };

  /** Wrong passwords in the last LOCK_MINUTES, counted from the audit log since the last sign-in or new password. */
  const recentFailures = async (userId: string) => {
    let since = new Date(Date.now() - LOCK_MINUTES * 60_000);
    const [fresh] = await db
      .select({ at: auditLog.createdAt })
      .from(auditLog)
      .where(and(eq(auditLog.entityId, userId), inArray(auditLog.action, ["auth.login", "auth.password_reset", "auth.password_changed", "auth.invite_accepted"]), gt(auditLog.createdAt, since)))
      .orderBy(desc(auditLog.createdAt))
      .limit(1);
    if (fresh) since = fresh.at;
    const [row] = await db.select({ n: count() }).from(auditLog).where(and(eq(auditLog.entityId, userId), eq(auditLog.action, "auth.login_failed"), gt(auditLog.createdAt, since)));
    return row?.n ?? 0;
  };

  app.post("/auth/login", async (c) => {
    const { email, password } = await body<{ email?: string; password?: string }>(c);
    const e = typeof email === "string" ? email.trim().toLowerCase() : "";
    const [user] = e ? await db.select().from(users).where(eq(users.email, e)) : [];
    if (user && (await recentFailures(user.id)) >= MAX_FAILED_LOGINS)
      throw new HTTPException(429, { message: `Too many wrong passwords for this account. Wait ${LOCK_MINUTES} minutes, or use "Forgot password" to set a new one.` });
    // Always run the hash so a missing account takes as long as a wrong password.
    const ok = await verifyPassword(String(password ?? ""), user?.passwordHash);
    if (!user || !ok || user.status !== "active") {
      // Recorded against the account when there is one, so repeated guessing shows up in the log.
      if (user) await audit(db, { actor: user.id, actorKind: user.kind, organizationId: user.organizationId, action: "auth.login_failed", entity: "user", entityId: user.id, after: { reason: !ok ? "wrong_password" : `account_${user.status}` } });
      throw new HTTPException(401, { message: "Email or password is incorrect" });
    }
    await startSession(c, user.id);
    await audit(db, { actor: user.id, actorKind: user.kind, organizationId: user.organizationId, action: "auth.login", entity: "user", entityId: user.id });
    return c.json({ user: publicUser(user) });
  });

  app.post("/auth/logout", async (c) => {
    const token = c.get("sessionToken");
    if (token) await revokeSession(db, token);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  /** Who is signed in, their grants and what they can do anywhere (the dashboard uses this to show or hide screens). */
  app.get("/auth/me", async (c) => {
    const p = c.get("principal");
    if (!p) throw new HTTPException(401, { message: "Sign in first" });
    const capabilities = p.user.kind === "merchant" || p.support ? (Object.keys(CAPABILITIES) as Capability[]).filter((cap) => canAnywhere(p, cap)) : [];
    // In support mode the dashboard shows the organization read-only, with its name in a banner.
    const [org] = p.support ? await db.select({ name: schema.organizations.name }).from(schema.organizations).where(eq(schema.organizations.id, p.support.orgId)) : [];
    return c.json({
      user: publicUser(p.user),
      grants: p.grants.map((g) => ({ id: g.id, roleId: g.roleId, roleName: g.roleName, scopeType: g.scopeType, scopeId: g.scopeId, expiresAt: g.expiresAt })),
      capabilities,
      support: p.support ? { orgId: p.support.orgId, organizationName: org?.name ?? "", expiresAt: new Date(Math.max(...p.grants.map((g) => g.expiresAt!.getTime()))) } : null,
      // Lets the dashboard explain a suspension instead of showing an empty screen. The reason stays internal.
      organizationSuspended: !!p.organizationSuspended,
    });
  });

  /** Always answers the same way, so it cannot be used to discover which emails have accounts. */
  app.post("/auth/forgot-password", async (c) => {
    const { email } = await body<{ email?: string }>(c);
    let e: string | null = null;
    try {
      e = normalizeEmail(email);
    } catch {
      return c.json({ ok: true });
    }
    const [user] = await db.select().from(users).where(eq(users.email, e));
    if (user?.status === "active") {
      const token = await issueEmailToken(db, user.id, "reset");
      await deps.mailer.send(resetEmail({ to: user.email, link: `${deps.appBaseUrl}/reset-password?token=${token}`, expiresInMinutes: RESET_MINUTES }));
    } else if (user?.status === "invited") {
      await sendInvite(db, deps, user, "The platform");
    }
    return c.json({ ok: true });
  });

  app.post("/auth/reset-password", async (c) => {
    const { token, password } = await body<{ token?: string; password?: string }>(c);
    const problem = passwordProblem(password);
    if (problem) throw new HTTPException(400, { message: problem });
    const userId = token ? await consumeEmailToken(db, token, "reset") : null;
    if (!userId) throw new HTTPException(400, { message: "This link has expired or was already used. Ask for a new one." });
    const [user] = await db.select().from(users).where(eq(users.id, userId));
    if (!user || user.status !== "active") throw new HTTPException(400, { message: "This account is not active" });
    await db.update(users).set({ passwordHash: await hashPassword(password!), updatedAt: new Date() }).where(eq(users.id, userId));
    await revokeAllSessions(db, userId);
    await audit(db, { actor: userId, actorKind: user.kind, organizationId: user.organizationId, action: "auth.password_reset", entity: "user", entityId: userId });
    await startSession(c, userId);
    return c.json({ user: publicUser(user) });
  });

  app.post("/auth/accept-invite", async (c) => {
    const { token, password, name } = await body<{ token?: string; password?: string; name?: string }>(c);
    const problem = passwordProblem(password);
    if (problem) throw new HTTPException(400, { message: problem });
    const userId = token ? await consumeEmailToken(db, token, "invite") : null;
    if (!userId) throw new HTTPException(400, { message: "This invitation has expired or was already used. Ask for a new one." });
    const [user] = await db.select().from(users).where(eq(users.id, userId));
    if (!user || user.status !== "invited") throw new HTTPException(400, { message: "This invitation is no longer valid" });
    const set = { passwordHash: await hashPassword(password!), status: "active" as const, updatedAt: new Date(), ...(typeof name === "string" && name.trim() ? { name: name.trim() } : {}) };
    await db.update(users).set(set).where(eq(users.id, userId));
    await audit(db, { actor: userId, actorKind: user.kind, organizationId: user.organizationId, action: "auth.invite_accepted", entity: "user", entityId: userId });
    await startSession(c, userId);
    return c.json({ user: publicUser({ ...user, ...set }) });
  });

  /** Change password while signed in. Signs out every other device. */
  app.post("/auth/change-password", async (c) => {
    const p = c.get("principal");
    if (!p) throw new HTTPException(401, { message: "Sign in first" });
    const { currentPassword, newPassword } = await body<{ currentPassword?: string; newPassword?: string }>(c);
    if (!(await verifyPassword(String(currentPassword ?? ""), p.user.passwordHash))) throw new HTTPException(400, { message: "Current password is incorrect" });
    const problem = passwordProblem(newPassword);
    if (problem) throw new HTTPException(400, { message: problem });
    await db.update(users).set({ passwordHash: await hashPassword(newPassword!), updatedAt: new Date() }).where(eq(users.id, p.user.id));
    await revokeAllSessions(db, p.user.id);
    await startSession(c, p.user.id);
    await audit(db, { actor: p.user.id, actorKind: p.user.kind, organizationId: p.user.organizationId, action: "auth.password_changed", entity: "user", entityId: p.user.id });
    return c.json({ ok: true });
  });
}
