import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { keys, type PlaceEntry } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { audit } from "./audit";
import { branchTarget, demand, reaches, type Principal } from "./auth/access";
import { newQrToken } from "./ids";
import { syncPicker } from "./picker";
import { qrPdf, qrPng, qrSvg } from "./qr";
import type { MenuStore } from "./store";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "./env";

const { brands, branches, qrCodes, placeCodes } = schema;

type PlaceRow = typeof placeCodes.$inferSelect;
const bad = (message: string) => new HTTPException(400, { message });

/**
 * Write (or remove) one multi-brand code's list in KV. Each branch is listed with its oldest active
 * whole-branch code, like the brand picker, so choosing a brand opens the same link as that
 * branch's door code. A branch with no such code is left out until it has one.
 */
export async function syncPlace(db: Db, store: MenuStore, place: PlaceRow) {
  if (!place.active) return void (await store.kv.delete(keys.place(place.token)));
  const ids = place.branchIds;
  const rows = ids.length ? await db.select().from(branches).where(inArray(branches.id, ids)) : [];
  const codes = ids.length
    ? await db.select().from(qrCodes).where(and(inArray(qrCodes.branchId, ids), eq(qrCodes.active, true), isNull(qrCodes.table))).orderBy(asc(qrCodes.createdAt), asc(qrCodes.token))
    : [];
  const entry: PlaceEntry = {
    orgId: place.organizationId,
    branches: ids.flatMap((id) => {
      const b = rows.find((r) => r.id === id);
      const code = codes.find((q) => q.branchId === id);
      return b && code ? [{ id, brandId: b.brandId, token: code.token, name: { en: b.nameEn, ar: b.nameAr } }] : [];
    }),
  };
  await store.kv.put(keys.place(place.token), JSON.stringify(entry));
}

/** Re-write every multi-brand code that lists a branch of this brand (codes, names or a publish changed). */
export async function syncPlacesForBrand(db: Db, store: MenuStore, brandId: string) {
  const [brand] = await db.select({ orgId: brands.organizationId }).from(brands).where(eq(brands.id, brandId));
  if (!brand) return;
  const places = await db.select().from(placeCodes).where(eq(placeCodes.organizationId, brand.orgId));
  if (!places.length) return;
  const own = new Set((await db.select({ id: branches.id }).from(branches).where(eq(branches.brandId, brandId))).map((b) => b.id));
  for (const place of places) if (place.branchIds.some((id) => own.has(id))) await syncPlace(db, store, place);
}

/**
 * Multi-brand QR codes: for an organization that runs several brands at one location, one printed
 * code that opens a page where guests choose a brand (by its logo), then that brand's branch menu.
 * Optional; an organization has none until someone makes one. Branch and table codes never pass
 * through it. Managing one needs QR rights on every branch it lists.
 */
