import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { asc, eq, inArray } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { audit } from "../audit";
import { demand } from "../auth/access";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";

const {
  organizations, brands, banners, branches, products, optionGroups, options, categories, placements, menus, branchMenus,
  promotions, branchProducts, branchOptionPrices, qrCodes, publications, auditLog, users, roles, grants, approvalPolicies, approvalRequests,
} = schema;

/** Bumped whenever a section's shape changes, so a re-import or a reader can tell versions apart. */
export const EXPORT_SCHEMA_VERSION = 1;

/** A publication's stored source is inlined up to this size; larger ones are listed by id to fetch separately. */
const SOURCE_INLINE_MAX = 256 * 1024;
/** Total budget for inlined sources, so a long history can't make the file (and the request's memory) balloon. */
const SOURCE_TOTAL_MAX = 16 * 1024 * 1024;

/**
 * Keys never written to an export, at any depth of stored JSON (audit before/after, publication
 * sources). Columns are chosen explicitly too; this catches secrets nested in free-form JSON.
 * IP addresses belong to analytics and are left out with it.
 */
const SECRET_KEYS = new Set(["passwordHash", "password", "tokenHash", "inviteToken", "resetToken", "sessionToken", "ip", "ipAddress"]);

const scrub = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).filter(([k]) => !SECRET_KEYS.has(k)).map(([k, x]) => [k, scrub(x)]));
  return v;
};

const CONTENTS = {
  organization: "The organization (legal entities are not stored separately yet)",
  brands: "Each brand with its design, master catalog (sections, dishes, options, prices), menus, promotions, banners and branches",
  "brands[].branches": "Each branch with its menu schedules, dish settings, branch prices and QR codes",
  publications: "Publish history: who published what, when; the stored source when small enough, otherwise a link to fetch it",
  approvals: "Approval rules and every approval request",
  team: "People (no passwords or sign-in data), roles and access grants",
  auditLog: "The organization's full audit log, oldest first",
  excluded: "Guest analytics events and IP addresses, passwords, sessions and one-time email tokens",
};

/** "TFG & Mabroom" → "tfg-mabroom"; falls back to "organization" for names with no Latin letters. */
const fileSlug = (name: string) => name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "organization";

export interface OrganizationExport {
  /** The JSON document, ready to send. */
  body: Record<string, unknown>;
  /** Suggested download name, e.g. tfg-mabroom-export-2026-10-03.json. */
  fileName: string;
  counts: Record<string, number>;
}

/**
 * Builds the organization data export: one JSON document of everything the organization has entered
 * or produced. Shared by the Owner export and the super admin's export before deleting an
 * organization, so both give exactly the same file. Built in memory a section at a time: fine for
 * pilot-size organizations. The caller checks permission and writes the audit entry.
 */
