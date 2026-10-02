import { Hono } from "hono";
import type { Db } from "@menu/db";
import { analyticsInternalRoutes, analyticsReadRoutes, type Authorize } from "@menu/analytics-server";

export interface AnalyticsServiceDeps {
  db: Db;
  /** Shared with the guest worker's queue consumer and the scheduler. */
  ingestToken: string;
  /** Who may read which scope. Until sign-in (PR #2) lands this service must stay private. */
  authorize: Authorize;
}

/**
 * Analytics service: ingest and rollups (internal, token-protected) plus the dashboard read API.
 * Runs on Node locally; on Cloudflare it is a Worker with a Postgres connection, a cron trigger
 * calling /internal/rollup every 5 minutes, and a service binding from the guest worker.
 */
export function createAnalyticsService({ db, ingestToken, authorize }: AnalyticsServiceDeps) {
  const app = new Hono();
  app.route("/internal", analyticsInternalRoutes(db, ingestToken));
  app.route("/analytics", analyticsReadRoutes(db, authorize));
  return app;
}
