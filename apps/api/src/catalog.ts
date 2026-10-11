import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { BADGES, DIETARY, cleanTags, defaultDesign, resolveDesign,type Banner, type BrandDesign, type DesignDraft } from "@menu/core";
import type {
  BranchInfo,
  BranchMenu,
  PromotionInput,
  Schedule,
  BranchProductState,
  BrandInfo,
  CatalogCategory,
  CatalogProduct,
  DishPhoto,
  Localized,
  Locale,
  Theme,
} from "@menu/core";
import { schema, type Db } from "@menu/db";

const { brands, branches, products, optionGroups, options, categories, placements, branchProducts, branchOptionPrices, branchOptionAvailability, menus, branchMenus, promotions, banners } = schema;

export function toBrandInfo(row: typeof brands.$inferSelect): BrandInfo {
  return {
    id: row.id,
    slug: row.slug,
    name: { en: row.nameEn, ar: row.nameAr },
    defaultLocale: row.defaultLocale as Locale,
    currency: row.currency,
    theme: row.theme as Theme,
    notice: (row.notice as Localized | null) ?? null,
  };
}

export function toBranchInfo(row: typeof branches.$inferSelect): BranchInfo {
  const contact = { ...(row.phone ? { phone: row.phone } : {}), ...(row.whatsapp ? { whatsapp: row.whatsapp } : {}) };
  const details = {
    ...(row.hoursEn || row.hoursAr ? { hours: { en: row.hoursEn ?? "", ar: row.hoursAr ?? "" } } : {}),
    ...(row.wifiName ? { wifi: { name: row.wifiName, password: row.wifiPassword ?? null } } : {}),
  };
  return { id: row.id, slug: row.slug, name: { en: row.nameEn, ar: row.nameAr }, timezone: row.timezone, ...(row.phone || row.whatsapp ? { contact } : {}), ...(Object.keys(details).length ? { details } : {}) };
}

/** A product row's badges and dietary attributes, each only when the merchant set some. */
export function tagsOf(row: { badges: string[]; dietary: string[] }): Pick<CatalogProduct, "badges" | "dietary"> {
  const badges = cleanTags(row.badges, BADGES) ?? [];
  const dietary = cleanTags(row.dietary, DIETARY) ?? [];
  return { ...(badges.length ? { badges } : {}), ...(dietary.length ? { dietary } : {}) };
}

/**
 * The brand's master catalog: every live product with its options, and every live category with its
 * placements. Archived products and categories are left out, so they leave branch menus on the next
 * publish; their placements stay in the database for when they are restored.
 */
export async function loadCatalog(db: Db, brandId: string): Promise<{ products: CatalogProduct[]; categories: CatalogCategory[] }> {
  const { products, categories } = await loadCatalogRows(db, brandId);
  const live = new Set(products.filter((p) => !p.archivedAt).map((p) => p.id));
  return {
    products: products.filter((p) => !p.archivedAt).map(({ sku: _, posRef: __, archivedAt: ___, ...p }) => p),
    categories: categories.filter((c) => !c.archivedAt).map(({ archivedAt: _, ...c }) => ({ ...c, productIds: c.productIds.filter((id) => live.has(id)) })),
  };
}

/** One product as the catalog editor sees it: internal references and archive state included. */
export type EditorProduct = CatalogProduct & { sku: string | null; posRef: string | null; archivedAt: Date | null };
export type EditorCategory = CatalogCategory & { archivedAt: Date | null };

