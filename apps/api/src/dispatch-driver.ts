import { and, eq, gt, inArray, isNull, ne } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { activeModules } from "./accounts";
import { hashPassword, verifyPassword } from "./auth/password";
import { newSecret } from "./auth/sessions";
import { sha256 } from "./ids";

const { branches, coreStaff, dispatchDrivers, dispatchDriverBranches, dispatchDriverLogins, dispatchDriverSessions, dispatchShifts } = schema;

/*
 * Driver app sign-in (Driver App PRD sections 6 to 9). Drivers have no dashboard login: a manager
 * issues a 6-digit PIN for the driver's phone number, and the driver signs in with both. The app
 * then holds a long session, like the PRD's persistent session on an approved device.
 */

export const DRIVER_COOKIE = "crumb_driver";
export const DRIVER_SESSION_DAYS = 30;
export const PIN_LENGTH = 6;
/** Wrong PINs allowed before sign-in pauses for that phone number for LOCK_MINUTES. */
export const MAX_FAILED_PINS = 5;
export const LOCK_MINUTES = 15;

const fail = (status: 400 | 404 | 409 | 429, message: string) => Object.assign(new Error(message), { status });

/**
 * Digits only, with Egypt's +20 country code folded into the local 0 form, so "0100 123 4567",
 * "+20 100 123 4567" and "00201001234567" are the same phone.
 */
export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let d = raw.replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("20") && d.length === 12) d = `0${d.slice(2)}`;
  return d.length >= 8 && d.length <= 15 ? d : null;
}

/** A random PIN with every digit equally likely. */
export function newPin(): string {
  const out: number[] = [];
  while (out.length < PIN_LENGTH) {
    const [b] = crypto.getRandomValues(new Uint8Array(1));
    if (b! < 250) out.push(b! % 10);
  }
  return out.join("");
}

/**
 * A PIN a manager chose for the driver: exactly PIN_LENGTH digits, and not one anyone would guess
 * first: a straight run like 123456 or 987654, only one or two different digits (111111, 121212),
 * or one half repeated (123123). Throws 400 otherwise.
 */
export function chosenPin(raw: unknown): string {
  const pin = typeof raw === "string" ? raw.trim() : "";
  if (!new RegExp(`^\\d{${PIN_LENGTH}}$`).test(pin)) throw fail(400, `The PIN must be ${PIN_LENGTH} digits`);
  const d = [...pin].map(Number);
  const steps = new Set(d.slice(1).map((x, i) => (x - d[i]! + 10) % 10));
  const run = steps.size === 1 && (steps.has(1) || steps.has(9));
  // Two digits only (111111, 121212, 112211) or one half repeated (123123).
  const patterned = new Set(d).size <= 2 || pin.slice(0, PIN_LENGTH / 2) === pin.slice(PIN_LENGTH / 2);
  if (run || patterned) throw fail(400, "That PIN is too easy to guess. Pick another.");
  return pin;
}

/** One driver per phone number across Crumb, so sign-in needs no organization code. */
export async function assertPhoneFree(db: Db, phone: string, driverId?: string) {
  const [taken] = await db
    .select({ driverId: dispatchDriverLogins.driverId })
    .from(dispatchDriverLogins)
    .where(and(eq(dispatchDriverLogins.phone, phone), ...(driverId ? [ne(dispatchDriverLogins.driverId, driverId)] : [])));
  if (taken) throw fail(409, "Another driver already signs in with this phone number");
}

/**
 * Issues a new PIN for the driver and returns it, the only time it is readable. The manager may
 * choose it (pinInput, checked by chosenPin); otherwise Crumb makes one. The phone defaults to the
 * staff record's. Every signed-in driver app of theirs is signed out.
 */
export async function issueDriverPin(db: Db, organizationId: string, driverId: string, phoneInput: unknown, setBy: string, pinInput?: unknown): Promise<{ pin: string; phone: string }> {
  const chosen = pinInput == null || pinInput === "" ? null : chosenPin(pinInput);
  const [row] = await db
    .select({ driver: dispatchDrivers, staffPhone: coreStaff.phone })
    .from(dispatchDrivers)
    .innerJoin(coreStaff, eq(coreStaff.id, dispatchDrivers.staffId))
    .where(and(eq(dispatchDrivers.id, driverId), eq(dispatchDrivers.organizationId, organizationId)));
  if (!row) throw fail(404, "Driver not found in this organization");
  const phone = normalizePhone(phoneInput ?? row.staffPhone);
  if (!phone) throw fail(400, phoneInput == null ? "This driver has no phone number on file. Send one." : "That doesn't look like a phone number");
  await assertPhoneFree(db, phone, driverId);
  const pin = chosen ?? newPin();
  const values = { phone, pinHash: await hashPassword(pin), failedAttempts: 0, lockedUntil: null, pinSetAt: new Date(), pinSetBy: setBy };
  await db.transaction(async (tx) => {
    await tx.insert(dispatchDriverLogins).values({ driverId, organizationId, ...values }).onConflictDoUpdate({ target: dispatchDriverLogins.driverId, set: values });
    await tx.update(dispatchDriverSessions).set({ revokedAt: new Date() }).where(and(eq(dispatchDriverSessions.driverId, driverId), isNull(dispatchDriverSessions.revokedAt)));
  });
  return { pin, phone };
}

/** Signs the driver out of every phone (a lost device, or they stopped driving). */
export async function revokeDriverSessions(db: Db, organizationId: string, driverId: string): Promise<number> {
  const [d] = await db.select({ id: dispatchDrivers.id }).from(dispatchDrivers).where(and(eq(dispatchDrivers.id, driverId), eq(dispatchDrivers.organizationId, organizationId)));
  if (!d) throw fail(404, "Driver not found in this organization");
  const rows = await db.update(dispatchDriverSessions).set({ revokedAt: new Date() }).where(and(eq(dispatchDriverSessions.driverId, driverId), isNull(dispatchDriverSessions.revokedAt))).returning({ t: dispatchDriverSessions.tokenHash });
  return rows.length;
}

