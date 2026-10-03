import { Hono } from "hono";
import type { Db } from "@menu/db";
import { analyticsInternalRoutes, analyticsReadRoutes, type Authorize } from "@menu/analytics-server";

export interface AnalyticsServiceDeps {
  db: Db;
  /** Shared with the guest worker's queue consumer and the scheduler. */
  ingestToken: string;
  /**
   * Who may read which scope. Omit to leave the read API off: on Cloudflare the dashboard reads
   * analytics through the management API, which mounts the same routes behind sign-in.
   */
  authorize?: Authorize;
}

/**
 * Analytics service: ingest and rollups (internal, token-protected), plus the read API when
 * `authorize` is given (local development). On Cloudflare it is the Worker in ./worker.ts.
 */
export function createAnalyticsService({ db, ingestToken, authorize }: AnalyticsServiceDeps) {
  const app = new Hono();
  app.route("/internal", analyticsInternalRoutes(db, ingestToken));
  if (authorize) app.route("/analytics", analyticsReadRoutes(db, authorize));
  return app;
}
