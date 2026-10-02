import { and, eq, gt, isNull } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { sha256 } from "../ids";

const { sessions, emailTokens, users } = schema;

export const SESSION_COOKIE = "menu_session";
export const SESSION_DAYS = 14;
export const INVITE_DAYS = 7;
export const RESET_MINUTES = 60;

/** 32 random bytes, URL-safe. Only its SHA-256 is stored, so a database leak does not expose live tokens. */
export function newSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export type UserRow = typeof users.$inferSelect;

export async function createSession(db: Db, userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = newSecret();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  await db.insert(sessions).values({ tokenHash: await sha256(token), userId, expiresAt });
  return { token, expiresAt };
}

/** The active user behind a session token, or null when the token is unknown, expired, revoked or the account is not active. */
export async function resolveSession(db: Db, token: string): Promise<UserRow | null> {
  const [row] = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, await sha256(token)), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date())));
  return row && row.user.status === "active" ? row.user : null;
}

export async function revokeSession(db: Db, token: string) {
  await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.tokenHash, await sha256(token)));
}

/** Signs a person out everywhere: after a password change, a reset or disabling the account. */
export async function revokeAllSessions(db: Db, userId: string) {
  await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}

/** Issues a one-time email link token. Earlier unused tokens of the same purpose stop working. */
export async function issueEmailToken(db: Db, userId: string, purpose: "invite" | "reset"): Promise<string> {
  const now = new Date();
  await db.update(emailTokens).set({ usedAt: now }).where(and(eq(emailTokens.userId, userId), eq(emailTokens.purpose, purpose), isNull(emailTokens.usedAt)));
  const token = newSecret();
  const ttl = purpose === "invite" ? INVITE_DAYS * 86_400_000 : RESET_MINUTES * 60_000;
  await db.insert(emailTokens).values({ tokenHash: await sha256(token), userId, purpose, expiresAt: new Date(now.getTime() + ttl) });
  return token;
}

/** Marks the token used and returns its user id, or null if it is unknown, expired or already used. */
export async function consumeEmailToken(db: Db, token: string, purpose: "invite" | "reset"): Promise<string | null> {
  const [row] = await db
    .update(emailTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(emailTokens.tokenHash, await sha256(token)), eq(emailTokens.purpose, purpose), isNull(emailTokens.usedAt), gt(emailTokens.expiresAt, new Date())))
    .returning({ userId: emailTokens.userId });
  return row?.userId ?? null;
}
