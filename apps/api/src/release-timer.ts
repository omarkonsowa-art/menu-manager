import { inArray, isNotNull, min } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import type { KvLike } from "./store";

const { scheduledReleases, branchProducts } = schema;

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
 * that come back on their own. Writes only on change (KV writes are metered).
 */
export async function rememberNextRelease(db: Db, kv: KvLike): Promise<void> {
  const [row] = await db
    .select({ next: min(scheduledReleases.scheduledAt) })
    .from(scheduledReleases)
    .where(inArray(scheduledReleases.status, ["scheduled", "running"]));
  const [restock] = await db.select({ next: min(branchProducts.soldOutUntil) }).from(branchProducts).where(isNotNull(branchProducts.soldOutUntil));
  const times = [row?.next, restock?.next].filter((t): t is Date => !!t).map((t) => new Date(t).getTime());
  const value = times.length ? new Date(Math.min(...times)).toISOString() : "none";
  if ((await kv.get(NEXT_RELEASE_KEY)) !== value) await kv.put(NEXT_RELEASE_KEY, value);
}

export const forgetNextRelease = (kv: KvLike) => kv.delete(NEXT_RELEASE_KEY);
