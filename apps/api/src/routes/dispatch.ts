import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { SETTING_LEVELS, type Actor, type SettingLevel } from "@crumb/core";
import { DELIVERY, EXCEPTION_ACTIONS, KITCHEN, SEVERITIES, SHIFT, isDispatchSetting, isExceptionCategory, straightLineMaps, type DeliveryAction, type LatLng, type ExceptionAction, type KitchenAction, type ShiftAction } from "@crumb/dispatch";
import { activeModules } from "../accounts";
import { audit } from "../audit";
import { brandTarget, branchTarget, can, demand, type Principal, type Target } from "../auth/access";
import type { Capability } from "../auth/capabilities";
import { addTaskToRun, branchDrivers, createDriver, createRun, extraBranchIds, fleetDrivers, getDriver, updateDriver, EMPLOYMENTS, VEHICLES, type DriverChanges, moveTask, removeTaskFromRun, reorderStops, routeVersions, driverBranchId, getRun, kitchenAction, openTasks, recordLocations, setPredictedReady, runAction, runBranchIds, shiftAction, shiftBranchId, shiftPlace, startShift, taskAction, taskBranchId, type DriverInput, type LocationPoint } from "../dispatch";
import { approveDiscrepancy, branchCod, branchShiftCash, codExposure, codWarning, recordCashMovement, recordReconciliation, setCodLimit, shiftCod, type CashMovement } from "../dispatch-cod";
import { branchExceptions, exceptionAction, exceptionSubject, getException, openException, type ExceptionInput } from "../dispatch-exceptions";
import { branchBatches, recommendForTask, runSequence } from "../dispatch-recommend";
import { assertGroup, branchSettings, createPool, getPool, listPools, protectionWarning, putSetting, updatePool, type PoolInput } from "../dispatch-fleet";
import { searchOrders } from "../dispatch-search";
import { brandBranchIds, createZone, deleteZone, getZone, listZones, quoteDelivery, setZoneActive, updateZone, type ZoneInput, type ZoneRow } from "../dispatch-zones";
import { branchSetup } from "../dispatch-setup";
import { driverDays } from "../dispatch-stats";
import { snapshotTravel } from "../dispatch-travel";
import { assertPhoneFree, chosenPin, issueDriverPin, normalizePhone } from "../dispatch-driver";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";
import { liveChanges, noteBranches, noteDrivers, noteLocation, noteTasks } from "../live";
import { customerPushAfter } from "../customer-push";
import { driversOfTasks } from "../dispatch-driver-run";
import { driverTasksOnTheWay } from "../dispatch-track";

/** Most GPS points one request may carry (a driver app flushing its offline queue). */
const MAX_POINTS = 500;

/**
 * Crumb Dispatch over HTTP (PRD sections 61 and 92). Every route needs Dispatch switched on for the
 * organization and checks a dispatch.* capability on each branch it touches. Changes carry the
 * version the caller last read; a stale one answers 409 so two dispatchers can't both win.
 */
