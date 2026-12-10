import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { audit } from "../audit";
import { branchTarget, demand } from "../auth/access";
import { taskBranchId } from "../dispatch";
import { branchFeedback, customerFeedback } from "../dispatch-feedback";
import { pinAction } from "../dispatch-pin";
import { customerComing, customerInstructions, customerLocation, decideLocationUpdate, getLocationUpdate, issueTrackingLink, noteOpened, pendingLocationUpdates, revokeTrackingLinks, taskForToken, trackingView } from "../dispatch-track";
import { liveChanges, noteBranches, noteTasks } from "../live";
import { customerPushAfter, registerCustomerPush } from "../customer-push";
import { validLatLng } from "@crumb/dispatch";
import { activeModules } from "../accounts";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";

/**
 * Customer tracking (Customer PRD): dispatchers issue and revoke links under /dispatch/tasks/:id,
 * and customers read their order under /track/:token with no account. The token is the only key,
 * so every customer answer comes from trackingView and is never cached.
 */
export function registerTrackRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  /** Service errors carry an HTTP status; anything else is a bug and stays a 500. */
  const service = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 400 || status === 404 || status === 409 || status === 410 || status === 429) throw new HTTPException(status, { message: (err as Error).message });
      throw err;
    }
  };

  /* ----- dispatcher side ----- */

  const dispatcherOf = async (c: Ctx) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    if (!(await activeModules(db, orgId)).includes("dispatch")) throw new HTTPException(404, { message: "Crumb Dispatch isn't switched on for this organization" });
    const taskId = c.req.param("taskId")!;
    const branchId = await service(() => taskBranchId(db, orgId, taskId));
    demand(p, "dispatch.assign", await branchTarget(db, p, branchId));
    return { p, orgId, taskId, branchId };
  };

  /** A new link to send the customer (WhatsApp, SMS). Shown once; earlier links keep working. */
  app.post("/dispatch/tasks/:taskId/tracking-links", async (c) => {
    const { p, orgId, taskId, branchId } = await dispatcherOf(c);
    if (!deps.trackBaseUrl) throw new HTTPException(503, { message: "Customer tracking isn't set up here" });
    const { token, expiresAt } = await service(() => issueTrackingLink(db, orgId, taskId, p.user.id));
    await audit(db, { ...actorOf(p), action: "dispatch.tracking_link.issue", entity: "delivery_task", entityId: taskId, branchId, after: { expiresAt } });
    return c.json({ url: `${deps.trackBaseUrl.replace(/\/$/, "")}/t/${token}`, expiresAt }, 201);
  });

  app.post("/dispatch/tasks/:taskId/tracking-links/revoke", async (c) => {
    const { p, orgId, taskId, branchId } = await dispatcherOf(c);
    const revoked = await revokeTrackingLinks(db, orgId, taskId);
    await audit(db, { ...actorOf(p), action: "dispatch.tracking_link.revoke", entity: "delivery_task", entityId: taskId, branchId, after: { revoked } });
    return c.json({ revoked });
  });

  /**
   * A dispatcher asks for a delivery PIN on an open order, or waives it when the customer can't find
   * theirs (Customer PRD sections 80 and 85). Waiving needs a reason. Needs dispatch.assign; audited.
   */
  app.post("/dispatch/tasks/:taskId/pin", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    const taskId = c.req.param("taskId");
    const b = await c.req.json<{ action?: unknown; reason?: unknown }>().catch(() => ({}) as { action?: unknown; reason?: unknown });
    if (b.action !== "REQUIRE" && b.action !== "WAIVE") throw new HTTPException(400, { message: "action must be REQUIRE or WAIVE" });
    const branchId = await service(() => taskBranchId(db, orgId, taskId));
    demand(p, "dispatch.assign", await branchTarget(db, p, branchId));
    const reason = typeof b.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 500) : undefined;
    if (b.action === "WAIVE" && !reason) throw new HTTPException(400, { message: "Say why the PIN is being skipped" });
    const { before, after } = await service(() => pinAction(db, orgId, taskId, b.action as "REQUIRE" | "WAIVE"));
    noteBranches([branchId]);
    noteTasks([taskId]);
    await audit(db, { ...actorOf(p), action: `dispatch.pin.${b.action === "REQUIRE" ? "require" : "waive"}`, entity: "delivery_task", entityId: taskId, branchId, before, after: { ...after, reason: reason ?? null } });
    return c.json(after);
  });

  /** The branch's customer feedback from the last day, newest first. Needs dispatch.view. */
  app.get("/dispatch/branches/:branchId/feedback", async (c) => {
    const p = merchant(c);
    const branchId = c.req.param("branchId");
    demand(p, "dispatch.view", await branchTarget(db, p, branchId));
    return c.json(await branchFeedback(db, p.user.organizationId!, branchId, new Date(Date.now() - 86_400_000)));
  });

  app.get("/dispatch/branches/:branchId/location-updates", async (c) => {
    const p = merchant(c);
    const branchId = c.req.param("branchId");
    demand(p, "dispatch.view", await branchTarget(db, p, branchId));
    return c.json(await pendingLocationUpdates(db, p.user.organizationId!, branchId));
  });

  /**
   * A moved drop-off point waiting for a dispatcher (Customer PRD section 24). Approving makes it
   * the point the driver, the ETA and the optimizer use. Either way it's audited.
   */
  app.post("/dispatch/location-updates/:id/actions", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id < 1) throw new HTTPException(404, { message: "Location change not found" });
    const b = await c.req.json<{ action?: unknown; reason?: unknown }>().catch(() => ({}) as { action?: unknown; reason?: unknown });
    if (b.action !== "APPROVE" && b.action !== "REJECT") throw new HTTPException(400, { message: "action must be APPROVE or REJECT" });
    const { update, branchId } = await service(() => getLocationUpdate(db, orgId, id));
    demand(p, "dispatch.assign", await branchTarget(db, p, branchId));
    const reason = typeof b.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 500) : undefined;
    const after = await service(() => decideLocationUpdate(db, orgId, id, b.action === "APPROVE", p.user.id, reason));
    noteBranches([branchId]);
    noteTasks([update.deliveryTaskId]);
    await audit(db, { ...actorOf(p), action: `dispatch.location.${b.action === "APPROVE" ? "approve" : "reject"}`, entity: "delivery_task", entityId: update.deliveryTaskId, branchId, before: { lat: update.lat, lng: update.lng, metersMoved: update.metersMoved }, after: { state: after.state, reason: reason ?? null } });
    return c.json(after);
  });

  /* ----- customer side ----- */

  /** A customer's change reaches the dispatcher's console and their own page live. */
  app.use("/track/*", liveChanges(deps.live, undefined, customerPushAfter(db, deps.push)));

  const noStore = (c: Ctx) => {
    c.header("cache-control", "no-store");
    c.header("referrer-policy", "no-referrer");
  };

  app.get("/track/:token", async (c) => {
    noStore(c);
    const { task, tokenHash } = await service(() => taskForToken(db, c.req.param("token")));
    const view = await trackingView(db, task);
    // Reloads after a live "changed" aren't new opens.
    if (c.req.query("reload") !== "1") await noteOpened(db, tokenHash).catch((e) => console.error(`Counting a tracking open failed: ${(e as Error).message}`));
    return c.json(view);
  });

  /** The customer's corrected location (Share my location). Small moves apply; big ones wait for the dispatcher. */
  app.post("/track/:token/location", async (c) => {
    noStore(c);
    const { task } = await service(() => taskForToken(db, c.req.param("token")));
    const b = await c.req.json<{ lat?: unknown; lng?: unknown; accuracyM?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    const accuracyM = typeof b.accuracyM === "number" && Number.isFinite(b.accuracyM) && b.accuracyM >= 0 ? b.accuracyM : null;
    const point = { lat: b.lat, lng: b.lng };
    if (!validLatLng(point)) throw new HTTPException(400, { message: "Send a location (lat, lng)" });
    const outcome = await service(() => customerLocation(db, task, { ...point, accuracyM }));
    noteBranches([task.branchId]);
    noteTasks([task.id]);
    return c.json({ outcome, view: await trackingView(db, (await taskForToken(db, c.req.param("token"))).task) });
  });

  /**
   * The guest app asks to hear about this order: its push address (Expo) and, on iOS, its Live
   * Activity's push token. The tracking token is the key, as for everything here.
   */
  app.post("/track/:token/push", async (c) => {
    noStore(c);
    const { task } = await service(() => taskForToken(db, c.req.param("token")));
    const b = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!b || typeof b !== "object") throw new HTTPException(400, { message: "Send a JSON body" });
    return c.json(await service(() => registerCustomerPush(db, task, b)), 201);
  });

  app.put("/track/:token/instructions", async (c) => {
    noStore(c);
    const { task } = await service(() => taskForToken(db, c.req.param("token")));
    const b = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!b || typeof b !== "object") throw new HTTPException(400, { message: "Send a JSON body" });
    await service(() => customerInstructions(db, task, b));
    noteBranches([task.branchId]);
    noteTasks([task.id]);
    return c.json(await trackingView(db, (await taskForToken(db, c.req.param("token"))).task));
  });

  app.post("/track/:token/coming", async (c) => {
    noStore(c);
    const { task } = await service(() => taskForToken(db, c.req.param("token")));
    await service(() => customerComing(db, task));
    noteBranches([task.branchId]);
    noteTasks([task.id]);
    return c.json(await trackingView(db, (await taskForToken(db, c.req.param("token"))).task));
  });

  /** "How was your order?" (Customer PRD sections 47 to 51): once per delivered order, handed to Crumb Care. */
  app.post("/track/:token/feedback", async (c) => {
    noStore(c);
    const { task } = await service(() => taskForToken(db, c.req.param("token")));
    const b = await c.req.json<{ rating?: unknown; reasons?: unknown; comment?: unknown }>().catch(() => ({}));
    await service(() => customerFeedback(db, task, b));
    noteBranches([task.branchId]);
    noteTasks([task.id]);
    return c.json(await trackingView(db, task));
  });

  /**
   * The order's live updates over a WebSocket: only { type: "changed" }, after which the page
   * reloads its view. Sockets close after an hour (code 4001) so the link is checked again.
   */
  app.get("/track/:token/live", async (c) => {
    const { task } = await service(() => taskForToken(db, c.req.param("token")));
    if (c.req.header("upgrade")?.toLowerCase() !== "websocket") throw new HTTPException(426, { message: "Open this as a WebSocket" });
    if (!deps.live) throw new HTTPException(503, { message: "Live updates aren't set up here" });
    return deps.live.connect(`track:${task.id}`, c.req.raw);
  });
}