/** Everything in the master catalog, archived items included, for the dashboard editor. Never published. */
export async function loadCatalogRows(db: Db, brandId: string): Promise<{ products: EditorProduct[]; categories: EditorCategory[] }> {
  const productRows = await db.select().from(products).where(eq(products.brandId, brandId)).orderBy(asc(products.createdAt), asc(products.id));
  const productIds = productRows.map((p) => p.id);
  const groupRows = productIds.length
    ? await db.select().from(optionGroups).where(inArray(optionGroups.productId, productIds)).orderBy(asc(optionGroups.sort))
    : [];
  const optionRows = groupRows.length
    ? await db.select().from(options).where(inArray(options.groupId, groupRows.map((g) => g.id))).orderBy(asc(options.sort))
    : [];
  const categoryRows = await db.select().from(categories).where(eq(categories.brandId, brandId)).orderBy(asc(categories.sort), asc(categories.id));
  const placementRows = categoryRows.length
    ? await db.select().from(placements).where(inArray(placements.categoryId, categoryRows.map((c) => c.id))).orderBy(asc(placements.sort))
    : [];

  const optionsByGroup = Map.groupBy(optionRows, (o) => o.groupId);
  const groupsByProduct = Map.groupBy(groupRows, (g) => g.productId);
  const placementsByCategory = Map.groupBy(placementRows, (p) => p.categoryId);

  return {
    products: productRows.map((p) => ({
      id: p.id,
      name: { en: p.nameEn, ar: p.nameAr },
      description: { en: p.descriptionEn, ar: p.descriptionAr },
      price: p.price,
      imageUrl: p.imageUrl,
      ...(p.photo ? { photo: p.photo as DishPhoto } : {}),
      optionGroups: (groupsByProduct.get(p.id) ?? []).map((g) => ({
        id: g.id,
        kind: g.kind,
        name: { en: g.nameEn, ar: g.nameAr },
        // Left out when unset, so menus without limits are built exactly as before.
        ...(g.minChoices != null ? { min: g.minChoices } : {}),
        ...(g.maxChoices != null ? { max: g.maxChoices } : {}),
        options: (optionsByGroup.get(g.id) ?? []).map((o) => ({ id: o.id, name: { en: o.nameEn, ar: o.nameAr }, price: o.price })),
      })),
      // Only when set, so sources (and approval hashes) of dishes without them stay as they were.
      ...tagsOf(p),
      sku: p.sku,
      posRef: p.posRef,
      archivedAt: p.archivedAt,
      // Only dishes with hours carry the key, so sources stored before dish schedules compare equal.
      ...(p.schedule ? { schedule: p.schedule as Schedule } : {}),
    })),
    categories: categoryRows.map((c) => ({
      id: c.id,
      name: { en: c.nameEn, ar: c.nameAr },
      productIds: (placementsByCategory.get(c.id) ?? []).map((p) => p.productId),
      archivedAt: c.archivedAt,
    })),
  };
}

/**
 * What the branch has activated, and how it differs from the master catalog. Archived products are
 * left out (their branch rows stay, so restoring a product brings it back as the branch had it).
 */
export async function loadBranchStates(db: Db, branchId: string): Promise<BranchProductState[]> {
  const rows = (
    await db
      .select({ bp: branchProducts })
      .from(branchProducts)
      .innerJoin(products, eq(products.id, branchProducts.productId))
      .where(and(eq(branchProducts.branchId, branchId), isNull(products.archivedAt)))
  ).map((r) => r.bp);
  const optionPrices = await db.select().from(branchOptionPrices).where(eq(branchOptionPrices.branchId, branchId));
  const optionStates = await db.select().from(branchOptionAvailability).where(eq(branchOptionAvailability.branchId, branchId));
  const optionToProduct = new Map<string, string>();
  const optionIds = [...new Set([...optionPrices, ...optionStates].map((o) => o.optionId))];
  if (optionIds.length) {
    const joined = await db
      .select({ optionId: options.id, productId: optionGroups.productId })
      .from(options)
      .innerJoin(optionGroups, eq(options.groupId, optionGroups.id))
      .where(inArray(options.id, optionIds));
    for (const j of joined) optionToProduct.set(j.optionId, j.productId);
  }
  return rows.map((r) => {
    const optionAvailability = Object.fromEntries(
      optionStates.filter((o) => optionToProduct.get(o.optionId) === r.productId).map((o) => [o.optionId, o.availability]),
    );
    return {
      productId: r.productId,
      availability: r.availability,
      priceOverride: r.priceOverride,
      optionPriceOverrides: Object.fromEntries(
        optionPrices.filter((o) => optionToProduct.get(o.optionId) === r.productId).map((o) => [o.optionId, o.price]),
      ),
      // Only when something is sold out or hidden, so other dishes' sources stay as they were.
      ...(Object.keys(optionAvailability).length ? { optionAvailability } : {}),
    };
  });
}

export async function getBranchWithBrand(db: Db, branchId: string) {
  const [row] = await db
    .select({ branch: branches, brand: brands })
    .from(branches)
    .innerJoin(brands, eq(branches.brandId, brands.id))
    .where(eq(branches.id, branchId));
  return row ?? null;
}

