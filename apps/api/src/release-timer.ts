import { and, eq, inArray, isNotNull, min } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import type { KvLike } from "./store";

const { scheduledReleases, branchProducts, designSchedules } = schema;

/**
 * Lets the every-minute timer skip the database while nothing is due, so Neon can scale to zero
 * between releases instead of being woken 1,440 times a day. KV holds the next due time, or
 * "none"; scheduling a release forgets it, and a missing value always means "check the database".
 */
export const NEXT_RELEASE_KEY = "scheduled-releases:next";

export async function releasesMayBeDue(kv: KvLike, now: Date): Promise<boolean> {
  const next = await kv.get(NEXT_RELEASE_KEY);
  if (next === null) return true;
  if (next === "none") return false;
  return !(Date.parse(next) > now.getTime());
}

/**
 * After a run: remember when the next release is due, counting dishes sold out "for today only"
 * that come back on their own and scheduled designs starting or ending. Writes only on change (KV writes are metered).
 */
export async function rememberNextRelease(db: Db, kv: KvLike): Promise<void> {
  const [row] = await db
    .select({ next: min(scheduledReleases.scheduledAt) })
    .from(scheduledReleases)
    .where(inArray(scheduledReleases.status, ["scheduled", "running"]));
  const [restock] = await db.select({ next: min(branchProducts.soldOutUntil) }).from(branchProducts).where(isNotNull(branchProducts.soldOutUntil));
  // Scheduled designs: the next to start, and the next live one to end.
  const [starts] = await db.select({ next: min(designSchedules.startAt) }).from(designSchedules).where(inArray(designSchedules.status, ["scheduled", "starting"]));
  const [ends] = await db.select({ next: min(designSchedules.endAt) }).from(designSchedules).where(and(eq(designSchedules.status, "live"), isNotNull(designSchedules.endAt)));
  const times = [row?.next, restock?.next, starts?.next, ends?.next].filter((t): t is Date => !!t).map((t) => new Date(t).getTime());
  const value = times.length ? new Date(Math.min(...times)).toISOString() : "none";
  if ((await kv.get(NEXT_RELEASE_KEY)) !== value) await kv.put(NEXT_RELEASE_KEY, value);
}

export const forgetNextRelease = (kv: KvLike) => kv.delete(NEXT_RELEASE_KEY);
