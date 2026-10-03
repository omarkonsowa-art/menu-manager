import { createFirstSuperAdmin } from "../apps/api/src/accounts";
import { inviteEmail } from "../apps/api/src/email/templates";
import { INVITE_DAYS } from "../apps/api/src/auth/sessions";
import { mailerFromEnv } from "../apps/api/src/email/mailer";
import { connectPostgres } from "@menu/db/postgres";

async function openRemote(url: string) {
  const { db, close } = await connectPostgres(url);
  return { db, mailer: mailerFromEnv(process.env), close };
}

/**
 * One-time setup: creates the first super admin and sends (or prints) the link to set a password.
 *   npm run admin:create -- you@example.com "Your Name"
 * Runs against the local database, or against the one in DATABASE_URL (Neon's direct URL) when set.
 * Against a real database set APP_BASE_URL to the dashboard's address; the link is printed, and it is
 * emailed only when RESEND_API_KEY and EMAIL_FROM are set too.
 */
const [email, name = ""] = process.argv.slice(2);
if (!email) {
  console.error('Usage: npm run admin:create -- <email> "<name>"');
  process.exit(1);
}
const { openLocal, APP_BASE_URL } = await import("./dev");
const env = process.env.DATABASE_URL ? await openRemote(process.env.DATABASE_URL) : await openLocal();
try {
  const { user, inviteToken } = await createFirstSuperAdmin(env.db, email, name);
  const link = `${APP_BASE_URL}/accept-invite?token=${inviteToken}`;
  await env.mailer.send(inviteEmail({ to: user.email, inviterName: "Setup", organizationName: "the platform console", roleNames: ["Super admin"], link, expiresInDays: INVITE_DAYS }));
  console.log(`Super admin ${user.email} created. Set the password with this link (valid ${INVITE_DAYS} days, once):\n${link}`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await env.close();
}
