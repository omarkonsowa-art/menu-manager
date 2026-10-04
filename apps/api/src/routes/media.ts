import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { eq } from "drizzle-orm";
import { checkPhotoFiles, contentTypeOf, LOGO_LIMITS, logoPath, MEDIA_BRAND, MEDIA_FILE, mediaKeys, parseBg, parseFocal, parseFrame, PHOTO_LIMITS, photoSrc, sniffImage, type DishPhoto } from "@menu/core";
import { schema, type Db } from "@menu/db";
import type { MenuStore } from "../store";
import { audit, type AuditActor } from "../audit";
import { brandTarget, demand, productTarget } from "../auth/access";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";

const { products } = schema;

const bad = (message: string) => new HTTPException(400, { message });
const IMMUTABLE = "public, max-age=31536000, immutable";

async function hashOf(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

const jsonField = (v: string): unknown => {
  try {
    return JSON.parse(v);
  } catch {
    return undefined;
  }
};

/** A frame box with its background colour, both or neither: a frame can't be drawn without the colour around it. */
function readFraming(v: { frame: unknown; bg: unknown }): { frame: DishPhoto["frame"]; bg: DishPhoto["bg"] } {
  const frame = parseFrame(v.frame);
  if (frame === undefined) throw bad("frame must be { x, y, w, h } in percent inside the photo, or null");
  const bg = parseBg(v.bg);
  if (bg === undefined) throw bad('bg must be a colour like "#ffffff", or null');
  if (frame && !bg) throw bad("A frame needs the photo's background colour (bg)");
  return { frame, bg };
}

/**
 * Check a photo's files, store them in R2 and put the photo on the dish: the upload route's work,
 * shared with scripts that attach photos the same way. Throws a 400 when the files don't pass.
 */
export async function savePhoto(
  db: Db,
  store: MenuStore,
  input: { productId: string; brandId: string; original: Uint8Array<ArrayBuffer>; variants: Map<number, Uint8Array>; focal: DishPhoto["focal"]; frame?: DishPhoto["frame"]; bg?: DishPhoto["bg"] },
  by: AuditActor,
): Promise<DishPhoto> {
  const { productId: id, brandId, original: bytes, variants, focal, frame = null, bg = null } = input;
  const checked = checkPhotoFiles(bytes, variants);
  if (!checked.ok) throw bad(checked.problems.join(". "));
  const photo: DishPhoto = { id: await hashOf(bytes), brandId, original: checked.original, format: checked.format, widths: checked.widths, width: checked.width, height: checked.height, focal, ...(frame && bg ? { frame, bg } : {}) };
  // Keys are named by the original's hash: an existing file is the same photo, and is left as it is so cached copies stay right.
  const put = async (key: string, data: Uint8Array, type: string) => {
    if (!(await store.r2.head(key))) await store.r2.put(key, data, { httpMetadata: { contentType: type, cacheControl: IMMUTABLE } });
  };
  await put(mediaKeys.original(brandId, photo.id, photo.original), bytes, contentTypeOf(photo.original));
  for (const w of photo.widths) await put(mediaKeys.variant(brandId, photo.id, w, photo.format), variants.get(w)!, contentTypeOf(photo.format));

  const [before] = await db.select().from(products).where(eq(products.id, id));
  if (!before) throw new HTTPException(404, { message: "Product not found" });
  const set = { photo, imageUrl: photoSrc(photo) };
  await db.update(products).set({ ...set, updatedAt: new Date() }).where(eq(products.id, id));
  await audit(db, { ...by, action: "photo.upload", entity: "product", entityId: id, before: { photo: before.photo, imageUrl: before.imageUrl }, after: set });
  return photo;
}

/**
 * Store a brand logo and return its path on the guest site, for branding.logoUrl. The file is
 * checked from its bytes and named by its hash, so it is never overwritten and earlier
 * publications keep the logo they were published with. Setting logoUrl is left to the design draft.
 */
export async function saveLogo(store: MenuStore, brandId: string, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (bytes.length > LOGO_LIMITS.bytes) throw new HTTPException(413, { message: "The logo is larger than 2 MB" });
  const img = sniffImage(bytes);
  if (!img) throw new HTTPException(400, { message: "The logo must be a PNG, JPG or WebP image" });
  if (img.width > LOGO_LIMITS.side || img.height > LOGO_LIMITS.side) throw new HTTPException(400, { message: `The logo must be at most ${LOGO_LIMITS.side} px on each side` });
  const id = await hashOf(bytes);
  const key = mediaKeys.original(brandId, id, img.format);
  if (!(await store.r2.head(key))) await store.r2.put(key, bytes, { httpMetadata: { contentType: contentTypeOf(img.format), cacheControl: IMMUTABLE } });
  return logoPath(brandId, id, img.format);
}

/**
 * Dish photos (PRD section 8, media). The dashboard resizes in the browser and sends the original
 * plus a 320, 640 and 1280 px wide WebP (never wider than the original); Workers can't run an
 * image library, so the API's job is to check every file from its bytes (format, size, shape)
 * and store it. Files go to R2 under media/<brandId>/<hash of the original>…: the brand comes from
 * the dish, never from the request, and uploaded file names are never used. A photo's files are
 * never overwritten or deleted, so earlier publications keep showing the photo they were published
 * with. Like any catalog edit, a new photo reaches guests when each branch publishes.
 */
export function registerMediaRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db, store } = deps;

  const loadProduct = async (id: string) => {
    const [row] = await db.select().from(products).where(eq(products.id, id));
    if (!row) throw new HTTPException(404, { message: "Product not found" });
    return row;
  };

  /** Form fields: original, w<width> for each resized file, and optional focalX / focalY (percent). */
  app.post("/products/:id/photo", async (c) => {
    const p = merchant(c);
    const id = c.req.param("id");
    const t = await productTarget(db, p, id);
    demand(p, ["catalog.edit", "media.upload"], t);
    if (Number(c.req.header("content-length") ?? 0) > PHOTO_LIMITS.bytes * 4.5) throw new HTTPException(413, { message: "The photo is larger than 10 MB" });
    const form = await c.req.formData();
    const original = form.get("original");
    if (!(original instanceof File)) throw bad("Upload the photo in the 'original' field");
    const variants = new Map<number, Uint8Array>();
    for (const [k, v] of form.entries()) {
      const m = /^w(\d{1,4})$/.exec(k);
      if (m && v instanceof File) variants.set(Number(m[1]), new Uint8Array(await v.arrayBuffer()));
    }
    const bytes = new Uint8Array(await original.arrayBuffer());
    const focal = form.has("focalX") ? parseFocal({ x: Number(form.get("focalX")), y: Number(form.get("focalY")) }) : null;
    if (focal === undefined) throw bad("The focal point must be two numbers from 0 to 100");
    const { frame, bg } = readFraming({ frame: form.has("frame") ? jsonField(String(form.get("frame"))) : null, bg: form.has("bg") ? String(form.get("bg")) : null });
    const photo = await savePhoto(db, store, { productId: id, brandId: t.brandId, original: bytes, variants, focal, frame, bg }, actorOf(p));
    return c.json(photo, 201);
  });

  /**
   * Change how the photo is framed: the focal point (null centres it), and/or the frame box with
   * its background colour (frame null goes back to filling the frame). Keys left out stay as they are.
   */
  app.patch("/products/:id/photo", async (c) => {
    const p = merchant(c);
    const id = c.req.param("id");
    demand(p, "catalog.edit", await productTarget(db, p, id));
    const body = await c.req.json<{ focal?: unknown; frame?: unknown; bg?: unknown }>();
    const before = await loadProduct(id);
    if (!before.photo) throw new HTTPException(404, { message: "This dish has no uploaded photo" });
    const old = before.photo as DishPhoto;
    const photo: DishPhoto = { ...old };
    if ("focal" in body) {
      const focal = parseFocal(body.focal);
      if (focal === undefined) throw bad("focal must be { x, y } in percent from 0 to 100, or null");
      photo.focal = focal;
    }
    if ("frame" in body) {
      const { frame, bg } = readFraming({ frame: body.frame, bg: "bg" in body ? body.bg : (old.bg ?? null) });
      photo.frame = frame;
      photo.bg = bg;
    }
    await db.update(products).set({ photo, updatedAt: new Date() }).where(eq(products.id, id));
    const changed = (k: keyof DishPhoto) => JSON.stringify(old[k] ?? null) !== JSON.stringify(photo[k] ?? null);
    const keys = (["focal", "frame", "bg"] as const).filter(changed);
    await audit(db, { ...actorOf(p), action: keys.length === 1 && keys[0] === "focal" ? "photo.focal" : "photo.frame", entity: "product", entityId: id, before: Object.fromEntries(keys.map((k) => [k, old[k] ?? null])), after: Object.fromEntries(keys.map((k) => [k, photo[k] ?? null])) });
    return c.json(photo);
  });

  /** Take the photo off the dish. Its files stay, because earlier publications still show it. */
  app.delete("/products/:id/photo", async (c) => {
    const p = merchant(c);
    const id = c.req.param("id");
    demand(p, "catalog.edit", await productTarget(db, p, id));
    const before = await loadProduct(id);
    await db.update(products).set({ photo: null, imageUrl: null, updatedAt: new Date() }).where(eq(products.id, id));
    await audit(db, { ...actorOf(p), action: "photo.remove", entity: "product", entityId: id, before: { photo: before.photo, imageUrl: before.imageUrl }, after: { photo: null, imageUrl: null } });
    return c.json({ ok: true });
  });

  /** Upload a brand logo (form field "logo"). Answers { logoUrl } to put in the design draft. */
  app.post("/brands/:brandId/logo", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "branding.edit", t);
    if (Number(c.req.header("content-length") ?? 0) > LOGO_LIMITS.bytes * 1.1) throw new HTTPException(413, { message: "The logo is larger than 2 MB" });
    const file = (await c.req.formData()).get("logo");
    if (!(file instanceof File)) throw bad("Upload the logo in the 'logo' field");
    const logoUrl = await saveLogo(store, t.brandId!, new Uint8Array(await file.arrayBuffer()));
    await audit(db, { ...actorOf(p), action: "logo.upload", entity: "brand", entityId: t.brandId!, after: { logoUrl } });
    return c.json({ logoUrl }, 201);
  });

  /** The dashboard shows photos through the API (the guest worker serves them to guests). */
  app.get("/media/:brandId/:file", async (c) => {
    const p = merchant(c);
    const { brandId, file } = c.req.param();
    if (!MEDIA_BRAND.test(brandId) || !MEDIA_FILE.test(file)) throw new HTTPException(404, { message: "Not found" });
    demand(p, "catalog.view", await brandTarget(db, p, brandId));
    const obj = await store.r2.get(`media/${brandId}/${file}`);
    if (!obj) throw new HTTPException(404, { message: "Not found" });
    c.header("Content-Type", obj.httpMetadata?.contentType ?? "application/octet-stream");
    c.header("Cache-Control", "private, max-age=31536000, immutable");
    c.header("X-Content-Type-Options", "nosniff");
    return c.body(await obj.arrayBuffer());
  });
}