export function registerPlaceRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db, store, guestBaseUrl } = deps;
  const urlOf = (token: string) => `${guestBaseUrl}/p/${token}`;

  const branchesOf = async (ids: string[]) =>
    ids.length
      ? await db
          .select({ id: branches.id, brandId: branches.brandId, nameEn: branches.nameEn, nameAr: branches.nameAr, brandEn: brands.nameEn, brandAr: brands.nameAr, orgId: brands.organizationId })
          .from(branches)
          .innerJoin(brands, eq(brands.id, branches.brandId))
          .where(inArray(branches.id, ids))
      : [];

  /**
   * Whether guests see each branch on the brand chooser right now, and if not, why: its menu was
   * never published (or is offline), or it has no whole-branch code to open. The guest page simply
   * leaves such a brand out, so the dashboard has to say it.
   */
  const shownOn = async (ids: string[]) => {
    const doors = new Set(
      ids.length ? (await db.select({ id: qrCodes.branchId }).from(qrCodes).where(and(inArray(qrCodes.branchId, ids), eq(qrCodes.active, true), isNull(qrCodes.table)))).map((q) => q.id) : [],
    );
    const live = await Promise.all(ids.map(async (id) => [id, (await store.kv.get(keys.live(id))) !== null] as const));
    return new Map(live.map(([id, published]) => [id, !published ? ("not-published" as const) : !doors.has(id) ? ("no-branch-code" as const) : null]));
  };

  const view = async (place: PlaceRow) => {
    const rows = await branchesOf(place.branchIds);
    const hidden = await shownOn(place.branchIds);
    return {
      token: place.token,
      label: place.label,
      active: place.active,
      url: urlOf(place.token),
      createdAt: place.createdAt,
      branches: place.branchIds.flatMap((id) => {
        const b = rows.find((r) => r.id === id);
        return b ? [{ id, brandId: b.brandId, name: { en: b.nameEn, ar: b.nameAr }, brand: { en: b.brandEn, ar: b.brandAr }, hiddenBecause: hidden.get(id) ?? null }] : [];
      }),
    };
  };

  /** Whether the person reaches every branch the code lists (only then is it theirs to see). */
  const seesAll = async (p: Principal, place: PlaceRow) => {
    const rows = await branchesOf(place.branchIds);
    return rows.every((b) => reaches(p, { orgId: b.orgId, brandId: b.brandId, branchId: b.id }));
  };

  const load = async (p: Principal, token: string) => {
    const [place] = await db.select().from(placeCodes).where(eq(placeCodes.token, token));
    if (!place || place.organizationId !== p.user.organizationId || !(await seesAll(p, place))) throw new HTTPException(404, { message: "Multi-brand QR code not found" });
    return place;
  };

  /** Checks a branch list: 2 to 12 branches of this organization, one per brand, each one the person manages QR codes for. */
  const checkBranches = async (p: Principal, v: unknown) => {
    if (!Array.isArray(v) || v.length < 2 || v.length > 12 || v.some((x) => typeof x !== "string")) throw bad("branchIds must list 2 to 12 branches");
    const ids = [...new Set(v as string[])];
    const brandsSeen = new Set<string>();
    for (const id of ids) {
      const t = await branchTarget(db, p, id);
      demand(p, "qr.manage", t);
      if (brandsSeen.has(t.brandId)) throw bad("Pick one branch per brand");
      brandsSeen.add(t.brandId);
    }
    if (ids.length < 2) throw bad("branchIds must list 2 to 12 branches");
    return ids;
  };

  /** A branch whose whole-branch code was switched off gets a new one, so the brand chooser can open it. */
  const ensureDoorCodes = async (ids: string[]) => {
    const have = new Set((await db.select({ id: qrCodes.branchId }).from(qrCodes).where(and(inArray(qrCodes.branchId, ids), eq(qrCodes.active, true), isNull(qrCodes.table)))).map((q) => q.id));
    for (const b of await db.select({ id: branches.id, brandId: branches.brandId }).from(branches).where(inArray(branches.id, ids))) {
      if (have.has(b.id)) continue;
      const token = newQrToken();
      await db.insert(qrCodes).values({ token, branchId: b.id, label: "Branch" });
      await store.kv.put(keys.qr(token), b.id);
      // The brand's own branch picker lists it again too.
      await syncPicker(db, store, b.brandId);
    }
  };

  const labelOf = (v: unknown) => {
    if (typeof v !== "string" || v.trim().length > 80) throw bad("label must be text, up to 80 characters");
    return v.trim();
  };

  app.get("/places", async (c) => {
    const p = merchant(c);
    const rows = await db.select().from(placeCodes).where(eq(placeCodes.organizationId, p.user.organizationId!)).orderBy(asc(placeCodes.createdAt), asc(placeCodes.token));
    const out = [];
    for (const place of rows) if (await seesAll(p, place)) out.push(await view(place));
    return c.json(out);
  });

  /** A new multi-brand code: { label?, branchIds } with one branch per brand, in the order guests see them. */
  app.post("/places", async (c) => {
    const p = merchant(c);
    const b = await c.req.json<{ label?: unknown; branchIds?: unknown }>();
    const branchIds = await checkBranches(p, b.branchIds);
    const label = b.label === undefined ? "" : labelOf(b.label);
    await ensureDoorCodes(branchIds);
    const [row] = await db.insert(placeCodes).values({ token: newQrToken(), organizationId: p.user.organizationId!, label, branchIds }).returning();
    await syncPlace(db, store, row!);
    await audit(db, { ...actorOf(p), action: "create", entity: "place_code", entityId: row!.token, brandId: null, branchId: null, after: { label, branchIds } });
    return c.json(await view(row!), 201);
  });

  /** Rename, change its brands, or switch it off (and back on, same printed link): { label?, branchIds?, active? }. */
  app.patch("/places/:token", async (c) => {
    const p = merchant(c);
    const before = await load(p, c.req.param("token"));
    for (const id of before.branchIds) {
      const t = await branchTarget(db, p, id).catch(() => null);
      if (t) demand(p, "qr.manage", t);
    }
    const b = await c.req.json<{ label?: unknown; branchIds?: unknown; active?: unknown }>();
    if (b.active !== undefined && typeof b.active !== "boolean") throw bad("active must be true or false");
    const set = {
      ...(b.label !== undefined ? { label: labelOf(b.label) } : {}),
      ...(b.branchIds !== undefined ? { branchIds: await checkBranches(p, b.branchIds) } : {}),
      ...(b.active !== undefined ? { active: b.active } : {}),
    };
    if (!Object.keys(set).length) throw bad("Nothing to change: send label, branchIds or active");
    if (set.branchIds) await ensureDoorCodes(set.branchIds);
    const [after] = await db.update(placeCodes).set(set).where(eq(placeCodes.token, before.token)).returning();
    await syncPlace(db, store, after!);
    await audit(db, { ...actorOf(p), action: "update", entity: "place_code", entityId: before.token, brandId: null, branchId: null, before: { label: before.label, branchIds: before.branchIds, active: before.active }, after: set });
    return c.json(await view(after!));
  });

  /** The code as svg, png or pdf, like a branch code. */
  app.get("/places/:token/:file{code\\.(svg|png|pdf)}", async (c) => {
    const p = merchant(c);
    const place = await load(p, c.req.param("token"));
    const url = urlOf(place.token);
    const ext = c.req.param("file").split(".")[1]!;
    const headers = (type: string) => ({ "content-type": type, "content-disposition": `inline; filename="menu-qr-${place.token}.${ext}"`, "cache-control": "private, max-age=0" });
    if (ext === "svg") return c.body(qrSvg(url, c.req.query("caption") && place.label ? { caption: place.label } : {}), 200, headers("image/svg+xml"));
    if (ext === "png") return c.body((await qrPng(url, Math.min(Math.max(Number(c.req.query("scale")) || 8, 4), 40))) as unknown as ArrayBuffer, 200, headers("image/png"));
    const names = (await view(place)).branches.map((x) => x.brand.en).join(" · ");
    return c.body(qrPdf([{ url, title: place.label || "Menu", subtitle: names }]) as unknown as ArrayBuffer, 200, headers("application/pdf"));
  });
}
