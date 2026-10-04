import { readFileSync } from "node:fs";
import { and, eq, isNull, ne } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { connectPostgres } from "@menu/db/postgres";
import { createImportJob, acceptImport } from "../apps/api/src/imports";
import { publishBranch } from "../apps/api/src/publish";
import { newId, newQrToken } from "../apps/api/src/ids";
import { audit, type AuditActor } from "../apps/api/src/audit";
import type { MenuStore } from "../apps/api/src/store";

/**
 * Loads a menu spreadsheet into a brand on the STAGING test setup and publishes every branch of that
 * brand, the same way an Owner would through the dashboard (import, accept, switch every dish on,
 * publish). Saves typing in a whole menu by hand while testing. It refuses anything but staging.
 *
 * Run by the "Load a test menu" workflow, which passes:
 *   TARGET=staging DATABASE_URL CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID KV_NAMESPACE_ID R2_BUCKET
 *   R2_JURISDICTION GUEST_BASE_URL BRAND_SLUG [MENU_FILE, default tests/seekh-mashwy-test-prices.xlsx]
 * A brand with no branches gets one "Test branch", with its QR code, like "New branch" in the dashboard.
 */

const env = (name: string, fallback?: string) => {
  const v = process.env[name] || fallback;
  if (!v) throw new Error(`Set ${name}`);
  return v;
};

