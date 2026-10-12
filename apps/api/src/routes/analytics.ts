import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { asc, eq, inArray } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { analyticsReadRoutes, ensureAnalyticsSchema, refreshToday, type Scope } from "@menu/analytics-server";
import { brandTarget, branchTarget, can, type Principal } from "../auth/access";
import type { ApiDeps, AppEnv, Ctx } from "../env";

const { organizations, brands, branches, products, categories, promotions } = schema;

/** In support mode even the super admin sees only what the support grant covers. */
const isSuperAdmin = (p: Principal | null) => p?.user.kind === "platform" && p.user.platformRole === "super_admin" && !p.support;

/** The signed-in person who may read analytics at all: a restaurant person, support under a grant, or the super admin. */
function reader(c: Ctx): Principal {
  const p = c.get("principal");
  if (!p) throw new HTTPException(401, { message: "Sign in first" });
  if (p.user.kind === "platform" && !isSuperAdmin(p) && !p.support) throw new HTTPException(403, { message: "Only a super admin can see restaurant analytics" });
  return p;
}

/**
 * Who may read which analytics scope. The super admin reads everything (totals and drill-down, never
 * menus); restaurant people need `analytics.view` on the branch or brand. Ids from another
 * organization answer "not found".
 */
export async function authorizeAnalytics(db: Db, p: Principal, scope: Scope): Promise<boolean> {
  if (isSuperAdmin(p)) return true;
  if (p.user.kind !== "merchant" && !p.support) return false;
  if ("all" in scope) return false;
  const t = "branchId" in scope ? await branchTarget(db, p, scope.branchId) : await brandTarget(db, p, scope.brandId);
  return can(p, "analytics.view", t);
}

/**
 * Analytics for the dashboard, mounted at /api/analytics:
 *   GET /places                 brands and branches the person can see analytics for, with names
 *   GET /labels?brandId=        dish, section and promotion names of one brand, to label the figures
 *   POST /refresh               rebuild today's figures when they are more than a couple of minutes old
 *   GET /branches/:id/…, /brands/:id/…, /platform/…   the read API from @menu/analytics-server
 */
export function registerAnalyticsRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;
  // The analytics tables live outside the catalog migrations; create them on first use.
  let ready: Promise<void> | null = null;
  app.use("/analytics/*", async (c, next) => {
    reader(c);
    ready ??= ensureAnalyticsSchema(db).catch((e) => {
      ready = null;
      throw e;
    });
    await ready;
    await next();
  });

  app.get("/analytics/places", async (c) => {
    const p = reader(c);
    const superAdmin = isSuperAdmin(p);
    const orgRows = superAdmin
      ? await db.select().from(organizations).orderBy(asc(organizations.createdAt))
      : await db.select().from(organizations).where(eq(organizations.id, p.user.organizationId!));
    const brandRows = orgRows.length
      ? await db.select().from(brands).where(inArray(brands.organizationId, orgRows.map((o) => o.id))).orderBy(asc(brands.createdAt))
      : [];
    const branchRows = brandRows.length
      ? await db.select().from(branches).where(inArray(branches.brandId, brandRows.map((b) => b.id))).orderBy(asc(branches.createdAt))
      : [];
    const out = [];
    for (const b of brandRows) {
      const t = { orgId: b.organizationId, brandId: b.id };
      const wholeBrand = superAdmin || can(p, "analytics.view", t);
      const visible = branchRows.filter((x) => x.brandId === b.id && (wholeBrand || can(p, "analytics.view", { ...t, branchId: x.id })));
      if (!wholeBrand && !visible.length) continue;
      out.push({
        id: b.id,
        organizationId: b.organizationId,
        organizationName: orgRows.find((o) => o.id === b.organizationId)?.name ?? "",
        nameEn: b.nameEn,
        nameAr: b.nameAr,
        wholeBrand,
        branches: visible.map((x) => ({ id: x.id, nameEn: x.nameEn, nameAr: x.nameAr })),
      });
    }
    return c.json({ superAdmin, canExport: superAdmin || p.grants.some((g) => g.capabilities.includes("analytics.export")), brands: out });
  });

  app.get("/analytics/labels", async (c) => {
    const p = reader(c);
    const brandId = c.req.query("brandId") ?? "";
    const [brand] = await db.select().from(brands).where(eq(brands.id, brandId));
    if (!brand) throw new HTTPException(404, { message: "Brand not found" });
    if (!isSuperAdmin(p)) {
      const t = { orgId: brand.organizationId, brandId };
      if (p.user.organizationId !== brand.organizationId) throw new HTTPException(404, { message: "Brand not found" });
      const branchIds = (await db.select({ id: branches.id }).from(branches).where(eq(branches.brandId, brandId))).map((b) => b.id);
      if (!can(p, "analytics.view", t) && !branchIds.some((id) => can(p, "analytics.view", { ...t, branchId: id }))) {
        throw new HTTPException(404, { message: "Brand not found" });
      }
    }
    const dishRows = await db.select({ id: products.id, nameEn: products.nameEn, nameAr: products.nameAr }).from(products).where(eq(products.brandId, brandId));
    const sectionRows = await db.select({ id: categories.id, nameEn: categories.nameEn, nameAr: categories.nameAr }).from(categories).where(eq(categories.brandId, brandId));
    const promotionRows = await db.select({ id: promotions.id, nameEn: promotions.nameEn, nameAr: promotions.nameAr }).from(promotions).where(eq(promotions.brandId, brandId));
    return c.json({ products: dishRows, categories: sectionRows, promotions: promotionRows });
  });

  // Rebuilds every branch's today (cheap, and the hourly job does the same); the read routes still
  // check who may see which figures.
  app.post("/analytics/refresh", async (c) => c.json(await refreshToday(db)));

  app.route(
    "/analytics",
    analyticsReadRoutes(db, (c, scope) => authorizeAnalytics(db, reader(c as unknown as Ctx), scope)),
  );
}
