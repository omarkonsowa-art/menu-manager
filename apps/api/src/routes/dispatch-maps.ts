import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { straightLineMaps, validLatLng, type LatLng, type Vehicle } from "@crumb/dispatch";
import { eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { branchTarget, can, demand } from "../auth/access";
import { branchMap } from "../dispatch-map";
import { MAX_MATRIX_ELEMENTS } from "../dispatch-maps";
import { merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";

const VEHICLES: readonly Vehicle[] = ["motorbike", "car", "bicycle", "on_foot"];

/**
 * The map and travel times for the Dispatcher Console. Registered after registerDispatchRoutes, so
 * its module gate applies. Calls the maps provider bills need dispatch.assign; the map setup needs only
 * dispatch.view. Staff who take phone orders (orders.take) also get the map setup and address search,
 * to pin a customer's address. Without a maps key every answer is a straight-line estimate.
 */
export function registerDispatchMapRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const maps = deps.maps ?? { provider: straightLineMaps, browserKey: null };

  const onBranch = async (c: Ctx, cap: "dispatch.view" | "dispatch.assign") => {
    const p = merchant(c);
    demand(p, cap, await branchTarget(deps.db, p, c.req.param("branchId")!));
  };

  const body = async <T>(c: Ctx): Promise<Partial<T>> => {
    const b = await c.req.json<Partial<T>>().catch(() => null);
    if (!b || typeof b !== "object") throw new HTTPException(400, { message: "Send a JSON body" });
    return b;
  };

  /** Either right on the route's branch: the dispatch one, or orders.take for staff pinning an order's address. */
  const onBranchOrTaking = async (c: Ctx, cap: "dispatch.view" | "dispatch.assign") => {
    const p = merchant(c);
    const target = await branchTarget(deps.db, p, c.req.param("branchId")!);
    if (!can(p, cap, target) && !can(p, "orders.take", target)) throw new HTTPException(403, { message: `You don't have permission for this (${cap} or orders.take)` });
  };

  const points = (v: unknown, what: string): LatLng[] => {
    if (!Array.isArray(v) || !v.length || !v.every(validLatLng)) throw new HTTPException(400, { message: `${what} must be a list of { lat, lng }` });
    return v.map((p: LatLng) => ({ lat: p.lat, lng: p.lng }));
  };

  const vehicleOf = (v: unknown): Vehicle => {
    if (v === undefined) return "motorbike";
    if (typeof v !== "string" || !VEHICLES.includes(v as Vehicle)) throw new HTTPException(400, { message: `vehicle must be one of ${VEHICLES.join(", ")}` });
    return v as Vehicle;
  };

  /** What the console needs to draw its map, with the branch's pin (null until it is pinned). */
  app.get("/dispatch/branches/:branchId/map", async (c) => {
    await onBranchOrTaking(c, "dispatch.view");
    const [home] = await deps.db
      .select({ lat: schema.coreLocations.lat, lng: schema.coreLocations.lng })
      .from(schema.coreBranchLocations)
      .innerJoin(schema.coreLocations, eq(schema.coreLocations.id, schema.coreBranchLocations.locationId))
      .where(eq(schema.coreBranchLocations.branchId, c.req.param("branchId")!));
    const branch = home?.lat != null && home.lng != null ? { lat: home.lat, lng: home.lng } : null;
    return c.json({ provider: maps.provider.name, browserKey: maps.browserKey, branch });
  });

  /** Branches, open orders' drop-off points and the runs carrying them, for the console's map. */
  app.get("/dispatch/branches/:branchId/map/points", async (c) => {
    await onBranch(c, "dispatch.view");
    return c.json(await branchMap(deps.db, merchant(c).user.organizationId!, c.req.param("branchId")!));
  });

  /** Travel times from each origin to each destination, with live traffic when asked for (Mapbox driving-traffic). */
  app.post("/dispatch/branches/:branchId/travel-times", async (c) => {
    await onBranch(c, "dispatch.assign");
    const b = await body<{ origins: LatLng[]; destinations: LatLng[]; vehicle: Vehicle }>(c);
    const origins = points(b.origins, "origins");
    const destinations = points(b.destinations, "destinations");
    if (origins.length * destinations.length > MAX_MATRIX_ELEMENTS) throw new HTTPException(400, { message: `Ask for at most ${MAX_MATRIX_ELEMENTS} origin and destination pairs at a time` });
    return c.json({ times: await maps.provider.travelMatrix(origins, destinations, vehicleOf(b.vehicle)) });
  });

  /** An address typed by a dispatcher (customer location correction, or a phone order's address) to a point on the map. */
  app.post("/dispatch/branches/:branchId/geocode", async (c) => {
    await onBranchOrTaking(c, "dispatch.assign");
    const b = await body<{ address: string; region: string; language: string }>(c);
    const address = typeof b.address === "string" ? b.address.trim().slice(0, 300) : "";
    if (!address) throw new HTTPException(400, { message: "address is required" });
    const opt = (v: unknown) => (typeof v === "string" && /^[a-z]{2}(-[A-Za-z]{2})?$/.test(v) ? v : undefined);
    return c.json({ result: await maps.provider.geocode(address, { region: opt(b.region), language: opt(b.language) }) });
  });
}
