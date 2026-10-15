import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { keys, type PickerEntry } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { audit } from "./audit";
import { brandTarget, demand } from "./auth/access";
import { newQrToken } from "./ids";
import { qrPdf, qrPng, qrSvg } from "./qr";
import { syncPlacesForBrand } from "./places";
import type { MenuStore } from "./store";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "./env";

const { brands, branches, qrCodes } = schema;

/**
 * Write (or remove) the brand QR's branch list in KV. Each branch is listed with its oldest active
 * whole-branch code (not a table code), so the picker opens the same link as the branch's door code.
 * Called when the setting changes, when codes or branch names change, and on every publish. Also
 * refreshes the organization's multi-brand codes that list one of the brand's branches.
 */
export async function syncPicker(db: Db, store: MenuStore, brandId: string) {
  // Multi-brand codes list branches the same way and change on the same events.
  await syncPlacesForBrand(db, store, brandId);
  const [brand] = await db.select({ on: brands.branchPicker, token: brands.pickerToken }).from(brands).where(eq(brands.id, brandId));
  if (!brand?.token) return;
  if (!brand.on) return void (await store.kv.delete(keys.picker(brand.token)));
  const rows = await db.select().from(branches).where(eq(branches.brandId, brandId)).orderBy(asc(branches.createdAt), asc(branches.id));
  const codes = rows.length
    ? await db
        .select()
        .from(qrCodes)
        .where(and(inArray(qrCodes.branchId, rows.map((b) => b.id)), eq(qrCodes.active, true), isNull(qrCodes.table)))
        .orderBy(asc(qrCodes.createdAt), asc(qrCodes.token))
    : [];
  const entry: PickerEntry = {
    brandId,
    branches: rows.flatMap((b) => {
      const code = codes.find((q) => q.branchId === b.id);
      return code ? [{ id: b.id, token: code.token, name: { en: b.nameEn, ar: b.nameAr } }] : [];
    }),
  };
  await store.kv.put(keys.picker(brand.token), JSON.stringify(entry));
}

/**
 * The brand QR code and its branch picker (PRD section 6): one printed code for the whole brand
 * (flyers, social posts) that opens a page where guests choose a branch. It is a restaurant
 * setting, off by default. Branch QR codes always open their own branch and never pass through it.
 */
export function registerPickerRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db, store, guestBaseUrl } = deps;
  const urlOf = (token: string) => `${guestBaseUrl}/b/${token}`;

  const load = async (brandId: string) => {
    const [brand] = await db.select().from(brands).where(eq(brands.id, brandId));
    return brand!;
  };
  const view = async (brand: typeof brands.$inferSelect) => {
    const raw = brand.pickerToken && brand.branchPicker ? await store.kv.get(keys.picker(brand.pickerToken)) : null;
    const listed = raw ? (JSON.parse(raw) as PickerEntry).branches : [];
    return { enabled: brand.branchPicker, url: brand.pickerToken ? urlOf(brand.pickerToken) : null, branches: listed.map((b) => ({ id: b.id, name: b.name })) };
  };

  app.get("/brands/:brandId/picker", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "catalog.view", t);
    return c.json(await view(await load(t.brandId!)));
  });

  /** Switch the branch picker on or off: { enabled }. Switching it back on keeps the same link, so printed brand codes work again. */
  app.patch("/brands/:brandId/picker", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "qr.manage", t);
    const body = await c.req.json<{ enabled?: unknown }>();
    if (typeof body.enabled !== "boolean") throw new HTTPException(400, { message: "enabled must be true or false" });
    const before = await load(t.brandId!);
    const set = { branchPicker: body.enabled, ...(body.enabled && !before.pickerToken ? { pickerToken: newQrToken() } : {}) };
    await db.update(brands).set(set).where(eq(brands.id, before.id));
    await syncPicker(db, store, before.id);
    await audit(db, { ...actorOf(p), action: "update", entity: "branch_picker", entityId: before.id, brandId: before.id, before: { branchPicker: before.branchPicker }, after: set });
    return c.json(await view(await load(before.id)));
  });

  /** The brand code as svg, png or pdf, like a branch code. */
  app.get("/brands/:brandId/picker/:file{code\\.(svg|png|pdf)}", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "catalog.view", t);
    const brand = await load(t.brandId!);
    if (!brand.pickerToken) throw new HTTPException(404, { message: "Switch the branch picker on to get a brand QR code" });
    const url = urlOf(brand.pickerToken);
    const ext = c.req.param("file").split(".")[1]!;
    const headers = (type: string) => ({ "content-type": type, "content-disposition": `inline; filename="menu-qr-${brand.slug}.${ext}"`, "cache-control": "private, max-age=0" });
    if (ext === "svg") return c.body(qrSvg(url, c.req.query("caption") ? { caption: brand.nameEn } : {}), 200, headers("image/svg+xml"));
    if (ext === "png") return c.body((await qrPng(url, Math.min(Math.max(Number(c.req.query("scale")) || 8, 4), 40))) as unknown as ArrayBuffer, 200, headers("image/png"));
    return c.body(qrPdf([{ url, title: "Menu", subtitle: `${brand.nameEn} · all branches` }]) as unknown as ArrayBuffer, 200, headers("application/pdf"));
  });
}
