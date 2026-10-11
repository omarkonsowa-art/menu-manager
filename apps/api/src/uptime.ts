import { and, eq, sql } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { checkMenus } from "@menu/ops";
import { ensureOpsTables, storeUptimeResults, uptimeTargets } from "./routes/ops";
import { notificationEmail } from "./email/templates";
import type { Mailer } from "./email/mailer";

const { branches, brands, users } = schema;

/**
 * How often the API Worker's every-minute timer runs the check. Each run reads and writes the
 * database, and Neon's free plan only lets the database sleep after 5 idle minutes: checking every
 * 5 minutes kept it awake around the clock and used up the month's free compute hours in 10 days.
 */
export const UPTIME_EVERY_MINUTES = 30;
/** A menu counts as down for the alert after this many failed checks in a row (an hour). */
const FAILS_FOR_ALERT = 2;

const rows = <T>(r: unknown) => (Array.isArray(r) ? r : (r as { rows: T[] }).rows) as T[];

/**
 * The synthetic uptime check, run from the API Worker's timer: load every live branch's menu through
 * its QR link like a guest's phone, store the results for the Running costs and reliability page,
 * and email the super admins when a menu goes down (two failed checks in a row) and when it is back.
 * It runs on Cloudflare, so it catches a broken menu, not an outage of Cloudflare itself; a free
 * outside monitor on one menu link covers that (docs/deploy/go-live.md).
 */
export async function runUptimeCheck(
  db: Db,
  opts: { guestBaseUrl: string; appBaseUrl: string; mailer: Mailer; fetch?: typeof fetch },
): Promise<{ checked: number; down: string[]; alerts: number }> {
  await ensureOpsTables(db);
  const targets = await uptimeTargets(db, opts.guestBaseUrl);
  if (!targets.length) return { checked: 0, down: [], alerts: 0 };
  const results = await checkMenus(targets, { fetch: opts.fetch });
  await storeUptimeResults(db, "api-timer", results);

  let alerts = 0;
  const changed: { branchId: string; nowDown: boolean; error: string | null }[] = [];
  for (const r of results) {
    // The latest checks of this branch, newest first, from every checker.
    const recent = rows<{ ok: boolean }>(
      await db.execute(sql`SELECT ok FROM ops_uptime_check WHERE branch_id = ${r.branchId} ORDER BY checked_at DESC, id DESC LIMIT ${FAILS_FOR_ALERT + 1}`),
    ).map((x) => x.ok);
    const failedRun = recent.slice(0, FAILS_FOR_ALERT);
    // Down: exactly FAILS_FOR_ALERT failures, after an ok (or no history). Back: ok after FAILS_FOR_ALERT failures.
    if (failedRun.length === FAILS_FOR_ALERT && failedRun.every((ok) => !ok) && recent[FAILS_FOR_ALERT] !== false) changed.push({ branchId: r.branchId, nowDown: true, error: r.error });
    if (recent[0] === true && recent.length === FAILS_FOR_ALERT + 1 && recent.slice(1).every((ok) => !ok)) changed.push({ branchId: r.branchId, nowDown: false, error: null });
  }
  if (changed.length) {
    const admins = await db.select({ email: users.email }).from(users).where(and(eq(users.platformRole, "super_admin"), eq(users.status, "active")));
    const names = new Map(
      (await db.select({ id: branches.id, branch: branches.nameEn, brand: brands.nameEn }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId))).map((b) => [b.id, `${b.brand} ${b.branch}`]),
    );
    for (const c of changed) {
      const name = names.get(c.branchId) ?? c.branchId;
      const title = c.nowDown ? `Menu down: ${name}` : `Menu back up: ${name}`;
      const body = c.nowDown
        ? `The ${name} menu failed its last ${FAILS_FOR_ALERT} checks, ${UPTIME_EVERY_MINUTES} minutes apart (${c.error ?? "no answer"}). Guests scanning its QR code may not see the menu.`
        : `The ${name} menu loads again.`;
      for (const a of admins) {
        try {
          await opts.mailer.send(notificationEmail({ to: a.email, tag: c.nowDown ? "uptime-down" : "uptime-up", title, body, link: `${opts.appBaseUrl}/console/operations` }));
          alerts++;
        } catch (e) {
          console.error("uptime alert not sent", e instanceof Error ? e.message : e);
        }
      }
    }
  }
  return { checked: results.length, down: results.filter((r) => !r.ok).map((r) => r.branchId), alerts };
}