export function registerDispatchRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  /** Off for organizations without Dispatch: the routes answer as if they didn't exist. */
  app.use("/dispatch/*", async (c, next) => {
    const p = merchant(c);
    if (!(await activeModules(db, p.user.organizationId!)).includes("dispatch")) throw new HTTPException(404, { message: "Crumb Dispatch isn't switched on for this organization" });
    await next();
  });

  /** After each change, tell the branches it touched (live updates). */
  // Drivers whose committed orders a change touched hear about it on their own topic.
  app.use("/dispatch/*", liveChanges(deps.live, (taskIds, since) => driversOfTasks(db, taskIds, since), customerPushAfter(db, deps.push)));

  /** Service errors carry an HTTP status (400, 404, 409, 422); anything else is a bug and stays a 500. */
  const service = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 400 || status === 404 || status === 409 || status === 422) throw new HTTPException(status, { message: (err as Error).message });
      throw err;
    }
  };

  /** Throws 403 unless the person holds every capability on every branch. */
  const demandOn = async (p: Principal, caps: Capability | Capability[], branchIds: string[]) => {
    for (const id of new Set(branchIds)) demand(p, caps, await branchTarget(db, p, id));
    noteBranches(branchIds);
  };

  const ctx = (c: Ctx) => {
    const p = merchant(c);
    const actor: Actor = { kind: "user", id: p.user.id };
    return { p, orgId: p.user.organizationId!, actor };
  };

  const body = async <T>(c: Ctx): Promise<Partial<T>> => {
    const b = await c.req.json<Partial<T>>().catch(() => null);
    if (!b || typeof b !== "object") throw new HTTPException(400, { message: "Send a JSON body" });
    return b;
  };

  const version = (v: unknown) => {
    if (!Number.isInteger(v) || (v as number) < 1) throw new HTTPException(400, { message: "Send the version you last read" });
    return v as number;
  };

  const reasonOf = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 500) : undefined);

  const oneOf = <A extends string>(v: unknown, allowed: readonly A[], what: string): A => {
    if (typeof v !== "string" || !allowed.includes(v as A)) throw new HTTPException(400, { message: `${what} must be one of ${allowed.join(", ")}` });
    return v as A;
  };

  /**
   * Sending a driver away from a branch that would drop below its protected drivers is refused,
   * unless the caller asks to override: that needs dispatch.warning.override and a reason, and is audited.
   */
  const protection = async (p: Principal, orgId: string, b: { override?: unknown; reason?: unknown }, driverId: string, branchIds: string[]) => {
    if (b.override !== true) return null;
    const reason = reasonOf(b.reason);
    if (!reason) throw new HTTPException(400, { message: "Say why you're overriding the warning" });
    const driver = await service(() => getDriver(db, orgId, driverId));
    const warning = await protectionWarning(db, orgId, driver, branchIds);
    if (!warning) return null;
    await demandOn(p, "dispatch.warning.override", [...branchIds, driver.homeBranchId]);
    return { warning, reason, driver };
  };
  const overridden = async (p: Principal, o: NonNullable<Awaited<ReturnType<typeof protection>>>, after: Record<string, unknown>) =>
    audit(db, { ...actorOf(p), action: "dispatch.warning.override", entity: "driver", entityId: o.driver.id, branchId: o.driver.homeBranchId, after: { warning: o.warning, reason: o.reason, ...after } });

  /**
   * Committing COD orders that would take a driver over their hard cash limit is refused (PRD
   * section 52) unless the caller overrides: dispatch.warning.override and a reason. Returns the
   * audit to write once the change has gone through, or null when the cash fits.
   */
  const codGuard = async (p: Principal, orgId: string, b: { override?: unknown; reason?: unknown }, driverId: string, taskIds: string[], branchIds: string[]) => {
    const warning = await service(() => codWarning(db, orgId, driverId, taskIds));
    if (!warning) return null;
    if (b.override !== true) throw new HTTPException(409, { message: `${warning}. Overriding needs dispatch.warning.override and a reason.` });
    const reason = reasonOf(b.reason);
    if (!reason) throw new HTTPException(400, { message: "Say why you're overriding the cash limit" });
    await demandOn(p, "dispatch.warning.override", branchIds);
    return (after: Record<string, unknown>) => audit(db, { ...actorOf(p), action: "dispatch.cod.override", entity: "driver", entityId: driverId, branchId: branchIds[0] ?? null, after: { warning, reason, ...after } });
  };

  /* ----- live queue and drivers ----- */

  app.get("/dispatch/branches/:branchId/tasks", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.view", [branchId]);
    // New orders get their one maps lookup here; a failure only means the flat travel setting for now.
    await snapshotTravel(db, deps.maps?.provider ?? straightLineMaps, orgId, branchId).catch((err) => console.warn("travel snapshot failed:", (err as Error).message));
    return c.json(await service(() => openTasks(db, orgId, branchId)));
  });

  /** The console's search over the branch's open orders: number, customer phone, name, area or address. */
  app.get("/dispatch/branches/:branchId/search", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.view", [branchId]);
    return c.json(await service(() => searchOrders(db, orgId, branchId, c.req.query("q") ?? "")));
  });

  app.get("/dispatch/branches/:branchId/drivers", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.view", [branchId]);
    return c.json(await service(() => branchDrivers(db, orgId, branchId)));
  });

  /** Each of the branch's drivers' day so far: delivered, average time and SLA, since ?since= (local midnight). */
  app.get("/dispatch/branches/:branchId/driver-stats", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.view", [branchId]);
    const since = new Date(c.req.query("since") ?? "");
    if (Number.isNaN(since.getTime())) throw new HTTPException(400, { message: "since must be a date" });
    return c.json(await service(() => driverDays(db, orgId, branchId, since)));
  });

  /** What a new branch still needs before dispatching works: its map pin, orders arriving, drivers. */
  app.get("/dispatch/branches/:branchId/setup", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.view", [branchId]);
    return c.json(await service(() => branchSetup(db, orgId, branchId)));
  });

  /**
   * The branch's live updates over a WebSocket (apps/dispatch-live): "changed" after each change at
   * the branch, with its events, and drivers' GPS. Reconnect with ?since=<last seq> to catch up; a
   * "reset" means reload. Sockets close after an hour (code 4001) so access is checked again.
   */
  app.get("/dispatch/branches/:branchId/live", async (c) => {
    const { p } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.view", [branchId]);
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket") throw new HTTPException(426, { message: "Open this as a WebSocket" });
    if (!deps.live) throw new HTTPException(503, { message: "Live updates aren't set up here" });
    return deps.live.connect(`branch:${branchId}`, c.req.raw);
  });

  /* ----- drivers and shifts ----- */

  /** The branch's own drivers for setting them up, including ones taken off the fleet. */
  app.get("/dispatch/branches/:branchId/fleet", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.drivers.manage", [branchId]);
    return c.json(await service(() => fleetDrivers(db, orgId, branchId)));
  });

  /**
   * Making someone a driver needs dispatch.drivers.manage on every branch they'll serve. Send
   * staffId for someone already on the staff, or staff { name, phone } to add a new person: they
   * get their driver app PIN straight away, answered once and never audited. Send pin to choose
   * it; otherwise Crumb makes one.
   */
  app.post("/dispatch/drivers", async (c) => {
    const { p, orgId } = ctx(c);
    const b = await body<DriverInput>(c);
    const newStaff = b.staffId === undefined && b.staff !== undefined;
    if ((typeof b.staffId !== "string" && !newStaff) || typeof b.homeBranchId !== "string") throw new HTTPException(400, { message: "homeBranchId and a staffId or staff are required" });
    if (newStaff && (typeof b.staff !== "object" || b.staff === null || typeof b.staff.name !== "string" || !b.staff.name.trim())) throw new HTTPException(400, { message: "Give the driver a name" });
    const phone = newStaff ? normalizePhone(b.staff!.phone) : null;
    if (newStaff && !phone) throw new HTTPException(400, { message: "Give the driver's phone number: they sign in to the driver app with it" });
    if (b.branchIds !== undefined && (!Array.isArray(b.branchIds) || b.branchIds.some((x) => typeof x !== "string"))) throw new HTTPException(400, { message: "branchIds must be a list of branch ids" });
    await demandOn(p, "dispatch.drivers.manage", [b.homeBranchId, ...(b.branchIds ?? [])]);
    // Check a chosen PIN before anything is made, so a bad one doesn't leave a driver without a PIN.
    const pinInput = (b as { pin?: unknown }).pin;
    const chosen = pinInput == null || pinInput === "" ? undefined : await service(async () => chosenPin(pinInput));
    if (phone) await service(() => assertPhoneFree(db, phone));
    const input: DriverInput = {
      ...(newStaff ? { staff: { name: b.staff!.name, phone: phone! } } : { staffId: b.staffId }),
      homeBranchId: b.homeBranchId,
      branchIds: b.branchIds,
      capacityUnits: b.capacityUnits,
      codLimit: b.codLimit,
      vehicle: b.vehicle === undefined ? undefined : oneOf(b.vehicle, VEHICLES, "vehicle"),
      employment: b.employment === undefined ? undefined : oneOf(b.employment, EMPLOYMENTS, "employment"),
    };
    const id = await service(() => createDriver(db, orgId, input));
    await audit(db, { ...actorOf(p), action: "dispatch.driver.create", entity: "driver", entityId: id, branchId: input.homeBranchId, after: input });
    if (!phone) return c.json({ id }, 201);
    const login = await service(() => issueDriverPin(db, orgId, id, phone, p.user.id, chosen));
    await audit(db, { ...actorOf(p), action: "dispatch.driver.pin_issued", entity: "driver", entityId: id, branchId: input.homeBranchId, after: { phone: login.phone, chosen: chosen !== undefined } });
    return c.json({ id, pin: login.pin, phone: login.phone }, 201);
  });

  /** Branches, vehicle, capacity and whether the driver is on the fleet. Needs dispatch.drivers.manage on the branches before and after. */
  app.patch("/dispatch/drivers/:driverId", async (c) => {
    const { p, orgId } = ctx(c);
    const driverId = c.req.param("driverId");
    const b = await body<DriverChanges>(c);
    if (b.branchIds !== undefined && (!Array.isArray(b.branchIds) || b.branchIds.some((x) => typeof x !== "string"))) throw new HTTPException(400, { message: "branchIds must be a list of branch ids" });
    if (b.active !== undefined && typeof b.active !== "boolean") throw new HTTPException(400, { message: "active must be true or false" });
    if (b.capacityUnits !== undefined && typeof b.capacityUnits !== "number") throw new HTTPException(400, { message: "capacityUnits must be a number" });
    const changes: DriverChanges = {
      branchIds: b.branchIds,
      capacityUnits: b.capacityUnits,
      active: b.active,
      vehicle: b.vehicle === undefined ? undefined : oneOf(b.vehicle, VEHICLES, "vehicle"),
      employment: b.employment === undefined ? undefined : oneOf(b.employment, EMPLOYMENTS, "employment"),
    };
    const driver = await service(() => getDriver(db, orgId, driverId));
    await demandOn(p, "dispatch.drivers.manage", [driver.homeBranchId, ...(await extraBranchIds(db, driverId)), ...(changes.branchIds ?? [])]);
    const { before, after } = await service(() => updateDriver(db, orgId, driverId, changes));
    const pick = (d: typeof before) => ({ branchIds: d.branchIds, capacityUnits: d.capacityUnits, vehicle: d.vehicle, employment: d.employment, active: d.active });
    await audit(db, { ...actorOf(p), action: "dispatch.driver.update", entity: "driver", entityId: driverId, branchId: driver.homeBranchId, before: pick(before), after: pick(after) });
    return c.json(after);
  });

  app.post("/dispatch/drivers/:driverId/shifts", async (c) => {
    const { p, orgId } = ctx(c);
    const b = await body<{ branchId: string }>(c);
    if (typeof b.branchId !== "string") throw new HTTPException(400, { message: "branchId is required" });
    await demandOn(p, "dispatch.assign", [b.branchId]);
    return c.json({ id: await service(() => startShift(db, orgId, c.req.param("driverId"), b.branchId!)) }, 201);
  });

  app.post("/dispatch/shifts/:shiftId/actions", async (c) => {
    const { p, orgId } = ctx(c);
    const shiftId = c.req.param("shiftId");
    const b = await body<{ action: ShiftAction }>(c);
    const action = oneOf(b.action, Object.keys(SHIFT.actions) as ShiftAction[], "action");
    const shift = await service(() => shiftPlace(db, orgId, shiftId));
    await demandOn(p, "dispatch.assign", [shift.branchId]);
    const state = await service(() => shiftAction(db, orgId, shiftId, action));
    // The driver's app shows their shift: a break or clock-out from the console reaches it.
    noteDrivers([shift.driverId]);
    return c.json({ state });
  });

  /**
   * GPS for a driver on shift. Until drivers sign in themselves (Driver App), this is sent by
   * someone who can dispatch at the driver's branch.
   */
  app.post("/dispatch/drivers/:driverId/locations", async (c) => {
    const { p, orgId } = ctx(c);
    const driverId = c.req.param("driverId");
    const b = await body<{ points: LocationPoint[] }>(c);
    if (!Array.isArray(b.points) || !b.points.length) throw new HTTPException(400, { message: "Send at least one point" });
    if (b.points.length > MAX_POINTS) throw new HTTPException(400, { message: `Send at most ${MAX_POINTS} points at a time` });
    const points = b.points.filter((pt): pt is LocationPoint => !!pt && typeof pt.lat === "number" && typeof pt.lng === "number" && typeof pt.recordedAt === "string");
    await demandOn(p, "dispatch.assign", [await service(() => driverBranchId(db, orgId, driverId))]);
    const recorded = await service(() => recordLocations(db, orgId, driverId, points));
    for (const pt of points) if (Math.abs(pt.lat) <= 90 && Math.abs(pt.lng) <= 180 && !Number.isNaN(Date.parse(pt.recordedAt))) noteLocation(driverId, pt);
    if (recorded && deps.live) noteTasks(await driverTasksOnTheWay(db, driverId), "gps");
    return c.json({ recorded });
  });

  /* ----- delivery tasks ----- */

  app.post("/dispatch/tasks/:taskId/kitchen", async (c) => {
    const { p, orgId } = ctx(c);
    const taskId = c.req.param("taskId");
    const b = await body<{ action: KitchenAction; version: number }>(c);
    const action = oneOf(b.action, Object.keys(KITCHEN.actions) as KitchenAction[], "action");
    const v = version(b.version);
    await demandOn(p, "dispatch.assign", [await service(() => taskBranchId(db, orgId, taskId))]);
    noteTasks([taskId]);
    return c.json({ version: await service(() => kitchenAction(db, orgId, taskId, action, v)) });
  });

  /** The kitchen's (or dispatcher's) estimate of when the food will be ready. */
  app.post("/dispatch/tasks/:taskId/predicted-ready", async (c) => {
    const { p, orgId } = ctx(c);
    const taskId = c.req.param("taskId");
    const b = await body<{ at: string; version: number }>(c);
    const at = typeof b.at === "string" ? new Date(b.at) : null;
    if (!at || Number.isNaN(at.getTime())) throw new HTTPException(400, { message: "at must be a time" });
    const v = version(b.version);
    await demandOn(p, "dispatch.assign", [await service(() => taskBranchId(db, orgId, taskId))]);
    noteTasks([taskId]);
    return c.json({ version: await service(() => setPredictedReady(db, orgId, taskId, at, v)) });
  });

  type TaskStep = Exclude<DeliveryAction, "ASSIGN" | "UNASSIGN">;
  /** Assigning happens by locking a run, so only the steps after that are offered here. */
  const TASK_STEPS = (Object.keys(DELIVERY.actions) as DeliveryAction[]).filter((a): a is TaskStep => a !== "ASSIGN" && a !== "UNASSIGN");

  app.post("/dispatch/tasks/:taskId/actions", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const taskId = c.req.param("taskId");
    const b = await body<{ action: TaskStep; version: number; reason: string; pin: string }>(c);
    const action = oneOf(b.action, TASK_STEPS, "action");
    const v = version(b.version);
    await demandOn(p, "dispatch.assign", [await service(() => taskBranchId(db, orgId, taskId))]);
    noteTasks([taskId]);
    return c.json(await service(() => taskAction(db, orgId, taskId, action, v, actor, reasonOf(b.reason), b.pin)));
  });

  /* ----- runs ----- */

  /**
   * Plans a run (soft assignments). One order needs dispatch.assign; a batch also needs
   * dispatch.batch; orders from more than one branch also need dispatch.fleet.multi_branch.
   */
  app.post("/dispatch/runs", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const b = await body<{ driverId: string; taskIds: string[]; override: boolean; reason: string }>(c);
    if (typeof b.driverId !== "string" || !Array.isArray(b.taskIds) || b.taskIds.some((t) => typeof t !== "string")) throw new HTTPException(400, { message: "driverId and taskIds are required" });
    const taskIds = [...new Set(b.taskIds)];
    const branchIds = [...new Set(await service(() => Promise.all(taskIds.map((t) => taskBranchId(db, orgId, t)))))];
    const caps: Capability[] = ["dispatch.assign"];
    if (taskIds.length > 1) caps.push("dispatch.batch");
    if (branchIds.length > 1) caps.push("dispatch.fleet.multi_branch");
    await demandOn(p, caps, branchIds);
    const o = await protection(p, orgId, b, b.driverId, branchIds);
    const id = await service(() => createRun(db, orgId, { driverId: b.driverId!, taskIds, overrideProtection: !!o }, actor));
    if (o) await overridden(p, o, { runId: id });
    return c.json({ id }, 201);
  });

  app.get("/dispatch/runs/:runId", async (c) => {
    const { p, orgId } = ctx(c);
    const runId = c.req.param("runId");
    await demandOn(p, "dispatch.view", await service(() => runBranchIds(db, orgId, runId)));
    return c.json(await service(() => getRun(db, orgId, runId)));
  });

  /** LOCK commits a planned run. CANCEL on a draft is ordinary dispatching; on a locked run it breaks a commitment. */
  app.post("/dispatch/runs/:runId/actions", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const runId = c.req.param("runId");
    const b = await body<{ action: "LOCK" | "CANCEL"; version: number; reason: string; override: boolean }>(c);
    const action = oneOf(b.action, ["LOCK", "CANCEL"] as const, "action");
    const v = version(b.version);
    const reason = reasonOf(b.reason);
    const { run, assignments } = await service(() => getRun(db, orgId, runId));
    const breaking = action === "CANCEL" && run.state === "locked";
    if (breaking && !reason) throw new HTTPException(400, { message: "Say why you're breaking a locked run" });
    const branchIds = await service(() => runBranchIds(db, orgId, runId));
    await demandOn(p, breaking ? ["dispatch.assign", "dispatch.batch.break"] : "dispatch.assign", branchIds);
    // Locking commits the run's orders, and their cash, to the driver.
    const planned = assignments.filter((a) => a.state === "proposed" || a.state === "soft").map((a) => a.deliveryTaskId);
    const cod = action === "LOCK" ? await codGuard(p, orgId, b, run.driverId, planned, branchIds) : null;
    const next = await service(() => runAction(db, orgId, runId, action, v, actor, reason));
    noteTasks(assignments.map((a) => a.deliveryTaskId));
    if (cod) await cod({ runId });
    if (breaking) await audit(db, { ...actorOf(p), action: "dispatch.run.break", entity: "run", entityId: runId, branchId: branchIds[0] ?? null, before: { state: run.state, driverId: run.driverId }, after: { state: "cancelled", reason } });
    return c.json({ version: next });
  });

  /* ----- changing runs (PRD sections 30-33). Changes to a locked run are commitments changing, so they're audited. ----- */

  const lockedChange = async (p: Principal, action: string, runId: string, branchIds: string[], after: Record<string, unknown>) =>
    audit(db, { ...actorOf(p), action, entity: "run", entityId: runId, branchId: branchIds[0] ?? null, after });

  app.get("/dispatch/runs/:runId/routes", async (c) => {
    const { p, orgId } = ctx(c);
    const runId = c.req.param("runId");
    await demandOn(p, "dispatch.view", await service(() => runBranchIds(db, orgId, runId)));
    return c.json(await service(() => routeVersions(db, orgId, runId)));
  });

  /** Adds an order to a run: building a batch, so dispatch.batch (and multi_branch across branches). */
  app.post("/dispatch/runs/:runId/tasks", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const runId = c.req.param("runId");
    const b = await body<{ taskId: string; version: number; reason: string; override: boolean }>(c);
    if (typeof b.taskId !== "string") throw new HTTPException(400, { message: "taskId is required" });
    const v = version(b.version);
    const reason = reasonOf(b.reason);
    const { run } = await service(() => getRun(db, orgId, runId));
    const branchIds = [...new Set([...(await service(() => runBranchIds(db, orgId, runId))), await service(() => taskBranchId(db, orgId, b.taskId!))])];
    await demandOn(p, branchIds.length > 1 ? ["dispatch.batch", "dispatch.fleet.multi_branch"] : "dispatch.batch", branchIds);
    const o = await protection(p, orgId, b, run.driverId, branchIds);
    const cod = run.state === "locked" || run.state === "active" ? await codGuard(p, orgId, b, run.driverId, [b.taskId], branchIds) : null;
    const next = await service(() => addTaskToRun(db, orgId, runId, b.taskId!, v, actor, reason, !!o));
    noteTasks([b.taskId]);
    if (o) await overridden(p, o, { runId, taskId: b.taskId });
    if (cod) await cod({ runId, taskId: b.taskId });
    if (run.state === "locked") await lockedChange(p, "dispatch.run.add_task", runId, branchIds, { taskId: b.taskId, reason: reason ?? null });
    return c.json({ version: next });
  });

  /** Takes an order off a run. Off a locked run that breaks a commitment: dispatch.batch.break and a reason. */
  app.post("/dispatch/runs/:runId/tasks/:taskId/remove", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const { runId, taskId } = c.req.param();
    const b = await body<{ version: number; reason: string }>(c);
    const v = version(b.version);
    const reason = reasonOf(b.reason);
    const { run } = await service(() => getRun(db, orgId, runId));
    const breaking = run.state === "locked";
    if (breaking && !reason) throw new HTTPException(400, { message: "Say why you're taking an order off a locked run" });
    const branchIds = await service(() => runBranchIds(db, orgId, runId));
    await demandOn(p, breaking ? ["dispatch.assign", "dispatch.batch.break"] : "dispatch.assign", branchIds);
    const result = await service(() => removeTaskFromRun(db, orgId, runId, taskId, v, actor, reason));
    noteTasks([taskId]);
    if (breaking) await lockedChange(p, "dispatch.run.remove_task", runId, branchIds, { taskId, reason, runState: result.runState });
    return c.json(result);
  });

  /**
   * Moves an order to another run ({ toRunId, toVersion }) or to a driver's new run ({ toDriverId }).
   * Joining an existing run is batching (dispatch.batch); leaving a locked run is breaking it.
   */
  app.post("/dispatch/runs/:runId/tasks/:taskId/move", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const { runId, taskId } = c.req.param();
    const b = await body<{ version: number; toRunId: string; toVersion: number; toDriverId: string; reason: string; override: boolean }>(c);
    const v = version(b.version);
    const reason = reasonOf(b.reason);
    let to: { runId: string; version: number } | { driverId: string };
    if (typeof b.toRunId === "string") to = { runId: b.toRunId, version: version(b.toVersion) };
    else if (typeof b.toDriverId === "string") to = { driverId: b.toDriverId };
    else throw new HTTPException(400, { message: "Send toRunId and toVersion, or toDriverId" });
    const { run } = await service(() => getRun(db, orgId, runId));
    const target = "runId" in to ? (await service(() => getRun(db, orgId, (to as { runId: string }).runId))).run : null;
    const breaking = run.state === "locked";
    if (breaking && !reason) throw new HTTPException(400, { message: "Say why you're moving an order off a locked run" });
    const taskBranch = await service(() => taskBranchId(db, orgId, taskId));
    const targetBranches = target ? await service(() => runBranchIds(db, orgId, target.id)) : [];
    const caps: Capability[] = ["dispatch.assign"];
    if (target) caps.push("dispatch.batch");
    if (breaking) caps.push("dispatch.batch.break");
    if (new Set([taskBranch, ...targetBranches]).size > 1) caps.push("dispatch.fleet.multi_branch");
    const branchIds = [...new Set([...(await service(() => runBranchIds(db, orgId, runId))), ...targetBranches, taskBranch])];
    await demandOn(p, caps, branchIds);
    const o = await protection(p, orgId, b, target ? target.driverId : (to as { driverId: string }).driverId, [taskBranch]);
    const cod = target && (target.state === "locked" || target.state === "active") ? await codGuard(p, orgId, b, target.driverId, [taskId], branchIds) : null;
    const result = await service(() => moveTask(db, orgId, { taskId, fromRunId: runId, fromVersion: v, to, overrideProtection: !!o }, actor, reason));
    noteTasks([taskId]);
    if (o) await overridden(p, o, { runId: result.runId, taskId });
    if (cod) await cod({ runId: result.runId, taskId });
    if (breaking || target?.state === "locked") await lockedChange(p, "dispatch.task.move", runId, branchIds, { taskId, toRunId: result.runId, reason: reason ?? null });
    return c.json(result);
  });

  app.put("/dispatch/runs/:runId/stops", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const runId = c.req.param("runId");
    const b = await body<{ stopIds: string[]; version: number; reason: string }>(c);
    if (!Array.isArray(b.stopIds) || b.stopIds.some((x) => typeof x !== "string")) throw new HTTPException(400, { message: "stopIds must be the run's stops in the new order" });
    const v = version(b.version);
    const reason = reasonOf(b.reason);
    const { run, assignments } = await service(() => getRun(db, orgId, runId));
    const branchIds = await service(() => runBranchIds(db, orgId, runId));
    await demandOn(p, "dispatch.batch", branchIds);
    const next = await service(() => reorderStops(db, orgId, runId, b.stopIds!, v, actor, reason));
    // A new order of stops moves every customer's ETA.
    noteTasks(assignments.map((a) => a.deliveryTaskId));
    if (run.state === "locked") await lockedChange(p, "dispatch.run.reorder", runId, branchIds, { stopIds: b.stopIds, reason: reason ?? null });
    return c.json({ version: next });
  });

  /* ----- cash on delivery (PRD sections 52 and 53) ----- */

  const amountOf = (v: unknown, what: string) => {
    if (!Number.isInteger(v) || (v as number) < 0) throw new HTTPException(400, { message: `${what} must be a whole, non-negative number of minor units` });
    return v as number;
  };

  app.get("/dispatch/branches/:branchId/cod", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.view", [branchId]);
    return c.json(await service(() => branchCod(db, orgId, branchId)));
  });

  /** The COD page's shifts: open at the branch, or ended since ?since= (local midnight), with their cash and count. */
  app.get("/dispatch/branches/:branchId/cod/shifts", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.view", [branchId]);
    const since = new Date(c.req.query("since") ?? "");
    if (Number.isNaN(since.getTime())) throw new HTTPException(400, { message: "since must be a date" });
    return c.json(await service(() => branchShiftCash(db, orgId, branchId, since)));
  });

  app.get("/dispatch/drivers/:driverId/cod", async (c) => {
    const { p, orgId } = ctx(c);
    const driverId = c.req.param("driverId");
    await demandOn(p, "dispatch.view", [await service(() => driverBranchId(db, orgId, driverId))]);
    return c.json(await service(() => codExposure(db, orgId, driverId)));
  });

  /** Changing a driver's hard cash limit needs dispatch.cod.limit at their home branch, and is audited. */
  app.put("/dispatch/drivers/:driverId/cod-limit", async (c) => {
    const { p, orgId } = ctx(c);
    const driverId = c.req.param("driverId");
    const b = await body<{ codLimit: number | null }>(c);
    if (b.codLimit === undefined) throw new HTTPException(400, { message: "Send codLimit, or null for no limit" });
    const limit = b.codLimit === null ? null : amountOf(b.codLimit, "codLimit");
    const driver = await service(() => getDriver(db, orgId, driverId));
    await demandOn(p, "dispatch.cod.limit", [driver.homeBranchId]);
    const before = await service(() => setCodLimit(db, orgId, driverId, limit));
    await audit(db, { ...actorOf(p), action: "dispatch.cod.limit", entity: "driver", entityId: driverId, branchId: driver.homeBranchId, before: { codLimit: before }, after: { codLimit: limit } });
    return c.json({ codLimit: limit });
  });

  /** Cash handed back to a customer or dropped at a branch during the shift. Collection itself is recorded on delivery. */
  app.post("/dispatch/drivers/:driverId/cod/entries", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const driverId = c.req.param("driverId");
    const b = await body<CashMovement>(c);
    const m: CashMovement = { kind: oneOf(b.kind, ["returned", "deposited"] as const, "kind"), amount: b.amount as number, deliveryTaskId: typeof b.deliveryTaskId === "string" ? b.deliveryTaskId : undefined, reason: reasonOf(b.reason) };
    const branchId = await service(() => driverBranchId(db, orgId, driverId));
    await demandOn(p, "dispatch.assign", [branchId]);
    const result = await service(() => recordCashMovement(db, orgId, driverId, m, actor));
    await audit(db, { ...actorOf(p), action: `dispatch.cod.${m.kind}`, entity: "driver", entityId: driverId, branchId, after: { ...m, shiftId: result.shiftId } });
    return c.json(result, 201);
  });

  app.get("/dispatch/shifts/:shiftId/cod", async (c) => {
    const { p, orgId } = ctx(c);
    const shiftId = c.req.param("shiftId");
    await demandOn(p, "dispatch.view", [await service(() => shiftBranchId(db, orgId, shiftId))]);
    return c.json(await service(() => shiftCod(db, orgId, shiftId)));
  });

  /** The cash count at shift close. A difference needs notes, then approval with dispatch.cod.close. */
  app.post("/dispatch/shifts/:shiftId/reconciliation", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const shiftId = c.req.param("shiftId");
    const b = await body<{ submitted: number; notes: string }>(c);
    const submitted = amountOf(b.submitted, "submitted");
    const branchId = await service(() => shiftBranchId(db, orgId, shiftId));
    await demandOn(p, "dispatch.assign", [branchId]);
    const { before, after } = await service(() => recordReconciliation(db, orgId, shiftId, { submitted, notes: reasonOf(b.notes) }, actor));
    await audit(db, { ...actorOf(p), action: "dispatch.cod.reconcile", entity: "shift", entityId: shiftId, branchId, before, after });
    return c.json(after);
  });

  app.post("/dispatch/shifts/:shiftId/reconciliation/approve", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const shiftId = c.req.param("shiftId");
    const b = await body<{ version: number; notes: string }>(c);
    const v = version(b.version);
    const notes = reasonOf(b.notes);
    if (!notes) throw new HTTPException(400, { message: "Say why the difference is accepted" });
    const branchId = await service(() => shiftBranchId(db, orgId, shiftId));
    await demandOn(p, "dispatch.cod.close", [branchId]);
    const after = await service(() => approveDiscrepancy(db, orgId, shiftId, v, notes, actor));
    await audit(db, { ...actorOf(p), action: "dispatch.cod.close", entity: "shift", entityId: shiftId, branchId, after });
    return c.json(after);
  });

  /* ----- delivery exceptions (PRD sections 34-38). Each step is audited, which is the exception's history. ----- */

  const exceptionId = (c: Ctx) => {
    const id = Number(c.req.param("exceptionId"));
    if (!Number.isInteger(id) || id < 1) throw new HTTPException(404, { message: "Exception not found" });
    return id;
  };

  /** Some exceptions show on the customer's tracking page (an unreachable customer, a breakdown). */
  const noteExceptionTasks = async (e: { deliveryTaskId: string | null; driverId: string | null }) => {
    if (e.deliveryTaskId) noteTasks([e.deliveryTaskId]);
    if (e.driverId && deps.live) noteTasks(await driverTasksOnTheWay(db, e.driverId));
  };

  /** Opens an exception against an order, a run, a driver or a branch. The same one already open is returned instead (200). */
  app.post("/dispatch/exceptions", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const b = await body<ExceptionInput>(c);
    if (!isExceptionCategory(b.category)) throw new HTTPException(400, { message: "Unknown exception category" });
    const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    const input: ExceptionInput = {
      category: b.category,
      deliveryTaskId: str(b.deliveryTaskId),
      runId: str(b.runId),
      driverId: str(b.driverId),
      branchId: str(b.branchId),
      severity: b.severity === undefined ? undefined : oneOf(b.severity, SEVERITIES, "severity"),
      details: typeof b.details === "string" && b.details.trim() ? b.details.trim().slice(0, 2000) : undefined,
    };
    const subject = await service(() => exceptionSubject(db, orgId, input));
    await demandOn(p, "dispatch.assign", [subject.branchId]);
    const { exception, existing } = await service(() => openException(db, orgId, input, subject, actor));
    await noteExceptionTasks(exception);
    if (!existing) await audit(db, { ...actorOf(p), action: "dispatch.exception.open", entity: "dispatch_exception", entityId: String(exception.id), branchId: exception.branchId, after: exception });
    return c.json(exception, existing ? 200 : 201);
  });

  /** A branch's open exceptions, most severe first; ?all=1 includes resolved ones. */
  app.get("/dispatch/branches/:branchId/exceptions", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.view", [branchId]);
    return c.json(await service(() => branchExceptions(db, orgId, branchId, c.req.query("all") === "1")));
  });

  app.get("/dispatch/exceptions/:exceptionId", async (c) => {
    const { p, orgId } = ctx(c);
    const e = await service(() => getException(db, orgId, exceptionId(c)));
    await demandOn(p, "dispatch.view", [e.branchId]);
    return c.json(e);
  });

  /** ACKNOWLEDGE or RESOLVE. Resolving a critical exception is escalated work: it also needs dispatch.warning.override. */
  app.post("/dispatch/exceptions/:exceptionId/actions", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const id = exceptionId(c);
    const b = await body<{ action: ExceptionAction; version: number; resolution: string; note: string }>(c);
    const action = oneOf(b.action, Object.keys(EXCEPTION_ACTIONS) as ExceptionAction[], "action");
    const v = version(b.version);
    const e = await service(() => getException(db, orgId, id));
    await demandOn(p, action === "RESOLVE" && e.severity === "critical" ? ["dispatch.assign", "dispatch.warning.override"] : "dispatch.assign", [e.branchId]);
    const after = await service(() => exceptionAction(db, orgId, id, action, v, actor, { resolution: typeof b.resolution === "string" ? b.resolution : undefined, note: reasonOf(b.note) }));
    await noteExceptionTasks(e);
    await audit(db, { ...actorOf(p), action: `dispatch.exception.${action.toLowerCase()}`, entity: "dispatch_exception", entityId: String(id), branchId: e.branchId, before: { state: e.state }, after });
    return c.json(after);
  });

  /* ----- fleet configuration (PRD sections 6, 30, 44, 45) ----- */

  /** Dispatch settings as they apply at a branch, each with where its value comes from. */
  app.get("/dispatch/branches/:branchId/settings", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.view", [branchId]);
    return c.json(await service(() => branchSettings(db, orgId, branchId)));
  });

  /**
   * Sets a Dispatch setting at the organization, a group, a brand or a branch, optionally until a
   * time; { clear: true } removes it there so the level above applies again.
   */
  app.put("/dispatch/settings", async (c) => {
    const { p, orgId } = ctx(c);
    const b = await body<{ key: string; level: SettingLevel; scopeId: string; value: unknown; until: string | null; clear: boolean }>(c);
    if (!isDispatchSetting(b.key)) throw new HTTPException(400, { message: "Unknown Dispatch setting" });
    const level = oneOf(b.level, SETTING_LEVELS, "level");
    if (typeof b.scopeId !== "string") throw new HTTPException(400, { message: "scopeId is required" });
    const scopeId = b.scopeId;
    let target: Target;
    if (level === "organization") {
      if (scopeId !== orgId) throw new HTTPException(404, { message: "Organization not found" });
      target = { orgId };
    } else if (level === "group") {
      await service(() => assertGroup(db, orgId, scopeId));
      target = { orgId };
    } else target = level === "brand" ? await brandTarget(db, p, scopeId) : await branchTarget(db, p, scopeId);
    demand(p, "dispatch.policy.edit", target);
    if (!b.clear && b.value === undefined) throw new HTTPException(400, { message: "Send a value, or clear: true" });
    await service(() => putSetting(db, orgId, { key: b.key as never, level, scopeId, value: b.clear ? undefined : b.value, until: b.until ?? null }, p.user.id));
    await audit(db, { ...actorOf(p), action: b.clear ? "dispatch.setting.clear" : "dispatch.setting.set", entity: "setting", entityId: `${b.key}@${level}:${scopeId}`, brandId: target.brandId ?? null, branchId: target.branchId ?? null, after: b.clear ? null : { value: b.value, until: b.until ?? null } });
    return c.json({ ok: true });
  });

  /** Fleet pools that include at least one branch the person can see. */
  app.get("/dispatch/fleet-pools", async (c) => {
    const { p, orgId } = ctx(c);
    const pools = await listPools(db, orgId);
    const visible = [];
    for (const pool of pools) {
      for (const branchId of pool.branchIds) {
        if (can(p, "dispatch.view", await branchTarget(db, p, branchId))) {
          visible.push(pool);
          break;
        }
      }
    }
    return c.json(visible);
  });

  const poolBody = async (c: Ctx) => {
    const b = await body<PoolInput & { version: number }>(c);
    if (typeof b.name !== "string" || !Array.isArray(b.branchIds) || b.branchIds.some((x) => typeof x !== "string")) throw new HTTPException(400, { message: "name and branchIds are required" });
    if (b.driverIds !== undefined && (!Array.isArray(b.driverIds) || b.driverIds.some((x) => typeof x !== "string"))) throw new HTTPException(400, { message: "driverIds must be a list of driver ids" });
    if (b.sharingEnabled !== undefined && typeof b.sharingEnabled !== "boolean") throw new HTTPException(400, { message: "sharingEnabled must be true or false" });
    return { input: { name: b.name, branchIds: b.branchIds, driverIds: b.driverIds ?? [], sharingEnabled: b.sharingEnabled } as PoolInput, version: b.version };
  };

  /** Setting up a shared fleet is fleet policy: dispatch.policy.edit on every branch in it. */
  app.post("/dispatch/fleet-pools", async (c) => {
    const { p, orgId } = ctx(c);
    const { input } = await poolBody(c);
    await demandOn(p, "dispatch.policy.edit", input.branchIds);
    const id = await service(() => createPool(db, orgId, input));
    await audit(db, { ...actorOf(p), action: "dispatch.pool.create", entity: "fleet_pool", entityId: id, branchId: input.branchIds[0] ?? null, after: input });
    return c.json({ id }, 201);
  });

  app.get("/dispatch/fleet-pools/:poolId", async (c) => {
    const { p, orgId } = ctx(c);
    const pool = await service(() => getPool(db, orgId, c.req.param("poolId")));
    for (const branchId of pool.branchIds) if (can(p, "dispatch.view", await branchTarget(db, p, branchId))) return c.json(pool);
    throw new HTTPException(403, { message: "You don't have permission for this (dispatch.view)" });
  });

  /** Replaces the pool's setup. Needs dispatch.policy.edit on the branches it had and the ones it gets. */
  app.put("/dispatch/fleet-pools/:poolId", async (c) => {
    const { p, orgId } = ctx(c);
    const poolId = c.req.param("poolId");
    const { input, version: v } = await poolBody(c);
    const before = await service(() => getPool(db, orgId, poolId));
    await demandOn(p, "dispatch.policy.edit", [...before.branchIds, ...input.branchIds]);
    const next = await service(() => updatePool(db, orgId, poolId, input, version(v)));
    await audit(db, { ...actorOf(p), action: "dispatch.pool.update", entity: "fleet_pool", entityId: poolId, branchId: input.branchIds[0] ?? null, before: { name: before.name, branchIds: before.branchIds, driverIds: before.driverIds, sharingEnabled: before.sharingEnabled }, after: input });
    return c.json({ version: next });
  });

  /* ----- delivery zones and fees (Mabroom plan, Milestone 2) ----- */

  /** Staff who take orders read zones and quotes as well as dispatchers. */
  const canSeeZones = async (p: Principal, branchId: string) => {
    const t = await branchTarget(db, p, branchId);
    return can(p, "dispatch.view", t) || can(p, "orders.take", t);
  };
  const demandSeeZones = async (p: Principal, branchId: string) => {
    if (!(await canSeeZones(p, branchId))) throw new HTTPException(403, { message: "You don't have permission for this (dispatch.view or orders.take)" });
  };
  const zoneVersion = (z: ZoneRow) => ({ ...z, polygon: z.polygon ?? null });

  app.get("/dispatch/branches/:branchId/zones", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandSeeZones(p, branchId);
    return c.json((await service(() => listZones(db, orgId, branchId))).map(zoneVersion));
  });

  /** Zones are fleet policy: dispatch.policy.edit on the branch. */
  app.post("/dispatch/branches/:branchId/zones", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.policy.edit", [branchId]);
    const input = await body<ZoneInput>(c);
    const zone = await service(() => createZone(db, orgId, branchId, input));
    await audit(db, { ...actorOf(p), action: "dispatch.zone.create", entity: "delivery_zone", entityId: zone.id, branchId, after: zone });
    return c.json(zoneVersion(zone), 201);
  });

  app.put("/dispatch/zones/:zoneId", async (c) => {
    const { p, orgId } = ctx(c);
    const zoneId = c.req.param("zoneId");
    const before = await service(() => getZone(db, orgId, zoneId));
    await demandOn(p, "dispatch.policy.edit", [before.branchId]);
    const b = await body<ZoneInput & { version: number }>(c);
    const zone = await service(() => updateZone(db, orgId, zoneId, b, version(b.version)));
    await audit(db, { ...actorOf(p), action: "dispatch.zone.update", entity: "delivery_zone", entityId: zoneId, branchId: before.branchId, before, after: zone });
    return c.json(zoneVersion(zone));
  });

  /**
   * Opens or closes a zone from the Dispatcher Console: { active }. A dispatcher's call on the day
   * (dispatch.assign), unlike setting zones up, which is fleet policy in the dashboard.
   */
  app.post("/dispatch/zones/:zoneId/active", async (c) => {
    const { p, orgId } = ctx(c);
    const zoneId = c.req.param("zoneId");
    const before = await service(() => getZone(db, orgId, zoneId));
    await demandOn(p, "dispatch.assign", [before.branchId]);
    const b = await body<{ active: boolean }>(c);
    if (typeof b.active !== "boolean") throw new HTTPException(400, { message: "active must be true or false" });
    const zone = await service(() => setZoneActive(db, orgId, zoneId, b.active!));
    await audit(db, { ...actorOf(p), action: b.active ? "dispatch.zone.open" : "dispatch.zone.close", entity: "delivery_zone", entityId: zoneId, branchId: before.branchId, before: { active: before.active }, after: { active: zone.active } });
    return c.json(zoneVersion(zone));
  });

  app.delete("/dispatch/zones/:zoneId", async (c) => {
    const { p, orgId } = ctx(c);
    const zoneId = c.req.param("zoneId");
    const before = await service(() => getZone(db, orgId, zoneId));
    await demandOn(p, "dispatch.policy.edit", [before.branchId]);
    await service(() => deleteZone(db, orgId, zoneId));
    await audit(db, { ...actorOf(p), action: "dispatch.zone.delete", entity: "delivery_zone", entityId: zoneId, branchId: before.branchId, before });
    return c.json({ ok: true });
  });

  /**
   * The delivery fee and minimum for a pin: ?lat=&lng=&branchId=a[,b]&subtotal= (minor units).
   * With several branches (or ?brandId= for all of a brand's branches the person may see) it also
   * picks the delivering branch: the nearest one whose zone covers the pin.
   */
  app.get("/dispatch/delivery-quote", async (c) => {
    const { p, orgId } = ctx(c);
    const num = (v: string | undefined) => (v == null || v === "" ? undefined : Number(v));
    const point = { lat: num(c.req.query("lat")), lng: num(c.req.query("lng")) } as LatLng;
    const subtotal = num(c.req.query("subtotal"));
    let branchIds = (c.req.query("branchId") ?? "").split(",").filter(Boolean).slice(0, 50);
    const brandId = c.req.query("brandId");
    if (brandId) {
      await brandTarget(db, p, brandId);
      const all = await brandBranchIds(db, orgId, brandId);
      branchIds = [];
      for (const id of all) if (await canSeeZones(p, id)) branchIds.push(id);
    } else {
      if (!branchIds.length) throw new HTTPException(400, { message: "Send branchId or brandId" });
      for (const id of branchIds) await demandSeeZones(p, id);
    }
    return c.json(await service(() => quoteDelivery(db, orgId, { branchIds, point, subtotal })));
  });

  /* ----- recommendations (PRD sections 19-25, 67). Read-only: accepting one goes through the run routes. ----- */

  /** Drivers ranked for one waiting order, with why, and who was left out. */
  app.get("/dispatch/tasks/:taskId/recommendations", async (c) => {
    const { p, orgId } = ctx(c);
    const taskId = c.req.param("taskId");
    await demandOn(p, "dispatch.view", [await service(() => taskBranchId(db, orgId, taskId))]);
    return c.json(await service(() => recommendForTask(db, orgId, taskId)));
  });

  /** Two-order batch proposals among the branch's waiting orders. */
  app.get("/dispatch/branches/:branchId/batches", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.view", [branchId]);
    return c.json(await service(() => branchBatches(db, orgId, branchId)));
  });

  /** The recommended stop order for a draft or locked run, next to its current one, and next to ?stopIds=a,b,c when given. */
  app.get("/dispatch/runs/:runId/sequence", async (c) => {
    const { p, orgId } = ctx(c);
    const runId = c.req.param("runId");
    const proposal = c.req.query("stopIds")?.split(",").filter(Boolean);
    await demandOn(p, "dispatch.view", await service(() => runBranchIds(db, orgId, runId)));
    return c.json(await service(() => runSequence(db, orgId, runId, new Date(), proposal)));
  });
}
