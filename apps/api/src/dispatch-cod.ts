import { and, asc, eq, gte, inArray, ne, notInArray, or } from "drizzle-orm";
import type { Actor } from "@crumb/core";
import { cashHeld, codHeadroom, codLimitWarning, codTotals, reconcile, type CodTotals } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";

const { coreStaff, dispatchDrivers, dispatchShifts, dispatchDeliveryTasks, dispatchAssignments, dispatchCodEntries, dispatchCodReconciliations } = schema;

/*
 * Crumb Dispatch cash on delivery (PRD sections 52 and 53): the cash ledger per shift, each driver's
 * exposure against their limit, and the count at shift close. Amounts are minor units.
 */

const fail = (status: 400 | 404 | 409, message: string) => Object.assign(new Error(message), { status });
type Tx = Db;

/** Delivery states where the cash is still to collect. */
const NOT_COLLECTED = ["delivered", "failed", "cancelled"] as const;

async function driverOf(tx: Tx, organizationId: string, driverId: string) {
  const [d] = await tx.select().from(dispatchDrivers).where(and(eq(dispatchDrivers.id, driverId), eq(dispatchDrivers.organizationId, organizationId)));
  if (!d) throw fail(404, "Driver not found in this organization");
  return d;
}

async function shiftOf(tx: Tx, organizationId: string, shiftId: string) {
  const [s] = await tx.select().from(dispatchShifts).where(and(eq(dispatchShifts.id, shiftId), eq(dispatchShifts.organizationId, organizationId)));
  if (!s) throw fail(404, "Shift not found");
  return s;
}

const openShift = async (tx: Tx, driverId: string) => (await tx.select().from(dispatchShifts).where(and(eq(dispatchShifts.driverId, driverId), ne(dispatchShifts.state, "ended"))))[0] ?? null;

const shiftTotals = async (tx: Tx, shiftId: string): Promise<CodTotals> => codTotals(await tx.select({ kind: dispatchCodEntries.kind, amount: dispatchCodEntries.amount }).from(dispatchCodEntries).where(eq(dispatchCodEntries.shiftId, shiftId)));

/** COD on the driver's committed (locked or active) orders that hasn't been collected yet. */
async function committedCash(tx: Tx, driverId: string) {
  const rows = await tx
    .select({ id: dispatchDeliveryTasks.id, codAmount: dispatchDeliveryTasks.codAmount })
    .from(dispatchAssignments)
    .innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchAssignments.deliveryTaskId))
    .where(and(eq(dispatchAssignments.driverId, driverId), inArray(dispatchAssignments.state, ["locked", "active"]), notInArray(dispatchDeliveryTasks.deliveryState, [...NOT_COLLECTED])));
  return { taskIds: new Set(rows.map((r) => r.id)), amount: rows.reduce((n, r) => n + r.codAmount, 0) };
}

/** What the dispatcher sees per driver: cash held, cash still to collect, the limit and what's left under it. */
export async function codExposure(db: Db, organizationId: string, driverId: string) {
  const driver = await driverOf(db, organizationId, driverId);
  const shift = await openShift(db, driverId);
  const held = shift ? cashHeld(await shiftTotals(db, shift.id)) : 0;
  const pending = (await committedCash(db, driverId)).amount;
  const exposure = held + pending;
  return { driverId, shiftId: shift?.id ?? null, limit: driver.codLimit, held, pending, exposure, headroom: codHeadroom(driver.codLimit, exposure) };
}

/** Exposure for every driver on an open shift at the branch. */
export async function branchCod(db: Db, organizationId: string, branchId: string) {
  const shifts = await db.select({ driverId: dispatchShifts.driverId }).from(dispatchShifts).where(and(eq(dispatchShifts.organizationId, organizationId), eq(dispatchShifts.branchId, branchId), ne(dispatchShifts.state, "ended")));
  return Promise.all(shifts.map((s) => codExposure(db, organizationId, s.driverId)));
}

/**
 * The warning when committing these orders to the driver would take their cash over the hard
 * limit (PRD section 52), or null. Orders already committed to them aren't counted twice.
 */
export async function codWarning(db: Db, organizationId: string, driverId: string, taskIds: string[]): Promise<string | null> {
  const { limit, exposure } = await codExposure(db, organizationId, driverId);
  if (limit == null || !taskIds.length) return null;
  const { taskIds: counted } = await committedCash(db, driverId);
  const fresh = taskIds.filter((t) => !counted.has(t));
  if (!fresh.length) return null;
  const tasks = await db.select({ codAmount: dispatchDeliveryTasks.codAmount }).from(dispatchDeliveryTasks).where(and(inArray(dispatchDeliveryTasks.id, fresh), eq(dispatchDeliveryTasks.organizationId, organizationId)));
  return codLimitWarning(limit, exposure, tasks.reduce((n, t) => n + t.codAmount, 0));
}

