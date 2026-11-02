import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, eq, ne } from "drizzle-orm";
import { straightLineMaps, validLatLng } from "@crumb/dispatch";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { branchTarget, demand } from "../auth/access";
import { newId } from "../ids";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";

const { branches, coreLocations, coreBranchLocations } = schema;
const bad = (message: string) => new HTTPException(400, { message });

/**
 * Where a branch is: its address and the point on the map that orders are picked up from (Core
 * locations). Crumb Dispatch reads it for its map, travel times, recommendations, the driver's
 * pickup stop and customer tracking. Set by whoever manages the branch, on the Branches page.
 * Branches at the same site can share one location; moving it moves them all.
 */
export function registerBranchLocationRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;
  const maps = deps.maps ?? { provider: straightLineMaps, browserKey: null };

  const onBranch = async (c: Ctx) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId")!);
    demand(p, "branch.manage", t);
    return { p, t };
  };

  const current = async (branchId: string) => {
    const [row] = await db
      .select({ id: coreLocations.id, address: coreLocations.address, lat: coreLocations.lat, lng: coreLocations.lng })
      .from(coreBranchLocations)
      .innerJoin(coreLocations, eq(coreLocations.id, coreBranchLocations.locationId))
      .where(eq(coreBranchLocations.branchId, branchId));
    if (!row) return null;
    const others = await db
      .select({ id: coreBranchLocations.branchId })
      .from(coreBranchLocations)
      .where(and(eq(coreBranchLocations.locationId, row.id), ne(coreBranchLocations.branchId, branchId)));
    return { ...row, sharedWith: others.length };
  };

  /** The branch's address and pin, and the map key for drawing the pin (null without Mapbox). */
  app.get("/branches/:branchId/location", async (c) => {
    const { t } = await onBranch(c);
    const loc = await current(t.branchId);
    return c.json({ address: loc?.address ?? null, lat: loc?.lat ?? null, lng: loc?.lng ?? null, sharedWith: loc?.sharedWith ?? 0, mapKey: maps.browserKey });
  });

  /** Pin the branch: { address, lat, lng }. The first save creates its Core location. */
  app.put("/branches/:branchId/location", async (c) => {
    const { p, t } = await onBranch(c);
    const b = await c.req.json<{ address?: unknown; lat?: unknown; lng?: unknown }>().catch(() => null);
    if (!b || typeof b !== "object") throw bad("Send a JSON body");
    const point = { lat: b.lat, lng: b.lng };
    if (typeof point.lat !== "number" || typeof point.lng !== "number" || !validLatLng(point)) throw bad("lat and lng must be a point on the map");
    if (b.address !== undefined && b.address !== null && typeof b.address !== "string") throw bad("address must be text");
    const address = (b.address as string | null | undefined)?.trim().slice(0, 300) || null;

    const before = await current(t.branchId);
    if (before) {
      await db.update(coreLocations).set({ address, ...point }).where(eq(coreLocations.id, before.id));
    } else {
      const [branch] = await db.select({ nameEn: branches.nameEn, nameAr: branches.nameAr, timezone: branches.timezone }).from(branches).where(eq(branches.id, t.branchId));
      const id = newId("loc");
      await db.insert(coreLocations).values({ id, organizationId: t.orgId, nameEn: branch!.nameEn, nameAr: branch!.nameAr, address, ...point, timezone: branch!.timezone });
      // Two first saves at once: the one that links second drops its new location and moves the winner's.
      const linked = await db.insert(coreBranchLocations).values({ branchId: t.branchId, locationId: id }).onConflictDoNothing().returning();
      if (!linked.length) {
        await db.delete(coreLocations).where(eq(coreLocations.id, id));
        const [won] = await db.select({ id: coreBranchLocations.locationId }).from(coreBranchLocations).where(eq(coreBranchLocations.branchId, t.branchId));
        await db.update(coreLocations).set({ address, ...point }).where(eq(coreLocations.id, won!.id));
      }
    }
    const after = { address, ...point };
    await audit(db, { ...actorOf(p), action: "update", entity: "branch_location", entityId: t.branchId, before: before ? { address: before.address, lat: before.lat, lng: before.lng } : null, after });
    return c.json({ ...after, sharedWith: before?.sharedWith ?? 0 });
  });

  /** Address search for the form: a typed address to a suggested pin (null when nothing matches or no maps key). */
  app.post("/branches/:branchId/location/search", async (c) => {
    await onBranch(c);
    const b = await c.req.json<{ address?: unknown; language?: unknown }>().catch(() => null);
    const address = typeof b?.address === "string" ? b.address.trim().slice(0, 300) : "";
    if (!address) throw bad("address is required");
    const language = typeof b?.language === "string" && /^[a-z]{2}$/.test(b.language) ? b.language : undefined;
    return c.json({ result: await maps.provider.geocode(address, { language }) });
  });
}
