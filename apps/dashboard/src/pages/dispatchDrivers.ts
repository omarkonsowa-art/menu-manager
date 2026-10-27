/*
 * The console's Drivers page (vault: specs/Crumb Dispatch console layout, section 13): one row per
 * driver who can work the branch, with what they're doing now (GET /dispatch/branches/:id/drivers),
 * their day so far (GET /dispatch/branches/:id/driver-stats) and the cash they carry
 * (GET /dispatch/branches/:id/cod). Plain code so tests can check it.
 */
import type { DispatchDriver, DriverStatus } from "./dispatchModel";

export interface DriverDay {
  driverId: string;
  delivered: number;
  avgMinutes: number | null;
  onTimePct: number | null;
}

/** What a driver on an open shift carries (apps/api/src/dispatch-cod.ts codExposure). */
export interface CodExposure {
  driverId: string;
  shiftId: string | null;
  limit: number | null;
  held: number;
  pending: number;
  exposure: number;
  headroom: number | null;
}

export interface DriverRow {
  live: DispatchDriver;
  day: DriverDay | null;
  cod: CodExposure | null;
}

/** On the road first, then waiting, then on break, then off shift; by name within each. */
const RANK: Record<DriverStatus, number> = { on_run: 0, at_pickup: 0, reserved: 1, available: 2, gps_stale: 2, on_break: 3, unavailable: 4 };

export function driverRows(drivers: DispatchDriver[], days: DriverDay[], cod: CodExposure[]): DriverRow[] {
  return drivers
    .map((live) => ({ live, day: days.find((d) => d.driverId === live.driver.id) ?? null, cod: cod.find((c) => c.driverId === live.driver.id) ?? null }))
    .sort((a, b) => RANK[a.live.status] - RANK[b.live.status] || a.live.name.localeCompare(b.live.name));
}

/** Whether the driver's cash is near (80%) or over their limit. */
export function cashTone(c: CodExposure | null): "danger" | "warn" | null {
  if (!c || c.limit == null) return null;
  if (c.exposure > c.limit) return "danger";
  return c.exposure >= c.limit * 0.8 ? "warn" : null;
}

/** The start of the dispatcher's day, for "today". */
export const localMidnight = (now = new Date()) => new Date(now.getFullYear(), now.getMonth(), now.getDate());