/** Writes the cash a driver collected at the door. Called inside the delivery's transaction. */
export async function recordCollection(tx: Tx, task: { id: string; organizationId: string; codAmount: number }, driverId: string, actor: Actor) {
  if (task.codAmount <= 0) return;
  const shift = await openShift(tx, driverId);
  if (!shift) throw fail(409, "The driver has no open shift to carry this order's cash");
  await tx.insert(dispatchCodEntries).values({ organizationId: task.organizationId, driverId, shiftId: shift.id, deliveryTaskId: task.id, kind: "collected", amount: task.codAmount, createdBy: actor.id });
}

export interface CashMovement {
  kind: "returned" | "deposited";
  amount: number;
  deliveryTaskId?: string;
  reason?: string;
}

/** Cash handed back to a customer, or dropped at a branch mid-shift. Can't take more than the driver holds. */
export async function recordCashMovement(db: Db, organizationId: string, driverId: string, m: CashMovement, actor: Actor) {
  if (!Number.isInteger(m.amount) || m.amount <= 0) throw fail(400, "amount must be a positive whole number of minor units");
  if (m.kind === "returned" && !m.reason) throw fail(400, "Say why the cash went back to the customer");
  return db.transaction(async (tx) => {
    await driverOf(tx as Tx, organizationId, driverId);
    const shift = await openShift(tx as Tx, driverId);
    if (!shift) throw fail(409, "The driver has no open shift");
    if (m.deliveryTaskId) {
      const [t] = await tx.select({ id: dispatchDeliveryTasks.id }).from(dispatchDeliveryTasks).where(and(eq(dispatchDeliveryTasks.id, m.deliveryTaskId), eq(dispatchDeliveryTasks.organizationId, organizationId)));
      if (!t) throw fail(404, "Delivery task not found");
    }
    const held = cashHeld(await shiftTotals(tx as Tx, shift.id));
    if (m.amount > held) throw fail(409, `The driver only holds ${held}`);
    await tx.insert(dispatchCodEntries).values({ organizationId, driverId, shiftId: shift.id, deliveryTaskId: m.deliveryTaskId ?? null, kind: m.kind, amount: m.amount, reason: m.reason ?? null, createdBy: actor.id });
    return { shiftId: shift.id, held: held - m.amount };
  });
}

/** A shift's cash: the ledger, its totals and the close-out count, if recorded. */
export async function shiftCod(db: Db, organizationId: string, shiftId: string) {
  const shift = await shiftOf(db, organizationId, shiftId);
  const entries = await db.select().from(dispatchCodEntries).where(eq(dispatchCodEntries.shiftId, shiftId)).orderBy(dispatchCodEntries.id);
  const totals = codTotals(entries);
  const [reconciliation] = await db.select().from(dispatchCodReconciliations).where(eq(dispatchCodReconciliations.shiftId, shiftId));
  return { shift, entries, totals, expected: cashHeld(totals), reconciliation: reconciliation ?? null };
}

/**
 * Records the cash the driver handed in at shift close (PRD section 53). A difference needs notes
 * and stays a discrepancy until approved. It can be counted again until then.
 */
export async function recordReconciliation(db: Db, organizationId: string, shiftId: string, input: { submitted: number; notes?: string }, actor: Actor) {
  if (!Number.isInteger(input.submitted) || input.submitted < 0) throw fail(400, "submitted must be a whole, non-negative number of minor units");
  return db.transaction(async (tx) => {
    const shift = await shiftOf(tx as Tx, organizationId, shiftId);
    if (shift.state === "ended") throw fail(409, "This shift has already ended");
    const [before] = await tx.select().from(dispatchCodReconciliations).where(eq(dispatchCodReconciliations.shiftId, shiftId));
    if (before?.state === "approved") throw fail(409, "This shift's cash is already approved");
    const r = reconcile(await shiftTotals(tx as Tx, shiftId), input.submitted);
    if (!r.balanced && !input.notes) throw fail(400, "Add notes explaining the difference");
    const row = { collected: r.collected, returned: r.returned, deposited: r.deposited, expected: r.expected, submitted: r.submitted, difference: r.difference, state: r.balanced ? ("balanced" as const) : ("discrepancy" as const), notes: input.notes ?? null, recordedBy: actor.id };
    const [saved] = before
      ? await tx.update(dispatchCodReconciliations).set({ ...row, version: before.version + 1, updatedAt: new Date() }).where(eq(dispatchCodReconciliations.shiftId, shiftId)).returning()
      : await tx.insert(dispatchCodReconciliations).values({ shiftId, organizationId, driverId: shift.driverId, ...row }).returning();
    return { before: before ?? null, after: saved! };
  });
}

