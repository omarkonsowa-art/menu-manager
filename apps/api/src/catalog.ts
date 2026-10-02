import { and, asc, eq, inArray } from "drizzle-orm";
import type {
  BranchInfo,
  BranchProductState,
  BrandInfo,
  CatalogCategory,
  CatalogProduct,
  Localized,
  Locale,
  Theme,
} from "@menu/core";
import { schema, type Db } from "@menu/db";

const { brands, branches, products, optionGroups, options, categories, placements, branchProducts, branchOptionPrices } = schema;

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
  return { id: row.id, slug: row.slug, name: { en: row.nameEn, ar: row.nameAr } };
}

/** The brand's master catalog: every product with its options, and every category with its placements. */
export async function loadCatalog(db: Db, brandId: string): Promise<{ products: CatalogProduct[]; categories: CatalogCategory[] }> {
  const productRows = await db.select().from(products).where(eq(products.brandId, brandId)).orderBy(asc(products.createdAt), asc(products.id));
  const productIds = productRows.map((p) => p.id);
  const groupRows = productIds.length
    ? await db.select().from(optionGroups).where(inArray(optionGroups.productId, productIds)).orderBy(asc(optionGroups.sort))
    : [];
  const optionRows = groupRows.length
    ? await db.select().from(options).where(inArray(options.groupId, groupRows.map((g) => g.id))).orderBy(asc(options.sort))
    : [];
  const categoryRows = await db.select().from(categories).where(eq(categories.brandId, brandId)).orderBy(asc(categories.sort));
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
      optionGroups: (groupsByProduct.get(p.id) ?? []).map((g) => ({
        id: g.id,
        kind: g.kind,
        name: { en: g.nameEn, ar: g.nameAr },
        options: (optionsByGroup.get(g.id) ?? []).map((o) => ({ id: o.id, name: { en: o.nameEn, ar: o.nameAr }, price: o.price })),
      })),
    })),
    categories: categoryRows.map((c) => ({
      id: c.id,
      name: { en: c.nameEn, ar: c.nameAr },
      productIds: (placementsByCategory.get(c.id) ?? []).map((p) => p.productId),
    })),
  };
}

/** What the branch has activated, and how it differs from the master catalog. */
export async function loadBranchStates(db: Db, branchId: string): Promise<BranchProductState[]> {
  const rows = await db.select().from(branchProducts).where(eq(branchProducts.branchId, branchId));
  const optionPrices = await db.select().from(branchOptionPrices).where(eq(branchOptionPrices.branchId, branchId));
  const optionToProduct = new Map<string, string>();
  if (optionPrices.length) {
    const joined = await db
      .select({ optionId: options.id, productId: optionGroups.productId })
      .from(options)
      .innerJoin(optionGroups, eq(options.groupId, optionGroups.id))
      .where(inArray(options.id, optionPrices.map((o) => o.optionId)));
    for (const j of joined) optionToProduct.set(j.optionId, j.productId);
  }
  return rows.map((r) => ({
    productId: r.productId,
    availability: r.availability,
    priceOverride: r.priceOverride,
    optionPriceOverrides: Object.fromEntries(
      optionPrices.filter((o) => optionToProduct.get(o.optionId) === r.productId).map((o) => [o.optionId, o.price]),
    ),
  }));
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
