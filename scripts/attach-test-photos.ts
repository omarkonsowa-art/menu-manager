import { readFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq, isNull, ne } from "drizzle-orm";
import { detectFrame, PHOTO_LIMITS, variantWidths } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { connectPostgres } from "@menu/db/postgres";
import { publishBranch } from "../apps/api/src/publish";
import { savePhoto } from "../apps/api/src/routes/media";
import type { AuditActor } from "../apps/api/src/audit";
import type { MenuStore } from "../apps/api/src/store";
import { cloudflareStore } from "./load-test-menu";

/**
 * Puts dish photos on a brand's dishes on the STAGING test setup and publishes every branch, the
 * same way an Owner does with "Upload photo" in the dashboard: the original plus 320, 640 and
 * 1280 px WebP copies, checked and stored by the API's own savePhoto, with the plate framed
 * automatically (detectFrame). It
 * refuses anything but staging.
 *
 * PHOTOS_DIR holds the photos and a photos.json: [{ "file": "x.jpg", "dish": "<English dish name>" }].
 * An original over the dashboard's 10 MB / 25 megapixel limits is stored as a smaller JPEG.
 * Run by the "Attach test photos" workflow, with the same settings as the test menu loader plus
 * PHOTOS_DIR and BRAND_SLUG.
 */

const env = (name: string, fallback?: string) => {
  const v = process.env[name] || fallback;
  if (!v) throw new Error(`Set ${name}`);
  return v;
};

/** The image library (sharp), loaded only by this script: the app never needs it, so it isn't a dependency. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sharp = (input: Buffer) => any;

/** The files the dashboard would send for this photo: the original (made smaller only if over the limits) and each width. */
export async function photoFiles(sharp: Sharp, input: Buffer) {
  let original = input;
  const meta = await sharp(input).metadata();
  const fits = original.length <= PHOTO_LIMITS.bytes && (meta.width ?? 0) * (meta.height ?? 0) <= PHOTO_LIMITS.pixels && ["jpeg", "png", "webp"].includes(meta.format ?? "");
  if (!fits) original = await sharp(input).rotate().resize({ width: 4000, height: 4000, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  // Upright, as the browser draws it before resizing.
  const upright = await sharp(original).rotate().toBuffer({ resolveWithObject: true });
  const variants = new Map<number, Uint8Array>();
  for (const w of variantWidths(upright.info.width)) {
    const h = Math.round((w * upright.info.height) / upright.info.width);
    variants.set(w, new Uint8Array(await sharp(upright.data).resize(w, h, { fit: "fill" }).webp({ quality: 80 }).toBuffer()));
  }
  // Find the plate on a small copy, as the dashboard does when a photo is uploaded.
  const small = await sharp(upright.data).resize(200).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { frame, bg } = detectFrame(small.data, small.info.width, small.info.height);
  return { original: new Uint8Array(original) as Uint8Array<ArrayBuffer>, variants, shrunk: !fits, frame, bg };
}

export async function attachPhotos(db: Db, store: MenuStore, sharp: Sharp, opts: { brandSlug: string; dir: string; log?: (s: string) => void }) {
  const log = opts.log ?? console.log;
  const wanted = opts.brandSlug.trim().toLowerCase();
  const brands = await db
    .select({ brand: schema.brands })
    .from(schema.brands)
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.brands.organizationId))
    .where(and(ne(schema.organizations.status, "deleted"), isNull(schema.organizations.purgedAt)));
  const found = brands.filter((r) => r.brand.slug.toLowerCase() === wanted || r.brand.nameEn.trim().toLowerCase() === wanted);
  if (found.length !== 1) throw new Error(`${found.length} brands match "${opts.brandSlug}"`);
  const brand = found[0]!.brand;
  const by: AuditActor = { actor: "test-photo-loader", actorKind: "system", organizationId: brand.organizationId };

  const dishes = await db.select().from(schema.products).where(and(eq(schema.products.brandId, brand.id), isNull(schema.products.archivedAt)));
  const byName = new Map<string, typeof dishes>();
  for (const d of dishes) {
    const k = d.nameEn.trim().toLowerCase();
    byName.set(k, [...(byName.get(k) ?? []), d]);
  }

  const list = JSON.parse(readFileSync(join(opts.dir, "photos.json"), "utf8")) as { file: string; dish: string }[];
  let added = 0;
  const problems: string[] = [];
  for (const { file, dish } of list) {
    const matches = byName.get(dish.trim().toLowerCase()) ?? [];
    if (matches.length !== 1) {
      problems.push(`${file}: ${matches.length ? `${matches.length} dishes are called` : "no dish called"} "${dish}"`);
      continue;
    }
    try {
      const files = await photoFiles(sharp, readFileSync(join(opts.dir, file)));
      const photo = await savePhoto(db, store, { productId: matches[0]!.id, brandId: brand.id, original: files.original, variants: files.variants, focal: null, frame: files.frame, bg: files.bg }, by);
      added++;
      log(`${dish} ← ${file} (${photo.width}×${photo.height}${photo.frame ? `, framed ${photo.frame.w}×${photo.frame.h}%` : ", fills the frame"}${files.shrunk ? ", original made smaller to fit the limits" : ""})`);
    } catch (e) {
      problems.push(`${file}: ${(e as Error).message}`);
    }
  }
  log(`\nAdded ${added} of ${list.length} photos.`);
  for (const p of problems) log(`  not added: ${p}`);

  const branches = await db.select().from(schema.branches).where(eq(schema.branches.brandId, brand.id));
  for (const b of branches) {
    const published = await publishBranch(db, store, b.id, by);
    log(`Published ${b.nameEn}${published.unchanged ? " (no changes)" : ""}`);
  }
  const withPhoto = (await db.select({ id: schema.products.id, photo: schema.products.photo }).from(schema.products).where(and(eq(schema.products.brandId, brand.id), isNull(schema.products.archivedAt)))).filter((d) => d.photo).length;
  log(`${withPhoto} of ${dishes.length} dishes now have a photo.`);
  if (problems.length) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.env.TARGET !== "staging") throw new Error("Only for the staging test setup (TARGET=staging)");
  const sharp = (await import("sharp" as string)).default as Sharp;
  const store = cloudflareStore({
    token: env("CLOUDFLARE_API_TOKEN"),
    accountId: env("CLOUDFLARE_ACCOUNT_ID"),
    kvNamespaceId: env("KV_NAMESPACE_ID"),
    bucket: env("R2_BUCKET"),
    jurisdiction: process.env.R2_JURISDICTION,
  });
  const { db, close } = await connectPostgres(env("DATABASE_URL"));
  try {
    await attachPhotos(db, store, sharp, { brandSlug: env("BRAND_SLUG", "seekh-mashwy"), dir: env("PHOTOS_DIR") });
  } finally {
    await close();
  }
}