export async function getBranchProduct(db: Db, branchId: string, productId: string) {
  const [row] = await db
    .select()
    .from(branchProducts)
    .where(and(eq(branchProducts.branchId, branchId), eq(branchProducts.productId, productId)));
  return row ?? null;
}

/** The brand menus this branch runs, with its schedule for each, highest priority first. */
export async function loadBranchMenus(db: Db, branchId: string): Promise<BranchMenu[]> {
  const rows = await db
    .select({ bm: branchMenus, menu: menus })
    .from(branchMenus)
    .innerJoin(menus, eq(menus.id, branchMenus.menuId))
    .where(and(eq(branchMenus.branchId, branchId), isNull(menus.archivedAt)))
    .orderBy(desc(branchMenus.priority), asc(menus.id));
  return rows.map(({ bm, menu }) => ({
    id: menu.id,
    name: { en: menu.nameEn, ar: menu.nameAr },
    priority: bm.priority,
    fallback: bm.fallback,
    schedule: (bm.schedule as Schedule | null) ?? null,
    categoryIds: menu.categoryIds,
  }));
}

export const toPromotionInput = (r: typeof promotions.$inferSelect): PromotionInput => ({
  id: r.id,
  name: { en: r.nameEn, ar: r.nameAr },
  kind: r.kind,
  value: r.value,
  priority: r.priority,
  schedule: (r.schedule as Schedule | null) ?? null,
  allowZeroPrice: r.allowZeroPrice,
  productIds: r.productIds,
  categoryIds: r.categoryIds,
  optionIds: r.optionIds,
});

/** Live (not archived) promotions of the brand that target this branch. */
export async function loadBranchPromotions(db: Db, brandId: string, branchId: string): Promise<PromotionInput[]> {
  const rows = await db.select().from(promotions).where(and(eq(promotions.brandId, brandId), isNull(promotions.archivedAt))).orderBy(asc(promotions.createdAt), asc(promotions.id));
  return rows.filter((r) => r.allBranches || r.branchIds.includes(branchId)).map(toPromotionInput);
}

export const toBanner = (r: typeof banners.$inferSelect): Banner => ({
  id: r.id,
  kicker: r.kicker as Localized,
  headline: r.headline as Localized,
  meta: r.meta as Localized,
  badge: r.badge,
  imageUrl: r.imageUrl,
  style: r.style,
  categoryId: r.categoryId,
  promotionId: r.promotionId,
  schedule: (r.schedule as Schedule | null) ?? null,
  branchIds: r.branchIds,
  sort: r.sort,
});

/** Template, layout and branding of a design, without its banners. */
export const stylingOf = (d: BrandDesign): DesignDraft => ({ template: d.template, layout: d.layout, branding: d.branding });

/** The brand's newest published design (design_versions), or undefined before the first "Publish design". */
export async function latestDesignVersion(db: Db, brandId: string) {
  const [row] = await db.select().from(schema.designVersions).where(eq(schema.designVersions.brandId, brandId)).orderBy(desc(schema.designVersions.version)).limit(1);
  return row;
}

/**
 * The design a branch publish sends: the look already live on the branch (for its first publish,
 * the brand's newest published design) with the brand's current banners. The draft design never
 * rides along with prices or dishes; it reaches guests only through "Publish design". Nothing
 * until the brand has a look or a banner, so older menus don't change.
 */
export async function loadBranchDesign(db: Db, brand: typeof brands.$inferSelect, branchId: string): Promise<{ design?: BrandDesign }> {
  const rows = await db.select().from(banners).where(and(eq(banners.brandId, brand.id), isNull(banners.archivedAt)));
  const styling = await publishedStyling(db, brand.id, branchId);
  if (!styling && !rows.length) return {};
  return { design: resolveDesign(styling ?? defaultDesign(), rows.map(toBanner), branchId) };
}

async function publishedStyling(db: Db, brandId: string, branchId: string): Promise<DesignDraft | undefined> {
  const [live] = await db
    .select({ design: sql<BrandDesign | null>`${schema.publications.source}->'brand'->'design'` })
    .from(schema.branches)
    .innerJoin(schema.publications, eq(schema.publications.id, schema.branches.livePublicationId))
    .where(eq(schema.branches.id, branchId));
  if (live) return live.design ? stylingOf(live.design) : undefined;
  const version = await latestDesignVersion(db, brandId);
  return version ? (version.design as DesignDraft) : undefined;
}