/** The driver may work: active driver, active staff record, and Dispatch on for their organization. */
async function mayWork(db: Db, driver: typeof dispatchDrivers.$inferSelect, staffStatus: string) {
  return driver.active && staffStatus === "active" && (await activeModules(db, driver.organizationId)).includes("dispatch");
}

export type DriverRow = typeof dispatchDrivers.$inferSelect;

/**
 * Checks a phone and PIN and opens a session. Every refusal reads the same, so it doesn't reveal
 * which phone numbers belong to drivers; only the pause after too many wrong PINs is told apart.
 */
export async function driverSignIn(db: Db, phoneInput: unknown, pin: unknown, userAgent: string | undefined): Promise<{ token: string; expiresAt: Date; driver: DriverRow }> {
  const wrong = () => fail(400, "Wrong phone number or PIN");
  const phone = normalizePhone(phoneInput);
  const [row] = phone
    ? await db
        .select({ login: dispatchDriverLogins, driver: dispatchDrivers, staffStatus: coreStaff.status })
        .from(dispatchDriverLogins)
        .innerJoin(dispatchDrivers, eq(dispatchDrivers.id, dispatchDriverLogins.driverId))
        .innerJoin(coreStaff, eq(coreStaff.id, dispatchDrivers.staffId))
        .where(eq(dispatchDriverLogins.phone, phone))
    : [];
  const now = new Date();
  if (row?.login.lockedUntil && row.login.lockedUntil > now) throw fail(429, `Too many wrong PINs. Try again in ${LOCK_MINUTES} minutes, or ask your manager for a new PIN.`);
  // Always hash once, so a phone number with no driver behind it takes as long to refuse.
  const ok = await verifyPassword(typeof pin === "string" ? pin.trim() : "", row?.login.pinHash);
  if (!row) throw wrong();
  if (!ok) {
    const failed = row.login.failedAttempts + 1;
    await db
      .update(dispatchDriverLogins)
      .set(failed >= MAX_FAILED_PINS ? { failedAttempts: 0, lockedUntil: new Date(now.getTime() + LOCK_MINUTES * 60_000) } : { failedAttempts: failed })
      .where(eq(dispatchDriverLogins.driverId, row.driver.id));
    throw wrong();
  }
  if (!(await mayWork(db, row.driver, row.staffStatus))) throw fail(409, "Your driver account isn't active. Ask your manager.");
  await db.update(dispatchDriverLogins).set({ failedAttempts: 0, lockedUntil: null }).where(eq(dispatchDriverLogins.driverId, row.driver.id));
  const token = newSecret();
  const expiresAt = new Date(now.getTime() + DRIVER_SESSION_DAYS * 86_400_000);
  await db.insert(dispatchDriverSessions).values({ tokenHash: await sha256(token), driverId: row.driver.id, expiresAt, userAgent: userAgent?.slice(0, 300) ?? null });
  return { token, expiresAt, driver: row.driver };
}

/** The driver behind a session token, or null when it is unknown, expired, revoked, or the driver may no longer work. */
export async function resolveDriverSession(db: Db, token: string): Promise<DriverRow | null> {
  const [row] = await db
    .select({ driver: dispatchDrivers, staffStatus: coreStaff.status })
    .from(dispatchDriverSessions)
    .innerJoin(dispatchDrivers, eq(dispatchDrivers.id, dispatchDriverSessions.driverId))
    .innerJoin(coreStaff, eq(coreStaff.id, dispatchDrivers.staffId))
    .where(and(eq(dispatchDriverSessions.tokenHash, await sha256(token)), isNull(dispatchDriverSessions.revokedAt), gt(dispatchDriverSessions.expiresAt, new Date())));
  return row && (await mayWork(db, row.driver, row.staffStatus)) ? row.driver : null;
}

export async function endDriverSession(db: Db, token: string) {
  await db.update(dispatchDriverSessions).set({ revokedAt: new Date() }).where(eq(dispatchDriverSessions.tokenHash, await sha256(token)));
}

/** What the driver app's home screen needs: who they are, where they may work, and their open shift. */
export async function driverHome(db: Db, driver: DriverRow) {
  const [staff] = await db.select({ name: coreStaff.name }).from(coreStaff).where(eq(coreStaff.id, driver.staffId));
  const extra = await db.select({ id: dispatchDriverBranches.branchId }).from(dispatchDriverBranches).where(eq(dispatchDriverBranches.driverId, driver.id));
  const ids = [driver.homeBranchId, ...extra.map((b) => b.id).filter((id) => id !== driver.homeBranchId)];
  const rows = await db.select({ id: branches.id, nameEn: branches.nameEn, nameAr: branches.nameAr }).from(branches).where(inArray(branches.id, ids));
  const [shift] = await db
    .select({ id: dispatchShifts.id, state: dispatchShifts.state, branchId: dispatchShifts.branchId, startedAt: dispatchShifts.startedAt })
    .from(dispatchShifts)
    .where(and(eq(dispatchShifts.driverId, driver.id), ne(dispatchShifts.state, "ended")));
  return {
    driver: { id: driver.id, name: staff?.name ?? "", vehicle: driver.vehicle, homeBranchId: driver.homeBranchId },
    // Home branch first.
    branches: ids.map((id) => rows.find((b) => b.id === id)).filter((b) => !!b),
    shift: shift ?? null,
  };
}
