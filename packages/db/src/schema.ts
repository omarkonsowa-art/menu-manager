import {
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const id = () => text("id").primaryKey();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

export const brands = pgTable("brands", {
  id: id(),
  slug: text("slug").notNull().unique(),
  nameEn: text("name_en").notNull(),
  nameAr: text("name_ar").notNull(),
  defaultLocale: text("default_locale").notNull().default("ar"),
  currency: text("currency").notNull().default("EGP"),
  theme: jsonb("theme").notNull(),
  /** Optional banner shown on every menu of the brand, e.g. "test prices". */
  notice: jsonb("notice"),
  createdAt: createdAt(),
});

export const branches = pgTable(
  "branches",
  {
    id: id(),
    brandId: text("brand_id").notNull().references(() => brands.id),
    slug: text("slug").notNull(),
    nameEn: text("name_en").notNull(),
    nameAr: text("name_ar").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("branches_brand_slug").on(t.brandId, t.slug)],
);

/** Master catalog: one row per product per brand. Branches never copy it. */
export const products = pgTable("products", {
  id: id(),
  brandId: text("brand_id").notNull().references(() => brands.id),
  nameEn: text("name_en").notNull(),
  nameAr: text("name_ar").notNull(),
  descriptionEn: text("description_en").notNull().default(""),
  descriptionAr: text("description_ar").notNull().default(""),
  /** Master price in minor units. Null = no price yet (import flags it). */
  price: integer("price"),
  imageUrl: text("image_url"),
  /** Stable key from the import source, so re-imports update rather than duplicate. */
  importKey: text("import_key"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const optionGroups = pgTable("option_groups", {
  id: id(),
  productId: text("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["size", "choice", "extra"] }).notNull(),
  nameEn: text("name_en").notNull(),
  nameAr: text("name_ar").notNull(),
  sort: integer("sort").notNull().default(0),
});

export const options = pgTable("options", {
  id: id(),
  groupId: text("group_id").notNull().references(() => optionGroups.id, { onDelete: "cascade" }),
  nameEn: text("name_en").notNull(),
  nameAr: text("name_ar").notNull(),
  price: integer("price").notNull().default(0),
  sort: integer("sort").notNull().default(0),
});

export const categories = pgTable("categories", {
  id: id(),
  brandId: text("brand_id").notNull().references(() => brands.id),
  nameEn: text("name_en").notNull(),
  nameAr: text("name_ar").notNull(),
  sort: integer("sort").notNull().default(0),
});

/** A product shown in a category. The same product can have several placements. */
export const placements = pgTable(
  "placements",
  {
    categoryId: text("category_id").notNull().references(() => categories.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
    sort: integer("sort").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.categoryId, t.productId] })],
);

/** A product activated in a branch, with that branch's availability and optional price override. */
export const branchProducts = pgTable(
  "branch_products",
  {
    branchId: text("branch_id").notNull().references(() => branches.id, { onDelete: "cascade" }),
    productId: text("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
    availability: text("availability", { enum: ["available", "sold_out", "hidden"] })
      .notNull()
      .default("available"),
    priceOverride: integer("price_override"),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.branchId, t.productId] })],
);

export const branchOptionPrices = pgTable(
  "branch_option_prices",
  {
    branchId: text("branch_id").notNull().references(() => branches.id, { onDelete: "cascade" }),
    optionId: text("option_id").notNull().references(() => options.id, { onDelete: "cascade" }),
    price: integer("price").notNull(),
  },
  (t) => [primaryKey({ columns: [t.branchId, t.optionId] })],
);

/** Printed QR codes point at a token, never at a menu version, so reprints are never needed. */
export const qrCodes = pgTable("qr_codes", {
  token: text("token").primaryKey(),
  branchId: text("branch_id").notNull().references(() => branches.id),
  label: text("label").notNull().default(""),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
});

export const publications = pgTable("publications", {
  id: id(),
  branchId: text("branch_id").notNull().references(() => branches.id),
  snapshotKey: text("snapshot_key").notNull(),
  contentHash: text("content_hash").notNull(),
  publishedBy: text("published_by").notNull(),
  createdAt: createdAt(),
});

export const importJobs = pgTable("import_jobs", {
  id: id(),
  brandId: text("brand_id").notNull().references(() => brands.id),
  fileName: text("file_name").notNull(),
  status: text("status", { enum: ["previewed", "accepted", "discarded"] }).notNull(),
  preview: jsonb("preview").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt(),
});

export const auditLog = pgTable("audit_log", {
  id: id(),
  actor: text("actor").notNull(),
  action: text("action").notNull(),
  entity: text("entity").notNull(),
  entityId: text("entity_id").notNull(),
  before: jsonb("before"),
  after: jsonb("after"),
  createdAt: createdAt(),
});
