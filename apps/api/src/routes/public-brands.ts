import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { haversineMeters, validLatLng, type LatLng } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";
import { branchPoints } from "../dispatch-recommend";
import { branchHasZones, quoteDelivery } from "../dispatch-zones";
import { ONLINE_ORDERING_SETTING } from "../online-orders";
import type { ApiDeps, AppEnv } from "../env";

const { brands, branches, organizations, qrCodes, coreSettings } = schema;

export interface PublicBranch {
  id: string;
  name: { en: string; ar: string };
  /** The branch's door code: the app reads /m/:token/menu.json and orders with it, like the web menu. */
  token: string;
  phone: string | null;
  whatsapp: string | null;
  hours: { en: string | null; ar: string | null };
  /** The branch pin, when it has one (for "nearest branch" and the map). */
  location: LatLng | null;
  /** Whether the branch has delivery zones. False: it delivers anywhere for free (zonesQuoter). */
  zones: boolean;
}

/** Which branch delivers to a pin, and for how much. Only sent when the app passes lat and lng. */
export interface PublicDeliveryMatch {
  deliverable: boolean;
  branchId: string | null;
  zone: { id: string; nameEn: string; nameAr: string } | null;
  /** Minor units. */
  deliveryFee: number | null;
  minOrder: number | null;
  freeOver: number | null;
  distanceM: number | null;
}

/** The brand's branches that take online orders now: ordering switched on and a whole-branch code. */
async function orderingBranches(db: Db, organizationId: string, brandId: string): Promise<PublicBranch[]> {
  const rows = await db.select().from(branches).where(eq(branches.brandId, brandId)).orderBy(asc(branches.createdAt), asc(branches.id));
  if (!rows.length) return [];
  const ids = rows.map((b) => b.id);
  const on = new Set(
    (
      await db
        .select({ scopeId: coreSettings.scopeId, value: coreSettings.value })
        .from(coreSettings)
        .where(and(eq(coreSettings.organizationId, organizationId), eq(coreSettings.key, ONLINE_ORDERING_SETTING), eq(coreSettings.level, "branch"), inArray(coreSettings.scopeId, ids)))
    )
      .filter((r) => r.value === true)
      .map((r) => r.scopeId),
  );
  const open = rows.filter((b) => on.has(b.id));
  if (!open.length) return [];
  // The oldest active whole-branch code, as the brand QR's branch picker uses (table codes are dine-in).
  const codes = await db
    .select({ token: qrCodes.token, branchId: qrCodes.branchId })
    .from(qrCodes)
    .where(and(inArray(qrCodes.branchId, open.map((b) => b.id)), eq(qrCodes.active, true), isNull(qrCodes.table)))
    .orderBy(asc(qrCodes.createdAt), asc(qrCodes.token));
  const pins = await branchPoints(db, open.map((b) => b.id));
  const out: PublicBranch[] = [];
  for (const b of open) {
    const code = codes.find((q) => q.branchId === b.id);
    if (!code) continue;
    out.push({
      id: b.id,
      name: { en: b.nameEn, ar: b.nameAr },
      token: code.token,
      phone: b.phone,
      whatsapp: b.whatsapp,
      hours: { en: b.hoursEn, ar: b.hoursAr },
      location: pins.get(b.id) ?? null,
      zones: await branchHasZones(db, organizationId, b.id),
    });
  }
  return out;
}

/**
 * The branch for a pin. Branches with zones are matched by their zones (nearest covering branch). When
 * none of them has zones, every branch delivers for free, so the nearest pinned branch is chosen (or the
 * only branch); with several unpinned branches the guest picks.
 */
async function matchBranch(db: Db, organizationId: string, list: PublicBranch[], point: LatLng): Promise<PublicDeliveryMatch> {
  const zoned = list.filter((b) => b.zones);
  if (zoned.length) {
    const q = await quoteDelivery(db, organizationId, { branchIds: zoned.map((b) => b.id), point });
    return { deliverable: q.deliverable, branchId: q.branchId, zone: q.zone, deliveryFee: q.deliveryFee, minOrder: q.minOrder, freeOver: q.freeOver, distanceM: q.distanceM };
  }
  const free = (branchId: string | null, distanceM: number | null): PublicDeliveryMatch => ({ deliverable: list.length > 0, branchId, zone: null, deliveryFee: list.length ? 0 : null, minOrder: null, freeOver: null, distanceM });
  const pinned = list.filter((b) => b.location).map((b) => ({ id: b.id, d: Math.round(haversineMeters(b.location!, point)) }));
  pinned.sort((a, b) => a.d - b.d);
  if (pinned[0]) return free(pinned[0].id, pinned[0].d);
  return free(list.length === 1 ? list[0]!.id : null, null);
}

const coordinate = (v: string | undefined) => (v != null && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/**
 * GET /api/public/brands/:slug/branches[?lat=&lng=]: the branches guests can order from, for the store
 * apps (first open: choose or find a branch). No account; the brand slug is public anyway. Each branch
 * carries its menu token, so the rest of the app uses the same public menu and order endpoints as the web.
 */
export function registerPublicBrandRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  app.get("/public/brands/:slug/branches", async (c) => {
    const slug = c.req.param("slug");
    if (!/^[a-z0-9-]{1,64}$/.test(slug)) throw new HTTPException(404, { message: "Brand not found" });
    const [brand] = await db
      .select({ id: brands.id, organizationId: brands.organizationId, slug: brands.slug, nameEn: brands.nameEn, nameAr: brands.nameAr, currency: brands.currency, defaultLocale: brands.defaultLocale, status: organizations.status })
      .from(brands)
      .innerJoin(organizations, eq(organizations.id, brands.organizationId))
      // Case-insensitive, like sign-in: a brand saved as "Mabroom" still answers to "mabroom".
      .where(sql`lower(${brands.slug}) = ${slug}`);
    if (!brand || brand.status !== "active") throw new HTTPException(404, { message: "Brand not found" });

    const latQ = c.req.query("lat");
    const lngQ = c.req.query("lng");
    const asked = latQ !== undefined || lngQ !== undefined;
    const point = { lat: coordinate(latQ) ?? NaN, lng: coordinate(lngQ) ?? NaN };
    if (asked && !validLatLng(point)) throw new HTTPException(400, { message: "Send lat and lng as numbers" });

    const list = await orderingBranches(db, brand.organizationId, brand.id);
    // The list changes only when staff switch ordering or edit branches; a pin answer is the guest's own.
    c.header("Cache-Control", asked ? "no-store" : "public, max-age=60");
    return c.json({
      brand: { slug: brand.slug, name: { en: brand.nameEn, ar: brand.nameAr }, currency: brand.currency, defaultLocale: brand.defaultLocale },
      branches: list,
      ...(asked ? { delivery: await matchBranch(db, brand.organizationId, list, point) } : {}),
    });
  });
}