export async function buildOrganizationExport(db: Db, orgId: string, exportedBy: { id: string; email: string; name: string }): Promise<OrganizationExport> {
  // One consistent snapshot: edits made while the export runs can't leave it half old, half new.
  const snap = await db.transaction(
    async (db) => {
      const [org] = await db.select().from(organizations).where(eq(organizations.id, orgId));
      if (!org) throw new HTTPException(404, { message: "Organization not found" });

      const brandRows = await db.select().from(brands).where(eq(brands.organizationId, orgId)).orderBy(asc(brands.createdAt));
      const brandIds = brandRows.map((b) => b.id);
      const byBrand = async <T>(load: (ids: string[]) => Promise<T[]>) => (brandIds.length ? load(brandIds) : []);

      const branchRows = await byBrand((ids) => db.select().from(branches).where(inArray(branches.brandId, ids)).orderBy(asc(branches.createdAt)));
      const branchIds = branchRows.map((b) => b.id);
      const byBranch = async <T>(load: (ids: string[]) => Promise<T[]>) => (branchIds.length ? load(branchIds) : []);

      const productRows = await byBrand((ids) => db.select().from(products).where(inArray(products.brandId, ids)).orderBy(asc(products.createdAt), asc(products.id)));
      const productIds = productRows.map((r) => r.id);
      const groupRows = productIds.length ? await db.select().from(optionGroups).where(inArray(optionGroups.productId, productIds)).orderBy(asc(optionGroups.sort)) : [];
      const groupIds = groupRows.map((g) => g.id);
      const optionRows = groupIds.length ? await db.select().from(options).where(inArray(options.groupId, groupIds)).orderBy(asc(options.sort)) : [];
      const categoryRows = await byBrand((ids) => db.select().from(categories).where(inArray(categories.brandId, ids)).orderBy(asc(categories.sort)));
      const placementRows = categoryRows.length ? await db.select().from(placements).where(inArray(placements.categoryId, categoryRows.map((r) => r.id))).orderBy(asc(placements.sort)) : [];
      const menuRows = await byBrand((ids) => db.select().from(menus).where(inArray(menus.brandId, ids)).orderBy(asc(menus.createdAt)));
      const promotionRows = await byBrand((ids) => db.select().from(promotions).where(inArray(promotions.brandId, ids)).orderBy(asc(promotions.createdAt)));
      const bannerRows = await byBrand((ids) => db.select().from(banners).where(inArray(banners.brandId, ids)).orderBy(asc(banners.sort)));

      const branchMenuRows = await byBranch((ids) => db.select().from(branchMenus).where(inArray(branchMenus.branchId, ids)));
      const branchProductRows = await byBranch((ids) => db.select().from(branchProducts).where(inArray(branchProducts.branchId, ids)));
      const branchPriceRows = await byBranch((ids) => db.select().from(branchOptionPrices).where(inArray(branchOptionPrices.branchId, ids)));
      const qrRows = await byBranch((ids) => db.select().from(qrCodes).where(inArray(qrCodes.branchId, ids)).orderBy(asc(qrCodes.createdAt)));

      const group = <T, K extends keyof T>(rows: T[], key: K) => {
        const m = new Map<T[K], T[]>();
        for (const r of rows) m.set(r[key], [...(m.get(r[key]) ?? []), r]);
        return (k: T[K]) => m.get(k) ?? [];
      };
      const optionsOf = group(optionRows, "groupId");
      const groupsOf = group(groupRows, "productId");
      const placementsOf = group(placementRows, "categoryId");
      const ofBrand = <T extends { brandId: string }>(rows: T[]) => group(rows, "brandId");
      const [productsOf, categoriesOf, menusOf, promotionsOf, bannersOf, branchesOf] = [ofBrand(productRows), ofBrand(categoryRows), ofBrand(menuRows), ofBrand(promotionRows), ofBrand(bannerRows), ofBrand(branchRows)];
      const [branchMenusOf, branchProductsOf, branchPricesOf, qrOf] = [group(branchMenuRows, "branchId"), group(branchProductRows, "branchId"), group(branchPriceRows, "branchId"), group(qrRows, "branchId")];

      const brandSection = brandRows.map((b) => ({
        ...b,
        catalog: {
          categories: categoriesOf(b.id).map((cat) => ({ ...cat, placements: placementsOf(cat.id).map(({ productId, sort }) => ({ productId, sort })) })),
          products: productsOf(b.id).map((prod) => ({ ...prod, optionGroups: groupsOf(prod.id).map((g) => ({ ...g, options: optionsOf(g.id) })) })),
        },
        menus: menusOf(b.id),
        promotions: promotionsOf(b.id),
        banners: bannersOf(b.id),
        branches: branchesOf(b.id).map((br) => ({
          ...br,
          menus: branchMenusOf(br.id),
          products: branchProductsOf(br.id),
          optionPrices: branchPricesOf(br.id),
          qrCodes: qrOf(br.id),
        })),
      }));

      // Publications: metadata always; the stored source only while it fits the budgets.
      const pubRows = await byBranch((ids) =>
        db.select({ pub: publications, name: users.name, email: users.email }).from(publications).leftJoin(users, eq(users.id, publications.publishedBy)).where(inArray(publications.branchId, ids)).orderBy(asc(publications.createdAt), asc(publications.id)),
      );
      let inlined = 0;
      const publicationSection = pubRows.map(({ pub, name, email }) => {
        const { source, ...meta } = pub;
        const text = source == null ? "" : JSON.stringify(source);
        const fits = text.length <= SOURCE_INLINE_MAX && inlined + text.length <= SOURCE_TOTAL_MAX;
        if (fits) inlined += text.length;
        return {
          ...meta,
          publishedByName: name,
          publishedByEmail: email,
          ...(source == null ? { source: null } : fits ? { source: scrub(source) } : { source: null, sourceOmitted: "too_large", fetch: `/api/branches/${pub.branchId}/history/${pub.id}` }),
        };
      });

      const policyRows = await db.select().from(approvalPolicies).where(eq(approvalPolicies.organizationId, orgId));
      const requestRows = await db.select().from(approvalRequests).where(eq(approvalRequests.organizationId, orgId)).orderBy(asc(approvalRequests.createdAt));
      // Columns listed one by one: never passwordHash, and sessions and email tokens are not read at all.
      const people = await db
        .select({ id: users.id, email: users.email, name: users.name, status: users.status, createdAt: users.createdAt, updatedAt: users.updatedAt })
        .from(users)
        .where(eq(users.organizationId, orgId))
        .orderBy(asc(users.createdAt));
      const roleRows = await db.select().from(roles).where(eq(roles.organizationId, orgId)).orderBy(asc(roles.createdAt));
      const grantRows = await db.select().from(grants).where(eq(grants.organizationId, orgId)).orderBy(asc(grants.createdAt));
      const auditRows = await db.select().from(auditLog).where(eq(auditLog.organizationId, orgId)).orderBy(asc(auditLog.createdAt), asc(auditLog.id));

      const counts = {
        brands: brandRows.length,
        branches: branchRows.length,
        products: productRows.length,
        categories: categoryRows.length,
        menus: menuRows.length,
        promotions: promotionRows.length,
        banners: bannerRows.length,
        qrCodes: qrRows.length,
        publications: pubRows.length,
        approvalRequests: requestRows.length,
        people: people.length,
        roles: roleRows.length,
        grants: grantRows.length,
        auditLog: auditRows.length,
      };
      return { org, brandSection, publicationSection, policyRows, requestRows, people, roleRows, grantRows, auditRows, counts };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  const { org, brandSection, publicationSection, policyRows, requestRows, people, roleRows, grantRows, auditRows, counts } = snap;
  const exportedAt = new Date();
  const body = {
    schemaVersion: EXPORT_SCHEMA_VERSION,
    exportedAt: exportedAt.toISOString(),
    exportedBy: { id: exportedBy.id, email: exportedBy.email, name: exportedBy.name },
    contents: CONTENTS,
    counts,
    organization: { ...org, legalEntities: [] as unknown[] },
    brands: brandSection,
    publications: publicationSection,
    approvals: { policies: policyRows, requests: requestRows.map((r) => scrub(r)) },
    team: { people, roles: roleRows, grants: grantRows },
    auditLog: auditRows.map((e) => ({ ...e, before: scrub(e.before), after: scrub(e.after) })),
  };
  return { body, fileName: `${fileSlug(org.name)}-export-${exportedAt.toISOString().slice(0, 10)}.json`, counts };
}

/** The export as a download. */
export const exportDownload = (c: Ctx, x: OrganizationExport) =>
  c.body(JSON.stringify(x.body, null, 2), 200, {
    "content-type": "application/json; charset=utf-8",
    "content-disposition": `attachment; filename="${x.fileName}"`,
    "cache-control": "no-store",
  });

/**
 * Organization data export (permissions plan: data.export, Owner only). One JSON download of
 * everything the organization has entered or produced, so an Owner can keep their own copy or
 * take it elsewhere, and so deleting anything can offer an export first.
 */
export function registerExportRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  app.get("/organization/export", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    // Organization scope only: a brand-level grant of data.export must not export other brands.
    demand(p, "data.export", { orgId });
    const x = await buildOrganizationExport(db, orgId, p.user);
    // Logged before the body is sent; the entry itself isn't in this file, but the next export will show it.
    await audit(db, { ...actorOf(p), action: "data.export", entity: "organization", entityId: orgId, brandId: null, branchId: null, after: { counts: x.counts } });
    return exportDownload(c, x);
  });
}
