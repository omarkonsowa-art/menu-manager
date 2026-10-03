import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, desc, eq, gte, inArray, like, lt, or, type SQL } from "drizzle-orm";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { canAnywhere } from "../auth/access";
import { actorOf, merchant, platform, type ApiDeps, type AppEnv, type Ctx } from "../env";

const { auditLog, users, branches } = schema;

const MAX = 500;

/** Filters shared by the restaurant and platform views. All optional. */
function filtersFrom(c: Ctx): SQL[] {
  const q = c.req.query();
  const out: SQL[] = [];
  if (q.brandId) out.push(eq(auditLog.brandId, q.brandId));
  if (q.branchId) out.push(eq(auditLog.branchId, q.branchId));
  if (q.actor) out.push(eq(auditLog.actor, q.actor));
  // "approval" matches approval.request, approval.approve and so on.
  if (q.action) out.push(or(eq(auditLog.action, q.action), like(auditLog.action, `${q.action.replace(/[%_\\]/g, "")}.%`))!);
  if (q.entity) out.push(eq(auditLog.entity, q.entity));
  if (q.entityId) out.push(eq(auditLog.entityId, q.entityId));
  const date = (v: string, name: string) => {
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new HTTPException(400, { message: `${name} must be a date` });
    return d;
  };
  if (q.from) out.push(gte(auditLog.createdAt, date(q.from, "from")));
  if (q.to) out.push(lt(auditLog.createdAt, date(q.to, "to")));
  // Paging: pass the createdAt of the last entry you have to get older ones.
  if (q.before) out.push(lt(auditLog.createdAt, date(q.before, "before")));
  return out;
}

const limitFrom = (c: Ctx) => Math.min(Math.max(Number(c.req.query("limit")) || 100, 1), MAX);

const csvCell = (v: unknown) => {
  const s = v == null ? "" : typeof v === "string" ? v : v instanceof Date ? v.toISOString() : JSON.stringify(v);
  // Quote everything, and stop spreadsheet apps from running cell text as a formula.
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

type Row = Awaited<ReturnType<typeof load>>[number];

async function load(db: ApiDeps["db"], where: SQL | undefined, limit: number) {
  return db
    .select({ entry: auditLog, actorName: users.name, actorEmail: users.email })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actor))
    .where(where)
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(limit);
}

const shape = (r: Row) => ({ ...r.entry, actorName: r.actorName ?? (r.entry.actorKind === "system" ? r.entry.actor : null), actorEmail: r.actorEmail });

function respond(c: Ctx, rows: Row[]) {
  if (c.req.query("format") !== "csv") return c.json(rows.map(shape));
  const head = ["time", "actor", "actorEmail", "actorKind", "organizationId", "brandId", "branchId", "action", "entity", "entityId", "before", "after"];
  const lines = rows.map(shape).map((r) => [r.createdAt, r.actorName ?? r.actor, r.actorEmail, r.actorKind, r.organizationId, r.brandId, r.branchId, r.action, r.entity, r.entityId, r.before, r.after].map(csvCell).join(","));
  return c.body([head.join(","), ...lines].join("\n"), 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="audit-log.csv"' });
}

/**
 * Reading the audit log (permissions plan, section 6). People with audit.view see the entries of
 * the scopes it covers: organization-wide holders see everything in the organization, brand
 * holders their brands and those brands' branches, branch holders their branches. Exports are
 * themselves logged.
 */
export function registerAuditRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  app.get("/audit", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    // Support may read the log on screen, but not take a bulk copy of it.
    if (p.support && c.req.query("format") === "csv") throw new HTTPException(403, { message: "Support access can't export the audit log" });
    if (!canAnywhere(p, "audit.view")) throw new HTTPException(403, { message: "You don't have permission for this (audit.view)" });
    const held = p.grants.filter((g) => g.capabilities.includes("audit.view"));
    const scope: SQL[] = [eq(auditLog.organizationId, orgId)];
    if (!held.some((g) => g.scopeType === "organization")) {
      const brandIds = held.filter((g) => g.scopeType === "brand").map((g) => g.scopeId);
      const branchIds = held.filter((g) => g.scopeType === "branch").map((g) => g.scopeId);
      // Branches of the brands held, so entries recorded against a branch are included too.
      const brandBranches = brandIds.length ? (await db.select({ id: branches.id }).from(branches).where(inArray(branches.brandId, brandIds))).map((b) => b.id) : [];
      const allBranches = [...new Set([...branchIds, ...brandBranches])];
      const parts = [...(brandIds.length ? [inArray(auditLog.brandId, brandIds)] : []), ...(allBranches.length ? [inArray(auditLog.branchId, allBranches)] : [])];
      scope.push(or(...parts)!);
    }
    const rows = await load(db, and(...scope, ...filtersFrom(c)), limitFrom(c));
    if (c.req.query("format") === "csv") await audit(db, { ...actorOf(p), action: "audit.export", entity: "organization", entityId: orgId, after: { filters: c.req.query(), rows: rows.length } });
    return respond(c, rows);
  });

  /** Platform console view across every organization. ?organizationId narrows it; platform-only entries have none. */
  app.get("/platform/audit", async (c) => {
    const p = platform(c);
    const orgId = c.req.query("organizationId");
    const rows = await load(db, and(...(orgId ? [eq(auditLog.organizationId, orgId)] : []), ...filtersFrom(c)), limitFrom(c));
    if (c.req.query("format") === "csv") await audit(db, { ...actorOf(p), organizationId: orgId ?? null, action: "audit.export", entity: "platform", entityId: orgId ?? "all", after: { filters: c.req.query(), rows: rows.length } });
    return respond(c, rows);
  });
}
