import { and, eq, inArray } from "drizzle-orm";
import { schema, type Db } from "@menu/db";

const { coreSettings } = schema;

const fail = (status: 400 | 409, message: string) => Object.assign(new Error(message), { status });

/**
 * Busy mode for a branch (Mabroom delivery M2): when the kitchen is swamped it can pause online
 * orders for a while, and add minutes to the preparation time of new orders, so drivers come later
 * and guests' tracking shows a later time. Both are Core branch settings with an end time (`until`),
 * so they stop by themselves and nobody has to remember to switch them back.
 */
export const PAUSE_SETTING = "orders.paused";
export const EXTRA_PREP_SETTING = "orders.extra_prep_minutes";

/** Pauses staff may pick, in minutes. */
export const PAUSE_CHOICES = [15, 30, 60] as const;
/** Most extra minutes, and the longest they can stay on. */
const MAX_EXTRA = 90;
const MAX_EXTRA_FOR = 240;
/** How long extra minutes stay on when staff don't say. */
const DEFAULT_EXTRA_FOR = 60;

export interface BranchBusy {
  /** Online orders are paused until then; null when taking orders. */
  pausedUntil: string | null;
  /** Minutes added to new orders' preparation time, until extraUntil; 0 when off. */
  extraMinutes: number;
  extraUntil: string | null;
}

/** The branch's busy mode right now. Settings past their end time count as off. */
export async function branchBusy(db: Db, organizationId: string, branchId: string, now = new Date()): Promise<BranchBusy> {
  const rows = await db
    .select()
    .from(coreSettings)
    .where(and(eq(coreSettings.organizationId, organizationId), eq(coreSettings.level, "branch"), eq(coreSettings.scopeId, branchId), inArray(coreSettings.key, [PAUSE_SETTING, EXTRA_PREP_SETTING])));
  const live = (key: string) => rows.find((r) => r.key === key && r.until && r.until > now);
  const pause = live(PAUSE_SETTING);
  const extra = live(EXTRA_PREP_SETTING);
  const minutes = typeof extra?.value === "number" && extra.value > 0 ? extra.value : 0;
  return { pausedUntil: pause?.value === true ? pause.until!.toISOString() : null, extraMinutes: minutes, extraUntil: minutes ? extra!.until!.toISOString() : null };
}

/** Minutes to add to a new order's preparation time at this branch now (0 when busy mode is off). */
export async function extraPrepMinutes(db: Db, organizationId: string, branchId: string, now = new Date()): Promise<number> {
  return (await branchBusy(db, organizationId, branchId, now)).extraMinutes;
}

export interface BusyChange {
  /** Minutes to pause online orders for (15, 30 or 60), or 0 to take orders again. */
  pauseMinutes?: unknown;
  /** Minutes to add to preparation (1 to 90), or 0 to stop adding. */
  extraMinutes?: unknown;
  /** How long the extra minutes stay on (default an hour, at most four). */
  extraForMinutes?: unknown;
}

/** Changes busy mode; a field left out keeps what's on. Returns the branch's busy mode after the change. */
export async function setBranchBusy(db: Db, organizationId: string, branchId: string, change: BusyChange, actorId: string, now = new Date()): Promise<BranchBusy> {
  const save = async (key: string, value: unknown, until: Date) => {
    await db
      .insert(coreSettings)
      .values({ organizationId, key, level: "branch", scopeId: branchId, value, until, updatedBy: actorId })
      .onConflictDoUpdate({ target: [coreSettings.key, coreSettings.level, coreSettings.scopeId], set: { value, until, updatedBy: actorId, updatedAt: now } });
  };
  const whole = (v: unknown) => typeof v === "number" && Number.isInteger(v);
  if (change.pauseMinutes !== undefined) {
    const m = change.pauseMinutes;
    if (!whole(m) || (m !== 0 && !(PAUSE_CHOICES as readonly number[]).includes(m as number))) throw fail(400, `Pause for ${PAUSE_CHOICES.join(", ")} minutes, or 0 to take orders again`);
    await save(PAUSE_SETTING, m !== 0, new Date(now.getTime() + (m as number) * 60_000));
  }
  if (change.extraMinutes !== undefined) {
    const m = change.extraMinutes;
    if (!whole(m) || (m as number) < 0 || (m as number) > MAX_EXTRA) throw fail(400, `Add between 1 and ${MAX_EXTRA} minutes, or 0 to stop`);
    const forMinutes = change.extraForMinutes === undefined ? DEFAULT_EXTRA_FOR : change.extraForMinutes;
    if (!whole(forMinutes) || (forMinutes as number) < 1 || (forMinutes as number) > MAX_EXTRA_FOR) throw fail(400, `Keep extra minutes on for 1 to ${MAX_EXTRA_FOR} minutes`);
    await save(EXTRA_PREP_SETTING, m, new Date(now.getTime() + (m === 0 ? 0 : (forMinutes as number)) * 60_000));
  }
  return branchBusy(db, organizationId, branchId, now);
}

/** Refuses a guest order while the branch has paused online orders, saying when to try again. */
export async function assertTakingOrders(db: Db, organizationId: string, branchId: string, now = new Date()): Promise<void> {
  const { pausedUntil } = await branchBusy(db, organizationId, branchId, now);
  if (!pausedUntil) return;
  const minutes = Math.max(1, Math.ceil((new Date(pausedUntil).getTime() - now.getTime()) / 60_000));
  throw fail(409, `The kitchen is busy right now. Try again in ${minutes} min`);
}
