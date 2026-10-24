import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Actor } from "@crumb/core";
import { DELIVERY, KITCHEN, SHIFT, type DeliveryAction, type KitchenAction, type ShiftAction } from "@crumb/dispatch";
import { activeModules } from "../accounts";
import { audit } from "../audit";
import { branchTarget, demand, type Principal } from "../auth/access";
import type { Capability } from "../auth/capabilities";
import { addTaskToRun, branchDrivers, createDriver, createRun, moveTask, removeTaskFromRun, reorderStops, routeVersions, driverBranchId, getRun, kitchenAction, openTasks, recordLocations, runAction, runBranchIds, shiftAction, shiftBranchId, startShift, taskAction, taskBranchId, type DriverInput, type LocationPoint } from "../dispatch";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";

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

  /** Service errors carry an HTTP status (400, 404, 409); anything else is a bug and stays a 500. */
  const service = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 400 || status === 404 || status === 409) throw new HTTPException(status, { message: (err as Error).message });
      throw err;
    }
  };

  /** Throws 403 unless the person holds every capability on every branch. */
  const demandOn = async (p: Principal, caps: Capability | Capability[], branchIds: string[]) => {
    for (const id of new Set(branchIds)) demand(p, caps, await branchTarget(db, p, id));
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

  /* ----- live queue and drivers ----- */

  app.get("/dispatch/branches/:branchId/tasks", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.view", [branchId]);
    return c.json(await service(() => openTasks(db, orgId, branchId)));
  });

  app.get("/dispatch/branches/:branchId/drivers", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    await demandOn(p, "dispatch.view", [branchId]);
    return c.json(await service(() => branchDrivers(db, orgId, branchId)));
  });

  /* ----- drivers and shifts ----- */

  /** Making someone a driver is fleet configuration, so it needs dispatch.policy.edit on every branch they'll serve. */
  app.post("/dispatch/drivers", async (c) => {
    const { p, orgId } = ctx(c);
    const b = await body<DriverInput>(c);
    if (typeof b.staffId !== "string" || typeof b.homeBranchId !== "string") throw new HTTPException(400, { message: "staffId and homeBranchId are required" });
    if (b.branchIds !== undefined && (!Array.isArray(b.branchIds) || b.branchIds.some((x) => typeof x !== "string"))) throw new HTTPException(400, { message: "branchIds must be a list of branch ids" });
    await demandOn(p, "dispatch.policy.edit", [b.homeBranchId, ...(b.branchIds ?? [])]);
    const input: DriverInput = {
      staffId: b.staffId,
      homeBranchId: b.homeBranchId,
      branchIds: b.branchIds,
      capacityUnits: b.capacityUnits,
      codLimit: b.codLimit,
      vehicle: b.vehicle === undefined ? undefined : oneOf(b.vehicle, ["motorbike", "car", "bicycle", "on_foot"] as const, "vehicle"),
      employment: b.employment === undefined ? undefined : oneOf(b.employment, ["employee", "freelancer"] as const, "employment"),
    };
    const id = await service(() => createDriver(db, orgId, input));
    await audit(db, { ...actorOf(p), action: "dispatch.driver.create", entity: "driver", entityId: id, branchId: input.homeBranchId, after: input });
    return c.json({ id }, 201);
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
    await demandOn(p, "dispatch.assign", [await service(() => shiftBranchId(db, orgId, shiftId))]);
    return c.json({ state: await service(() => shiftAction(db, orgId, shiftId, action)) });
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
    return c.json({ recorded: await service(() => recordLocations(db, orgId, driverId, points)) });
  });

  /* ----- delivery tasks ----- */

  app.post("/dispatch/tasks/:taskId/kitchen", async (c) => {
    const { p, orgId } = ctx(c);
    const taskId = c.req.param("taskId");
    const b = await body<{ action: KitchenAction; version: number }>(c);
    const action = oneOf(b.action, Object.keys(KITCHEN.actions) as KitchenAction[], "action");
    const v = version(b.version);
    await demandOn(p, "dispatch.assign", [await service(() => taskBranchId(db, orgId, taskId))]);
    return c.json({ version: await service(() => kitchenAction(db, orgId, taskId, action, v)) });
  });

  type TaskStep = Exclude<DeliveryAction, "ASSIGN" | "UNASSIGN">;
  /** Assigning happens by locking a run, so only the steps after that are offered here. */
  const TASK_STEPS = (Object.keys(DELIVERY.actions) as DeliveryAction[]).filter((a): a is TaskStep => a !== "ASSIGN" && a !== "UNASSIGN");

  app.post("/dispatch/tasks/:taskId/actions", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const taskId = c.req.param("taskId");
    const b = await body<{ action: TaskStep; version: number; reason: string }>(c);
    const action = oneOf(b.action, TASK_STEPS, "action");
    const v = version(b.version);
    await demandOn(p, "dispatch.assign", [await service(() => taskBranchId(db, orgId, taskId))]);
    return c.json(await service(() => taskAction(db, orgId, taskId, action, v, actor, reasonOf(b.reason))));
  });

  /* ----- runs ----- */

  /**
   * Plans a run (soft assignments). One order needs dispatch.assign; a batch also needs
   * dispatch.batch; orders from more than one branch also need dispatch.fleet.multi_branch.
   */
  app.post("/dispatch/runs", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const b = await body<{ driverId: string; taskIds: string[] }>(c);
    if (typeof b.driverId !== "string" || !Array.isArray(b.taskIds) || b.taskIds.some((t) => typeof t !== "string")) throw new HTTPException(400, { message: "driverId and taskIds are required" });
    const taskIds = [...new Set(b.taskIds)];
    const branchIds = [...new Set(await service(() => Promise.all(taskIds.map((t) => taskBranchId(db, orgId, t)))))];
    const caps: Capability[] = ["dispatch.assign"];
    if (taskIds.length > 1) caps.push("dispatch.batch");
    if (branchIds.length > 1) caps.push("dispatch.fleet.multi_branch");
    await demandOn(p, caps, branchIds);
    return c.json({ id: await service(() => createRun(db, orgId, { driverId: b.driverId!, taskIds }, actor)) }, 201);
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
    const b = await body<{ action: "LOCK" | "CANCEL"; version: number; reason: string }>(c);
    const action = oneOf(b.action, ["LOCK", "CANCEL"] as const, "action");
    const v = version(b.version);
    const reason = reasonOf(b.reason);
    const { run } = await service(() => getRun(db, orgId, runId));
    const breaking = action === "CANCEL" && run.state === "locked";
    if (breaking && !reason) throw new HTTPException(400, { message: "Say why you're breaking a locked run" });
    const branchIds = await service(() => runBranchIds(db, orgId, runId));
    await demandOn(p, breaking ? ["dispatch.assign", "dispatch.batch.break"] : "dispatch.assign", branchIds);
    const next = await service(() => runAction(db, orgId, runId, action, v, actor, reason));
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
    const b = await body<{ taskId: string; version: number; reason: string }>(c);
    if (typeof b.taskId !== "string") throw new HTTPException(400, { message: "taskId is required" });
    const v = version(b.version);
    const reason = reasonOf(b.reason);
    const { run } = await service(() => getRun(db, orgId, runId));
    const branchIds = [...new Set([...(await service(() => runBranchIds(db, orgId, runId))), await service(() => taskBranchId(db, orgId, b.taskId!))])];
    await demandOn(p, branchIds.length > 1 ? ["dispatch.batch", "dispatch.fleet.multi_branch"] : "dispatch.batch", branchIds);
    const next = await service(() => addTaskToRun(db, orgId, runId, b.taskId!, v, actor, reason));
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
    const b = await body<{ version: number; toRunId: string; toVersion: number; toDriverId: string; reason: string }>(c);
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
    const result = await service(() => moveTask(db, orgId, { taskId, fromRunId: runId, fromVersion: v, to }, actor, reason));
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
    const { run } = await service(() => getRun(db, orgId, runId));
    const branchIds = await service(() => runBranchIds(db, orgId, runId));
    await demandOn(p, "dispatch.batch", branchIds);
    const next = await service(() => reorderStops(db, orgId, runId, b.stopIds!, v, actor, reason));
    if (run.state === "locked") await lockedChange(p, "dispatch.run.reorder", runId, branchIds, { stopIds: b.stopIds, reason: reason ?? null });
    return c.json({ version: next });
  });
}