/** KV and R2 through Cloudflare's REST API, for running outside a Worker. */
export function cloudflareStore(o: { token: string; accountId: string; kvNamespaceId: string; bucket: string; jurisdiction?: string }): MenuStore {
  const base = `https://api.cloudflare.com/client/v4/accounts/${o.accountId}`;
  const auth = { authorization: `Bearer ${o.token}` };
  const r2Headers = { ...auth, ...(o.jurisdiction ? { "cf-r2-jurisdiction": o.jurisdiction } : {}) };
  const kvUrl = (k: string) => `${base}/storage/kv/namespaces/${o.kvNamespaceId}/values/${encodeURIComponent(k)}`;
  const r2Url = (k: string) => `${base}/r2/buckets/${o.bucket}/objects/${k.split("/").map(encodeURIComponent).join("/")}`;
  const ok = async (res: Response, what: string) => {
    if (!res.ok) throw new Error(`${what} failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
    return res;
  };
  return {
    kv: {
      get: async (k) => {
        const res = await fetch(kvUrl(k), { headers: auth });
        return res.status === 404 ? null : (await ok(res, `KV get ${k}`)).text();
      },
      put: async (k, v) => ok(await fetch(kvUrl(k), { method: "PUT", headers: { ...auth, "content-type": "text/plain" }, body: v }), `KV put ${k}`),
      delete: async (k) => ok(await fetch(kvUrl(k), { method: "DELETE", headers: auth }), `KV delete ${k}`),
    },
    r2: {
      put: async (k, v, opts) =>
        ok(await fetch(r2Url(k), { method: "PUT", headers: { ...r2Headers, "content-type": opts?.httpMetadata?.contentType ?? "application/octet-stream" }, body: v as BodyInit }), `R2 put ${k}`),
      get: async (k) => {
        const res = await fetch(r2Url(k), { headers: r2Headers });
        if (res.status === 404) return null;
        const buf = await (await ok(res, `R2 get ${k}`)).arrayBuffer();
        return { text: async () => new TextDecoder().decode(buf), arrayBuffer: async () => buf, httpMetadata: { contentType: res.headers.get("content-type") ?? undefined } };
      },
      head: async (k) => {
        const res = await fetch(r2Url(k), { headers: r2Headers });
        return res.status === 404 ? null : (await ok(res, `R2 head ${k}`), {});
      },
    },
  };
}

export async function loadTestMenu(db: Db, store: MenuStore, opts: { brandSlug: string; file: string; guestBaseUrl: string; log?: (s: string) => void }) {
  const log = opts.log ?? console.log;
  const by: AuditActor = { actor: "test-menu-loader", actorKind: "system" };
  // The short web name or the English name, any case: the brand as Omar typed it in the console.
  const wanted = opts.brandSlug.trim().toLowerCase();
  const live = await db
    .select({ brand: schema.brands, orgName: schema.organizations.name })
    .from(schema.brands)
    .innerJoin(schema.organizations, eq(schema.organizations.id, schema.brands.organizationId))
    .where(and(ne(schema.organizations.status, "deleted"), isNull(schema.organizations.purgedAt)));
  const found = live.filter((r) => r.brand.slug.toLowerCase() === wanted || r.brand.nameEn.trim().toLowerCase() === wanted || r.brand.slug.toLowerCase() === wanted.replace(/[^a-z0-9]+/g, "-"));
  if (found.length !== 1) {
    const list = live.map((r) => `"${r.brand.nameEn}" (${r.brand.slug}) in ${r.orgName}`).join(", ") || "none";
    throw new Error(`${found.length ? `${found.length} brands match` : "No brand matches"} "${opts.brandSlug}". Brands: ${list}`);
  }
  const { brand, orgName } = found[0]!;
  const actor = { ...by, organizationId: brand.organizationId };
  log(`Brand: ${brand.nameEn} (${orgName})`);

  const bytes = readFileSync(opts.file);
  const job = await createImportJob(db, brand.id, opts.file.split("/").pop()!, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, actor);
  const issues = job.preview.issues;
  const errors = issues.filter((i) => i.severity === "error");
  log(`Sheet: ${job.preview.products.length} dishes in ${job.preview.categories.length} categories; ${errors.length} errors, ${issues.filter((i) => i.severity === "warning").length} warnings, ${issues.filter((i) => i.severity === "info").length} notes`);
  for (const i of issues.filter((i) => i.severity !== "info")) log(`  ${i.severity}: ${i.message}`);
  if (errors.length) throw new Error("The sheet has errors (listed above), so nothing was imported");
  const accepted = await acceptImport(db, job.id, actor);
  log(`Imported: ${accepted.created} new, ${accepted.updated} updated, ${accepted.unchanged} unchanged dishes; ${accepted.categoriesCreated} new categories`);

  let branchRows = await db.select().from(schema.branches).where(eq(schema.branches.brandId, brand.id));
  if (!branchRows.length) {
    const row = { id: newId("brn"), brandId: brand.id, slug: "test-branch", nameEn: "Test branch", nameAr: "فرع تجريبي" };
    await db.insert(schema.branches).values(row);
    await db.insert(schema.qrCodes).values({ token: newQrToken(), branchId: row.id, label: "Tables" });
    await audit(db, { ...actor, action: "create", entity: "branch", entityId: row.id, after: row });
    log(`No branches yet: created "${row.nameEn}"`);
    branchRows = await db.select().from(schema.branches).where(eq(schema.branches.brandId, brand.id));
  }

  const productIds = (await db.select({ id: schema.products.id }).from(schema.products).where(and(eq(schema.products.brandId, brand.id), isNull(schema.products.archivedAt)))).map((p) => p.id);
  for (const b of branchRows) {
    if (productIds.length) await db.insert(schema.branchProducts).values(productIds.map((productId) => ({ branchId: b.id, productId }))).onConflictDoNothing();
    const published = await publishBranch(db, store, b.id, actor);
    const qrs = await db.select().from(schema.qrCodes).where(and(eq(schema.qrCodes.branchId, b.id), eq(schema.qrCodes.active, true)));
    log(`Published ${b.nameEn}${published.unchanged ? " (no changes since the last publish)" : ""}: ${qrs.map((q) => `${opts.guestBaseUrl}/m/${q.token}`).join(" ")}`);
  }
  return { brandId: brand.id, branches: branchRows.map((b) => b.id) };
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
    await loadTestMenu(db, store, { brandSlug: env("BRAND_SLUG"), file: env("MENU_FILE", "tests/seekh-mashwy-test-prices.xlsx"), guestBaseUrl: env("GUEST_BASE_URL") });
  } finally {
    await close();
  }
}

