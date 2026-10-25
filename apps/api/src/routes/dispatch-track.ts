import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { audit } from "../audit";
import { branchTarget, demand } from "../auth/access";
import { taskBranchId } from "../dispatch";
import { issueTrackingLink, noteOpened, revokeTrackingLinks, taskForToken, trackingView } from "../dispatch-track";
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
      if (status === 400 || status === 404 || status === 409 || status === 410) throw new HTTPException(status, { message: (err as Error).message });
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

  /* ----- customer side ----- */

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
