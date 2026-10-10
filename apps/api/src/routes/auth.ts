import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { deleteCookie, setCookie } from "hono/cookie";
import { and, count, desc, eq, gt, inArray } from "drizzle-orm";
import { schema } from "@menu/db";
import { canAnywhere } from "../auth/access";
import { CAPABILITIES, type Capability } from "../auth/capabilities";
import { hashPassword, passwordProblem, verifyPassword } from "../auth/password";
import { matchTotp, newRecoveryCodes, newTotpSecret, normalizeRecoveryCode, otpauthUrl } from "../auth/totp";
import { qrSvg } from "../qr";
import { sha256 } from "../ids";
import { consumeEmailToken, createSession, issueEmailToken, RESET_MINUTES, revokeAllSessions, revokeSession, SESSION_COOKIE } from "../auth/sessions";
import { resetEmail } from "../email/templates";
import { normalizeEmail, publicUser, sendInvite, turnOffTwoStep } from "../accounts";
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

  /**
   * A code from the authenticator app, or one of the recovery codes. Codes are used once: an app
   * code moves the last accepted step on, and a recovery code is struck off.
   */
  const checkSecondStep = async (user: typeof users.$inferSelect, code: string): Promise<"app" | "recovery" | null> => {
    if (!user.totpSecret) return null;
    const step = await matchTotp(user.totpSecret, code, new Date(), user.totpLastStep);
    if (step !== null) {
      await db.update(users).set({ totpLastStep: step }).where(eq(users.id, user.id));
      return "app";
    }
    const hash = await sha256(normalizeRecoveryCode(code));
    const left = user.recoveryCodes ?? [];
    if (normalizeRecoveryCode(code).length >= 8 && left.includes(hash)) {
      await db.update(users).set({ recoveryCodes: left.filter((h) => h !== hash) }).where(eq(users.id, user.id));
      return "recovery";
    }
    return null;
  };

  app.post("/auth/login", async (c) => {
    const { email, password, code } = await body<{ email?: string; password?: string; code?: string }>(c);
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
    // Two-step sign-in: the password was right, now the code. A wrong code counts as a failed sign-in.
    let via: "app" | "recovery" | null = null;
    if (user.totpEnabledAt) {
      if (typeof code !== "string" || !code.trim()) return c.json({ error: "Enter the 6-digit code from your authenticator app", twoStep: true }, 401);
      via = await checkSecondStep(user, code);
      if (!via) {
        await audit(db, { actor: user.id, actorKind: user.kind, organizationId: user.organizationId, action: "auth.login_failed", entity: "user", entityId: user.id, after: { reason: "wrong_code" } });
        return c.json({ error: "That code isn't right. Check the time on your phone, or use a recovery code.", twoStep: true }, 401);
      }
    }
    await startSession(c, user.id);
    await audit(db, { actor: user.id, actorKind: user.kind, organizationId: user.organizationId, action: "auth.login", entity: "user", entityId: user.id, ...(via ? { after: { twoStep: via } } : {}) });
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
      // Menu previews load dish photos and logos from the guest site, as guests do.
      guestBaseUrl: deps.guestBaseUrl,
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
    // An emailed link alone must not get past two-step sign-in: sign in again with the new password and a code.
    if (user.totpEnabledAt) return c.json({ user: publicUser(user), twoStep: true });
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

  /* ----- two-step sign-in ----- */

  const signedIn = (c: Ctx) => {
    const p = c.get("principal");
    if (!p || p.support) throw new HTTPException(401, { message: "Sign in first" });
    return p;
  };
  const freshUser = async (id: string) => (await db.select().from(users).where(eq(users.id, id)))[0]!;
  const issueRecoveryCodes = async (userId: string) => {
    const codes = newRecoveryCodes();
    await db.update(users).set({ recoveryCodes: await Promise.all(codes.map((x) => sha256(normalizeRecoveryCode(x)))), updatedAt: new Date() }).where(eq(users.id, userId));
    return codes;
  };

  /** Whether two-step sign-in is on, and how many recovery codes are left. */
  app.get("/auth/two-step", async (c) => {
    const u = await freshUser(signedIn(c).user.id);
    return c.json({ enabled: !!u.totpEnabledAt, enabledAt: u.totpEnabledAt, recoveryCodesLeft: u.totpEnabledAt ? (u.recoveryCodes ?? []).length : 0 });
  });

  /** Start setting it up: { password }. Answers the secret and a QR code for the authenticator app. */
  app.post("/auth/two-step/start", async (c) => {
    const p = signedIn(c);
    const { password } = await body<{ password?: string }>(c);
    if (!(await verifyPassword(String(password ?? ""), p.user.passwordHash))) throw new HTTPException(400, { message: "Password is incorrect" });
    const u = await freshUser(p.user.id);
    if (u.totpEnabledAt) throw new HTTPException(409, { message: "Two-step sign-in is already on" });
    const secret = newTotpSecret();
    await db.update(users).set({ totpSecret: secret, totpLastStep: null, updatedAt: new Date() }).where(eq(users.id, u.id));
    const url = otpauthUrl(secret, u.email);
    return c.json({ secret, otpauthUrl: url, qrSvg: qrSvg(url) });
  });

  /** Finish setting it up with a code from the app: { code }. Answers ten recovery codes, shown once. */
  app.post("/auth/two-step/enable", async (c) => {
    const p = signedIn(c);
    const { code } = await body<{ code?: string }>(c);
    const u = await freshUser(p.user.id);
    if (u.totpEnabledAt) throw new HTTPException(409, { message: "Two-step sign-in is already on" });
    if (!u.totpSecret) throw new HTTPException(400, { message: "Start the setup first" });
    const step = await matchTotp(u.totpSecret, String(code ?? ""), new Date());
    if (step === null) throw new HTTPException(400, { message: "That code isn't right. Check the time on your phone and try the newest code." });
    await db.update(users).set({ totpEnabledAt: new Date(), totpLastStep: step }).where(eq(users.id, u.id));
    const recoveryCodes = await issueRecoveryCodes(u.id);
    await audit(db, { actor: u.id, actorKind: u.kind, organizationId: u.organizationId, action: "auth.two_step_enabled", entity: "user", entityId: u.id });
    return c.json({ enabled: true, recoveryCodes });
  });

  /** New recovery codes (the old ones stop working): { code }. */
  app.post("/auth/two-step/recovery-codes", async (c) => {
    const p = signedIn(c);
    const { code } = await body<{ code?: string }>(c);
    const u = await freshUser(p.user.id);
    if (!u.totpEnabledAt) throw new HTTPException(400, { message: "Two-step sign-in is off" });
    if (!(await checkSecondStep(u, String(code ?? "")))) throw new HTTPException(400, { message: "That code isn't right" });
    const recoveryCodes = await issueRecoveryCodes(u.id);
    await audit(db, { actor: u.id, actorKind: u.kind, organizationId: u.organizationId, action: "auth.recovery_codes_renewed", entity: "user", entityId: u.id });
    return c.json({ recoveryCodes });
  });

  /** Turn it off: { password, code }. */
  app.post("/auth/two-step/disable", async (c) => {
    const p = signedIn(c);
    const { password, code } = await body<{ password?: string; code?: string }>(c);
    const u = await freshUser(p.user.id);
    if (!u.totpEnabledAt) return c.json({ enabled: false });
    if (!(await verifyPassword(String(password ?? ""), u.passwordHash))) throw new HTTPException(400, { message: "Password is incorrect" });
    if (!(await checkSecondStep(u, String(code ?? "")))) throw new HTTPException(400, { message: "That code isn't right" });
    await turnOffTwoStep(db, u.id);
    await audit(db, { actor: u.id, actorKind: u.kind, organizationId: u.organizationId, action: "auth.two_step_disabled", entity: "user", entityId: u.id });
    return c.json({ enabled: false });
  });
}
