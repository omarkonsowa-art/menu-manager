import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { and, eq, ne } from "drizzle-orm";
import { SHIFT, type ShiftAction } from "@crumb/dispatch";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { branchTarget, demand } from "../auth/access";
import { getDriver, shiftAction, startShift } from "../dispatch";
import { DRIVER_COOKIE, driverHome, driverSignIn, endDriverSession, issueDriverPin, resolveDriverSession, revokeDriverSessions, type DriverRow } from "../dispatch-driver";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";

const { dispatchShifts } = schema;

/**
 * The driver app's API (Driver App PRD), under /driver/*, and the manager side of driver sign-in
 * under /dispatch/drivers/:driverId/*. Drivers are identified by their own session cookie, never by
 * a dashboard session, and only ever act on themselves.
 */
export function registerDriverRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  /** Service errors carry an HTTP status; anything else is a bug and stays a 500. */
  const service = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 400 || status === 404 || status === 409 || status === 429) throw new HTTPException(status, { message: (err as Error).message });
      throw err;
    }
  };

  const body = async <T>(c: Ctx): Promise<Partial<T>> => {
    const b = await c.req.json<Partial<T>>().catch(() => null);
    if (!b || typeof b !== "object") throw new HTTPException(400, { message: "Send a JSON body" });
    return b;
  };

  /* ----- manager side: issuing PINs and signing drivers out ----- */

  /** Issuing a PIN is driver set-up, like creating the driver: dispatch.drivers.manage on their home branch. */
  const managerOf = async (c: Ctx) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    const driver = await service(() => getDriver(db, orgId, c.req.param("driverId")!));
    demand(p, "dispatch.drivers.manage", await branchTarget(db, p, driver.homeBranchId));
    return { p, orgId, driver };
  };

  /** Answers the new PIN once. Only that it changed is audited, never the PIN. */
  app.post("/dispatch/drivers/:driverId/pin", async (c) => {
    const { p, orgId, driver } = await managerOf(c);
    const b = await c.req.json<{ phone?: string }>().catch(() => ({}) as { phone?: string });
    const { pin, phone } = await service(() => issueDriverPin(db, orgId, driver.id, b.phone, p.user.id));
    await audit(db, { ...actorOf(p), action: "dispatch.driver.pin_issued", entity: "driver", entityId: driver.id, branchId: driver.homeBranchId, after: { phone } });
    return c.json({ pin, phone });
  });

  app.post("/dispatch/drivers/:driverId/sign-out", async (c) => {
    const { p, orgId, driver } = await managerOf(c);
    const ended = await service(() => revokeDriverSessions(db, orgId, driver.id));
    await audit(db, { ...actorOf(p), action: "dispatch.driver.signed_out", entity: "driver", entityId: driver.id, branchId: driver.homeBranchId, after: { sessions: ended } });
    return c.json({ ended });
  });

  /* ----- driver side ----- */

  app.post("/driver/auth/login", async (c) => {
    const b = await body<{ phone: string; pin: string }>(c);
    const { token, expiresAt } = await service(() => driverSignIn(db, b.phone, b.pin, c.req.header("user-agent")));
    setCookie(c, DRIVER_COOKIE, token, { httpOnly: true, secure: deps.secureCookies ?? true, sameSite: "Strict", path: "/api/driver", expires: expiresAt });
    return c.json({ ok: true });
  });

  app.post("/driver/auth/logout", async (c) => {
    const token = getCookie(c, DRIVER_COOKIE);
    if (token) await endDriverSession(db, token);
    deleteCookie(c, DRIVER_COOKIE, { path: "/api/driver" });
    return c.json({ ok: true });
  });

  /** The signed-in driver, or 401 so the app shows the sign-in screen. */
  const driverOf = async (c: Ctx): Promise<DriverRow> => {
    const token = getCookie(c, DRIVER_COOKIE);
    const driver = token ? await resolveDriverSession(db, token) : null;
    if (!driver) throw new HTTPException(401, { message: "Sign in first" });
    return driver;
  };

  app.get("/driver/me", async (c) => c.json(await driverHome(db, await driverOf(c))));

  /** Clocks in at the home branch, or another branch the driver is approved for (PRD section 9). */
  app.post("/driver/shift", async (c) => {
    const driver = await driverOf(c);
    const b = await c.req.json<{ branchId?: unknown }>().catch(() => ({}) as { branchId?: unknown });
    if (b.branchId !== undefined && typeof b.branchId !== "string") throw new HTTPException(400, { message: "branchId must be a branch id" });
    await service(() => startShift(db, driver.organizationId, driver.id, (b.branchId as string | undefined) ?? driver.homeBranchId));
    return c.json(await driverHome(db, driver), 201);
  });

  /** Break and clock-out on the driver's own open shift. Clocking out waits until committed runs are done. */
  app.post("/driver/shift/actions", async (c) => {
    const driver = await driverOf(c);
    const b = await body<{ action: ShiftAction }>(c);
    const actions = Object.keys(SHIFT.actions) as ShiftAction[];
    if (typeof b.action !== "string" || !actions.includes(b.action)) throw new HTTPException(400, { message: `action must be one of ${actions.join(", ")}` });
    const [open] = await db.select({ id: dispatchShifts.id }).from(dispatchShifts).where(and(eq(dispatchShifts.driverId, driver.id), ne(dispatchShifts.state, "ended")));
    if (!open) throw new HTTPException(409, { message: "You're not on shift" });
    await service(() => shiftAction(db, driver.organizationId, open.id, b.action!));
    return c.json(await driverHome(db, driver));
  });
}
