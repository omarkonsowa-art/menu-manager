import { readFileSync } from "node:fs";
import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { defaultDesign, designProblems, resolveDesign, type DesignDraft } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { connectPostgres } from "@menu/db/postgres";
import { audit, type AuditActor } from "../apps/api/src/audit";
import { toBanner } from "../apps/api/src/catalog";
import { publishDesign } from "../apps/api/src/publish";
import { saveLogo } from "../apps/api/src/routes/media";
import type { MenuStore } from "../apps/api/src/store";
import { cloudflareStore } from "./load-test-menu";

/**
 * Puts a brand's logo on the STAGING test setup and releases the design to every branch, the same
 * way an Owner does with "Upload the logo" and "Release" on the Design screen: the API's own
 * saveLogo checks and stores the file, the draft gets the logo header, and publishDesign sends
 * only the design to each branch. Colors and everything else in the design stay as they are.
 * Run by the "Set brand logo (staging)" workflow. It refuses anything but staging.
 */

const env = (name: string, fallback?: string) => {
  const v = process.env[name] || fallback;
  if (!v) throw new Error(`Set ${name}`);
  return v;
};

export async function setBrandLogo(db: Db, store: MenuStore, opts: { brandSlug: string; file: Uint8Array<ArrayBuffer>; log?: (s: string) => void }) {
  const log = opts.log ?? console.log;
  const wanted = opts.brandSlug.trim().toLowerCase();
  const rows = await db
    .select({ brand: schema.brands })
    .from(schema.brands)
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.brands.organizationId))
    .where(and(ne(schema.organizations.status, "deleted"), isNull(schema.organizations.purgedAt)));
  const found = rows.filter((r) => r.brand.slug.toLowerCase() === wanted || r.brand.nameEn.trim().toLowerCase() === wanted);
  if (found.length !== 1) throw new Error(`${found.length} brands match "${opts.brandSlug}"`);
  const brand = found[0]!.brand;
  const by: AuditActor = { actor: "brand-logo-loader", actorKind: "system", organizationId: brand.organizationId };

  const logoUrl = await saveLogo(store, brand.id, opts.file);
  const before = (brand.design as DesignDraft | null) ?? defaultDesign();
  const draft: DesignDraft = { ...before, layout: { ...before.layout, header: "logo" }, branding: { ...before.branding, logoUrl } };
  const { problems } = designProblems(draft);
  if (problems.length) throw new Error(problems.join(" "));
  const saved = await db
    .update(schema.brands)
    .set({ design: draft, designRevision: brand.designRevision + 1 })
    .where(and(eq(schema.brands.id, brand.id), eq(schema.brands.designRevision, brand.designRevision)))
    .returning({ id: schema.brands.id });
  if (!saved.length) throw new Error("Someone changed the design just now; run again");
  await audit(db, { ...by, action: "update", entity: "brand_design", entityId: brand.id, before: brand.design ?? null, after: { revision: brand.designRevision + 1, design: draft } });
  log(`Logo for ${brand.nameEn}: ${logoUrl}`);

  const banners = (await db.select().from(schema.banners).where(and(eq(schema.banners.brandId, brand.id), isNull(schema.banners.archivedAt))).orderBy(asc(schema.banners.sort), asc(schema.banners.id))).map(toBanner);
  for (const b of await db.select().from(schema.branches).where(eq(schema.branches.brandId, brand.id))) {
    const r = await publishDesign(db, store, b.id, by, resolveDesign(draft, banners, b.id));
    log(`- ${b.nameEn}: ${r ? `released (${r.publicationId})` : "unchanged or never published"}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.env.TARGET !== "staging") throw new Error("Only for the staging test setup (TARGET=staging)");
  const store = cloudflareStore({
    token: env("CLOUDFLARE_API_TOKEN"),
    accountId: env("CLOUDFLARE_ACCOUNT_ID"),
    kvNamespaceId: env("KV_NAMESPACE_ID"),
    bucket: env("R2_BUCKET"),
    jurisdiction: process.env.R2_JURISDICTION,
  });
  const { db, close } = await connectPostgres(env("DATABASE_URL"));
  try {
    await setBrandLogo(db, store, { brandSlug: env("BRAND_SLUG", "seekh-mashwy"), file: new Uint8Array(readFileSync(env("LOGO_FILE"))) });
  } finally {
    await close();
  }
}
