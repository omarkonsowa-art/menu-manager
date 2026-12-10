import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { and, eq, ne } from "drizzle-orm";
import { SHIFT, type ShiftAction } from "@crumb/dispatch";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { branchTarget, demand } from "../auth/access";
import { getDriver, recordLocations, shiftAction, startShift, type LocationPoint } from "../dispatch";
import { codExposure } from "../dispatch-cod";
import { DRIVER_TASK_ACTIONS, driverRuns, driverStep, isDriverIssue, reportDriverIssue, type DriverIssue, type DriverTaskAction } from "../dispatch-driver-run";
import { driverTasksOnTheWay } from "../dispatch-track";
import { DRIVER_COOKIE, driverHome, driverSignIn, endDriverSession, issueDriverPin, resolveDriverSession, revokeDriverSessions, type DriverRow } from "../dispatch-driver";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";
import { liveChanges, noteBranches, noteLocation, noteTasks } from "../live";
import { customerPushAfter } from "../customer-push";

const { dispatchShifts } = schema;

/** How old a step queued offline may be when it finally arrives. */
const OFFLINE_WINDOW_HOURS = 12;

/** GPS points one upload may carry: a phone that was out of signal for a while sends its backlog. */
const MAX_POINTS = 500;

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
      if (status === 400 || status === 404 || status === 409 || status === 422 || status === 429) throw new HTTPException(status, { message: (err as Error).message });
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

  /**
   * Sets a new PIN: the one the manager sends as pin, or one Crumb makes. Answers it once. Only
   * that it changed (and whether the manager chose it) is audited, never the PIN.
   */
  app.post("/dispatch/drivers/:driverId/pin", async (c) => {
    const { p, orgId, driver } = await managerOf(c);
    const b = await c.req.json<{ phone?: string; pin?: string }>().catch(() => ({}) as { phone?: string; pin?: string });
    const { pin, phone } = await service(() => issueDriverPin(db, orgId, driver.id, b.phone, p.user.id, b.pin));
    await audit(db, { ...actorOf(p), action: "dispatch.driver.pin_issued", entity: "driver", entityId: driver.id, branchId: driver.homeBranchId, after: { phone, chosen: b.pin != null && b.pin !== "" } });
    return c.json({ pin, phone });
  });

  app.post("/dispatch/drivers/:driverId/sign-out", async (c) => {
    const { p, orgId, driver } = await managerOf(c);
    const ended = await service(() => revokeDriverSessions(db, orgId, driver.id));
    await audit(db, { ...actorOf(p), action: "dispatch.driver.signed_out", entity: "driver", entityId: driver.id, branchId: driver.homeBranchId, after: { sessions: ended } });
    return c.json({ ended });
  });

  /* ----- driver side ----- */

  // What a driver does reaches the dispatcher console live, like a dispatcher's own changes.
  app.use("/driver/*", liveChanges(deps.live, undefined, customerPushAfter(deps.db, deps.push)));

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

  const openShift = async (driverId: string) => {
    const [open] = await db.select({ id: dispatchShifts.id, branchId: dispatchShifts.branchId }).from(dispatchShifts).where(and(eq(dispatchShifts.driverId, driverId), ne(dispatchShifts.state, "ended")));
    return open;
  };

  /**
   * The driver's live updates over a WebSocket: "changed" whenever dispatch changes one of their
   * runs or their shift, and the app reloads. Nothing else goes out on it. Reconnect with
   * ?since=<last seq>; sockets close after an hour (code 4001) so the session is checked again.
   */
  app.get("/driver/live", async (c) => {
    const driver = await driverOf(c);
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket") throw new HTTPException(426, { message: "Open this as a WebSocket" });
    if (!deps.live) throw new HTTPException(503, { message: "Live updates aren't set up here" });
    return deps.live.connect(`driver:${driver.id}`, c.req.raw);
  });

  app.get("/driver/me", async (c) => c.json(await driverHome(db, await driverOf(c))));

  /** Clocks in at the home branch, or another branch the driver is approved for (PRD section 9). */
  app.post("/driver/shift", async (c) => {
    const driver = await driverOf(c);
    const b = await c.req.json<{ branchId?: unknown }>().catch(() => ({}) as { branchId?: unknown });
    if (b.branchId !== undefined && typeof b.branchId !== "string") throw new HTTPException(400, { message: "branchId must be a branch id" });
    const branchId = (b.branchId as string | undefined) ?? driver.homeBranchId;
    await service(() => startShift(db, driver.organizationId, driver.id, branchId));
    noteBranches([branchId]);
    return c.json(await driverHome(db, driver), 201);
  });

  /** Break and clock-out on the driver's own open shift. Clocking out waits until committed runs are done. */
  app.post("/driver/shift/actions", async (c) => {
    const driver = await driverOf(c);
    const b = await body<{ action: ShiftAction }>(c);
    const actions = Object.keys(SHIFT.actions) as ShiftAction[];
    if (typeof b.action !== "string" || !actions.includes(b.action)) throw new HTTPException(400, { message: `action must be one of ${actions.join(", ")}` });
    const open = await openShift(driver.id);
    if (!open) throw new HTTPException(409, { message: "You're not on shift" });
    await service(() => shiftAction(db, driver.organizationId, open.id, b.action!));
    noteBranches([open.branchId]);
    return c.json(await driverHome(db, driver));
  });

  /** The driver's locked and active runs with their stops in order. Planned (soft) runs never show. */
  app.get("/driver/runs", async (c) => c.json({ runs: await driverRuns(db, await driverOf(c)) }));

  /**
   * The driver's own steps on an order of theirs: arrived at pickup, picked up, arrived at the
   * customer, delivered (with the delivery PIN when the order needs one, 422 when it's wrong).
   * `opId` names the tap, so a resend gets the first answer; `occurredAt` is when the driver
   * tapped, which for a step queued offline may be a while ago (at most OFFLINE_WINDOW_HOURS).
   */
  app.post("/driver/tasks/:taskId/actions", async (c) => {
    const driver = await driverOf(c);
    const b = await body<{ action: DriverTaskAction; pin: string; opId: string; occurredAt: string }>(c);
    if (typeof b.action !== "string" || !(DRIVER_TASK_ACTIONS as readonly string[]).includes(b.action)) throw new HTTPException(400, { message: `action must be one of ${DRIVER_TASK_ACTIONS.join(", ")}` });
    if (typeof b.opId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(b.opId)) throw new HTTPException(400, { message: "opId must be the step's own id (8 to 64 letters, digits, - or _)" });
    const now = Date.now();
    const at = b.occurredAt === undefined ? new Date(now) : new Date(typeof b.occurredAt === "string" ? b.occurredAt : NaN);
    if (Number.isNaN(at.getTime()) || at.getTime() > now + 2 * 60_000 || at.getTime() < now - OFFLINE_WINDOW_HOURS * 3_600_000) throw new HTTPException(400, { message: `occurredAt must be a time within the last ${OFFLINE_WINDOW_HOURS} hours` });
    const taskId = c.req.param("taskId");
    const answer = await driverStep(db, driver, taskId, b.action, { id: b.opId, at }, b.pin);
    if (answer.branchId) {
      noteBranches([answer.branchId]);
      noteTasks([taskId]);
    }
    return c.json(answer.body, answer.status);
  });

  /**
   * A problem the driver reports, from a fixed list (PRD section 48): about one of their orders
   * (with deliveryTaskId) or about themselves (vehicle, accident). The same problem already open
   * is answered again (200) rather than reported twice.
   */
  app.post("/driver/issues", async (c) => {
    const driver = await driverOf(c);
    const b = await body<{ issue: DriverIssue; deliveryTaskId: string; note: string }>(c);
    if (!isDriverIssue(b.issue)) throw new HTTPException(400, { message: "Unknown issue" });
    const note = typeof b.note === "string" && b.note.trim() ? b.note.trim().slice(0, 500) : undefined;
    const taskId = typeof b.deliveryTaskId === "string" && b.deliveryTaskId ? b.deliveryTaskId : undefined;
    const { exception, existing } = await service(() => reportDriverIssue(db, driver, b.issue!, taskId, note));
    noteBranches([exception.branchId]);
    if (exception.deliveryTaskId) noteTasks([exception.deliveryTaskId]);
    return c.json({ id: exception.id, category: exception.category, state: exception.state }, existing ? 200 : 201);
  });

  /** Cash the driver holds now and still has to collect on committed runs (PRD sections 61 to 63). */
  app.get("/driver/cash", async (c) => {
    const driver = await driverOf(c);
    const { held, pending } = await codExposure(db, driver.organizationId, driver.id);
    return c.json({ held, pending });
  });

  /**
   * The phone's GPS while the driver is on shift (PRD sections 65 to 70). Off shift nothing is
   * kept and the answer is 409, so the app stops sharing. `recordedAt` is when the phone took the
   * point, which may be a while before it arrives.
   */
  app.post("/driver/locations", async (c) => {
    const driver = await driverOf(c);
    const b = await body<{ points: LocationPoint[] }>(c);
    if (!Array.isArray(b.points) || !b.points.length) throw new HTTPException(400, { message: "Send at least one point" });
    if (b.points.length > MAX_POINTS) throw new HTTPException(400, { message: `Send at most ${MAX_POINTS} points at a time` });
    const points = b.points.filter((pt): pt is LocationPoint => !!pt && typeof pt.lat === "number" && typeof pt.lng === "number" && typeof pt.recordedAt === "string");
    const recorded = await service(() => recordLocations(db, driver.organizationId, driver.id, points));
    if (recorded && deps.live) {
      const open = await openShift(driver.id);
      if (open) noteBranches([open.branchId]);
      for (const pt of points) if (Math.abs(pt.lat) <= 90 && Math.abs(pt.lng) <= 180 && !Number.isNaN(Date.parse(pt.recordedAt))) noteLocation(driver.id, pt);
      noteTasks(await driverTasksOnTheWay(db, driver.id), "gps");
    }
    return c.json({ recorded });
  });
}