/** Approves a counted difference (dispatch.cod.close), so the shift can end. */
export async function approveDiscrepancy(db: Db, organizationId: string, shiftId: string, expectedVersion: number, notes: string, actor: Actor) {
  return db.transaction(async (tx) => {
    await shiftOf(tx as Tx, organizationId, shiftId);
    const [r] = await tx.select().from(dispatchCodReconciliations).where(eq(dispatchCodReconciliations.shiftId, shiftId));
    if (!r) throw fail(404, "This shift's cash hasn't been counted yet");
    if (r.state !== "discrepancy") throw fail(409, `There's no discrepancy to approve (${r.state})`);
    if (r.version !== expectedVersion) throw fail(409, "Someone else changed this count first. Refresh and try again.");
    if (cashHeld(await shiftTotals(tx as Tx, shiftId)) !== r.expected) throw fail(409, "Cash moved since the count. Count it again.");
    const [saved] = await tx
      .update(dispatchCodReconciliations)
      .set({ state: "approved", approvedBy: actor.id, approvedAt: new Date(), notes: [r.notes, notes].filter(Boolean).join("\n"), version: r.version + 1, updatedAt: new Date() })
      .where(eq(dispatchCodReconciliations.shiftId, shiftId))
      .returning();
    return saved!;
  });
}

/** A shift that handled cash ends only once its count is balanced or approved, and nothing moved since. */
export async function assertCashSettled(tx: Tx, shiftId: string) {
  const totals = await shiftTotals(tx, shiftId);
  const [r] = await tx.select().from(dispatchCodReconciliations).where(eq(dispatchCodReconciliations.shiftId, shiftId));
  if (!r && totals.collected === 0 && totals.returned === 0 && totals.deposited === 0) return;
  if (!r) throw fail(409, "Count the driver's cash before ending the shift");
  if (r.state === "discrepancy") throw fail(409, "The cash count has a difference that needs approving (dispatch.cod.close)");
  if (r.expected !== cashHeld(totals)) throw fail(409, "Cash moved since the count. Count it again.");
}

/** Changes a driver's hard COD limit (null removes it). Returns the limit before. */
export async function setCodLimit(db: Db, organizationId: string, driverId: string, limit: number | null): Promise<number | null> {
  if (limit !== null && (!Number.isInteger(limit) || limit < 0)) throw fail(400, "Cash limit must be whole, non-negative minor units, or null for none");
  const driver = await driverOf(db, organizationId, driverId);
  await db.update(dispatchDrivers).set({ codLimit: limit, updatedAt: new Date() }).where(eq(dispatchDrivers.id, driverId));
  return driver.codLimit;
}

/** The longest look back for "today": a day and a half covers any time zone's midnight. */
const MAX_WINDOW_MS = 36 * 3600_000;

/** One shift on the COD page: whose it is, where it stands, what the driver should hand in and the count, if any. */
export interface ShiftCash {
  shiftId: string;
  driverId: string;
  name: string;
  state: "on_shift" | "on_break" | "ended";
  startedAt: Date;
  endedAt: Date | null;
  totals: CodTotals;
  expected: number;
  reconciliation: { submitted: number; difference: number; state: "balanced" | "discrepancy" | "approved"; notes: string | null; version: number } | null;
}

/**
 * The branch's cash for the COD page (vault: specs/Crumb Dispatch console layout, section 13): every
 * shift still open there, and those that ended since `since` (the dispatcher's local midnight), with
 * what each driver should hand in and how the count went. Oldest first, the order drivers come back in.
 */
export async function branchShiftCash(db: Db, organizationId: string, branchId: string, since: Date, now = new Date()): Promise<ShiftCash[]> {
  const from = new Date(Math.max(since.getTime(), now.getTime() - MAX_WINDOW_MS));
  const shifts = await db
    .select({ shift: dispatchShifts, name: coreStaff.name })
    .from(dispatchShifts)
    .innerJoin(dispatchDrivers, eq(dispatchDrivers.id, dispatchShifts.driverId))
    .innerJoin(coreStaff, eq(coreStaff.id, dispatchDrivers.staffId))
    .where(and(eq(dispatchShifts.organizationId, organizationId), eq(dispatchShifts.branchId, branchId), or(ne(dispatchShifts.state, "ended"), gte(dispatchShifts.endedAt, from))))
    .orderBy(asc(dispatchShifts.startedAt));
  if (!shifts.length) return [];
  const ids = shifts.map((s) => s.shift.id);
  const entries = await db.select({ shiftId: dispatchCodEntries.shiftId, kind: dispatchCodEntries.kind, amount: dispatchCodEntries.amount }).from(dispatchCodEntries).where(inArray(dispatchCodEntries.shiftId, ids));
  const counts = await db.select().from(dispatchCodReconciliations).where(inArray(dispatchCodReconciliations.shiftId, ids));
  return shifts.map(({ shift, name }) => {
    const totals = codTotals(entries.filter((e) => e.shiftId === shift.id));
    const r = counts.find((c) => c.shiftId === shift.id);
    return {
      shiftId: shift.id,
      driverId: shift.driverId,
      name,
      state: shift.state,
      startedAt: shift.startedAt,
      endedAt: shift.endedAt,
      totals,
      expected: cashHeld(totals),
      reconciliation: r ? { submitted: r.submitted, difference: r.difference, state: r.state, notes: r.notes, version: r.version } : null,
    };
  });
}
