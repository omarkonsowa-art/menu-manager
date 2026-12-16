import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgSchema,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/*
 * Crumb Core's own Postgres schema (vault: platform/Crumb Core build plan). The tenant tree,
 * people, access and audit tables moved here in step 6 (migration 0030). The views left under
 * their old names in public for that deploy were dropped in migration 0034.
 */
export const core = pgSchema("core");

const id = () => text("id").primaryKey();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

/** A customer account on the platform. TFG and Mabroom are one organization. */
export const organizations = core.table("organizations", {
  id: id(),
  name: text("name").notNull(),
  /** Suspended by the platform (PRD 18): every merchant user of the organization is refused until reactivated. */
  /**
   * deleted: purged by the platform. Only this row stays, as a tombstone: the name, when it was
   * purged and who asked for it. Everything else the organization had is gone.
   */
  status: text("status", { enum: ["active", "suspended", "deleted"] }).notNull().default("active"),
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  /** Platform account that suspended it. */
  suspendedBy: text("suspended_by"),
  suspensionReason: text("suspension_reason"),
  /** Whether the suspension decision also takes the public menu offline. The guest page reads this. */
  suspensionHidesMenu: boolean("suspension_hides_menu").notNull().default(false),
  /**
   * Deletion scheduled by a super admin (only while suspended): everything is purged at this time
   * unless it is cancelled first. Null when no deletion is pending.
   */
  deletionScheduledFor: timestamp("deletion_scheduled_for", { withTimezone: true }),
  deletionRequestedAt: timestamp("deletion_requested_at", { withTimezone: true }),
  /** Super admin who scheduled the deletion. Kept on the tombstone. */
  deletionRequestedBy: text("deletion_requested_by"),
  deletionReason: text("deletion_reason"),
  /** When the purge ran (status deleted). */
  purgedAt: timestamp("purged_at", { withTimezone: true }),
  /**
   * Brand and branch ids the organization had, kept on the tombstone so data held outside this
   * database's catalog tables (raw analytics events) can still be found and deleted. Ids only.
   */
  purgedScope: jsonb("purged_scope").$type<{ brandIds: string[]; branchIds: string[] }>(),
  createdAt: createdAt(),
});

export const brands = core.table("brands", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id),
  slug: text("slug").notNull().unique(),
  nameEn: text("name_en").notNull(),
  nameAr: text("name_ar").notNull(),
  defaultLocale: text("default_locale").notNull().default("ar"),
  currency: text("currency").notNull().default("EGP"),
  theme: jsonb("theme").notNull(),
  /** Optional banner shown on every menu of the brand, e.g. "test prices". */
  notice: jsonb("notice"),
  /** Draft design (template, layout, branding; see @menu/core design.ts). Null until first saved. Guests see it only once published. */
  design: jsonb("design"),
  /** Goes up on every design save; saves must name the revision they started from. */
  designRevision: integer("design_revision").notNull().default(0),
  /** The brand kit: colour palettes and fonts that Menu Design picks from (see @menu/core brand-kit.ts). Null until first saved. */
  brandKit: jsonb("brand_kit"),
  /** The brand QR opens a page where guests pick a branch. Off by default; branch QR codes never go through it. */
  branchPicker: boolean("branch_picker").notNull().default(false),
  /** Random token in the brand QR's link, made the first time the picker is switched on and kept after, so printed codes stay valid. */
  pickerToken: text("picker_token").unique(),
  createdAt: createdAt(),
});

/**
 * Each brand design published to guests, numbered v1, v2, … per brand. The newest is the brand's
 * published design: a branch publishing its menu for the first time starts from it, and a normal
 * branch publish never takes the draft design (that only goes out through "Publish design").
 */
export const designVersions = pgTable(
  "design_versions",
  {
    id: id(),
    brandId: text("brand_id").notNull().references(() => brands.id),
    version: integer("version").notNull(),
    /** Template, layout and branding, as in brands.design. Banners are content and aren't kept here. */
    design: jsonb("design").notNull(),
    /** Draft revision it was published from. */
    revision: integer("revision").notNull(),
    publishedBy: text("published_by").notNull(),
    /** Branches it was sent to. */
    branchIds: jsonb("branch_ids").$type<string[]>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("design_versions_brand_version").on(t.brandId, t.version)],
);

/**
 * A design scheduled to go live on chosen branches at a set time (a Ramadan theme, say), and
 * optionally to end, when each branch goes back to the design it had before. The design is locked
 * when scheduled; banners stay content and go out as they are when it runs.
 */
export const designSchedules = pgTable("design_schedules", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id),
  brandId: text("brand_id").notNull().references(() => brands.id),
  name: text("name").notNull().default(""),
  /** Template, layout and branding, as in brands.design, when it was scheduled. */
  design: jsonb("design").notNull(),
  branchIds: jsonb("branch_ids").$type<string[]>().notNull(),
  startAt: timestamp("start_at", { withTimezone: true }).notNull(),
  /** Null: it stays until the next design is published. */
  endAt: timestamp("end_at", { withTimezone: true }),
  scheduledBy: text("scheduled_by").notNull(),
  /** "starting"/"ending" while a runner holds it; claims are conditional updates, so only one runner acts. */
  status: text("status", { enum: ["scheduled", "starting", "live", "ending", "done", "failed", "cancelled"] }).notNull().default("scheduled"),
  /** The design version it went live as. */
  version: integer("version"),
  /** Each branch's design before it went live (null: the template defaults), to go back to at the end. */
  previous: jsonb("previous").$type<Record<string, unknown>>(),
  /** Why it failed or was cancelled, or which branches kept a design published since. */
  reason: text("reason").notNull().default(""),
  cancelledBy: text("cancelled_by"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/**
 * The brand's media library: images uploaded once and picked again for logos, banners and page
 * backgrounds. The file itself is in R2 under media/<brandId>/<hash>, named by its bytes, so the
 * same image uploaded twice is one row. Archiving hides it here; the file stays, because earlier
 * publications may still show it.
 */
export const brandMedia = pgTable(
  "brand_media",
  {
    id: id(),
    brandId: text("brand_id").notNull().references(() => brands.id),
    folder: text("folder", { enum: ["logos", "banners", "backgrounds", "decorative"] }).notNull(),
    name: text("name").notNull().default(""),
    /** Its path on the guest site, as a design or banner stores it: /media/<brandId>/<hash>.<ext>. */
    path: text("path").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    bytes: integer("bytes").notNull(),
    uploadedBy: text("uploaded_by").notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("brand_media_brand_path").on(t.brandId, t.path)],
);

/** Promotional banners (one slide each). Draft until a branch publishes. */
export const banners = pgTable("banners", {
  id: id(),
  brandId: text("brand_id").notNull().references(() => brands.id),
  /** Empty: every branch of the brand. */
  branchIds: jsonb("branch_ids").$type<string[]>().notNull(),
  kicker: jsonb("kicker").notNull(),
  headline: jsonb("headline").notNull(),
  meta: jsonb("meta").notNull(),
  badge: text("badge").notNull().default(""),
  imageUrl: text("image_url"),
  style: text("style", { enum: ["highlight", "deep", "warm"] }).notNull().default("highlight"),
  categoryId: text("category_id"),
  promotionId: text("promotion_id"),
  schedule: jsonb("schedule"),
  sort: integer("sort").notNull().default(0),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const branches = core.table(
  "branches",
  {
    id: id(),
    brandId: text("brand_id").notNull().references(() => brands.id),
    slug: text("slug").notNull(),
    nameEn: text("name_en").notNull(),
    nameAr: text("name_ar").notNull(),
    /** The publication guests see now (moves on publish and rollback). Changes are measured against it. */
    livePublicationId: text("live_publication_id"),
    /** IANA timezone menu and promotion schedules are read in. */
    timezone: text("timezone").notNull().default("Africa/Cairo"),
    /** Optional contact guests see when nothing on the menu is available (and on the branch picker). */
    phone: text("phone"),
    whatsapp: text("whatsapp"),
    /** Guest Wi-Fi shown on the menu, and opening hours as plain text per language. Null: not shown. */
    wifiName: text("wifi_name"),
    wifiPassword: text("wifi_password"),
    hoursEn: text("hours_en"),
    hoursAr: text("hours_ar"),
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
  /** Badges the merchant set: new, bestseller, spicy (see BADGES in @menu/core). */
  badges: jsonb("badges").$type<string[]>().notNull().default([]),
  /** Dietary attributes the merchant set, e.g. vegetarian (see DIETARY in @menu/core). Never inferred. */
  dietary: jsonb("dietary").$type<string[]>().notNull().default([]),
  /** Uploaded photo (DishPhoto from @menu/core): its files in R2 and focal point. imageUrl then holds its medium size. */
  photo: jsonb("photo"),
  /** When the dish is offered (see @menu/core schedule.ts), for every branch in its own timezone. Null = always. */
  schedule: jsonb("schedule"),
  /** Stable key from the import source, so re-imports update rather than duplicate. */
  importKey: text("import_key"),
  /** Internal stock code and POS item reference. Never shown to guests. */
  sku: text("sku"),
  posRef: text("pos_ref"),
  /** Archived dishes keep their id (history, analytics) but leave every branch menu on its next publish. */
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const optionGroups = pgTable("option_groups", {
  id: id(),
  productId: text("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["size", "choice", "extra"] }).notNull(),
  nameEn: text("name_en").notNull(),
  nameAr: text("name_ar").notNull(),
  /** Fewest and most options a guest picks. Null: the kind's default (see groupLimits in @menu/core). Ignored for sizes. */
  minChoices: integer("min_choices"),
  maxChoices: integer("max_choices"),
  sort: integer("sort").notNull().default(0),
});

export const options = pgTable("options", {
  id: id(),
  groupId: text("group_id").notNull().references(() => optionGroups.id, { onDelete: "cascade" }),
  nameEn: text("name_en").notNull(),
  nameAr: text("name_ar").notNull(),
  price: integer("price").notNull().default(0),
  sort: integer("sort").notNull().default(0),
  /** POS item reference (e.g. a Deyafa item code), so POS imports and exports find this option. Never shown to guests. */
  posRef: text("pos_ref"),
});

export const categories = pgTable("categories", {
  id: id(),
  brandId: text("brand_id").notNull().references(() => brands.id),
  nameEn: text("name_en").notNull(),
  nameAr: text("name_ar").notNull(),
  sort: integer("sort").notNull().default(0),
  /** Archived sections keep their placements, so restoring one brings its dishes back. */
  archivedAt: timestamp("archived_at", { withTimezone: true }),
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

/**
 * A brand menu such as Breakfast, Lunch or Ramadan: a named, ordered set of sections. Branches
 * run it on their own schedule (branch_menus). Archived menus stay for history.
 */
export const menus = pgTable("menus", {
  id: id(),
  brandId: text("brand_id").notNull().references(() => brands.id),
  nameEn: text("name_en").notNull(),
  nameAr: text("name_ar").notNull(),
  /** Section ids in display order. */
  categoryIds: jsonb("category_ids").$type<string[]>().notNull(),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** A menu as one branch runs it. */
export const branchMenus = pgTable(
  "branch_menus",
  {
    branchId: text("branch_id").notNull().references(() => branches.id, { onDelete: "cascade" }),
    menuId: text("menu_id").notNull().references(() => menus.id, { onDelete: "cascade" }),
    /** Higher shows first when several menus are on. */
    priority: integer("priority").notNull().default(0),
    /** Shown when no other menu is on. Every branch with scheduled menus needs one. */
    fallback: boolean("fallback").notNull().default(false),
    /** Schedule (see @menu/core schedule.ts), or null for always. */
    schedule: jsonb("schedule"),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.branchId, t.menuId] })],
);

/**
 * A promotion on a brand's dishes for chosen branches (or all of them). It is part of each
 * branch's draft, so it reaches guests only through a publish, with approval when the rules ask.
 */
export const promotions = pgTable("promotions", {
  id: id(),
  brandId: text("brand_id").notNull().references(() => brands.id),
  nameEn: text("name_en").notNull(),
  nameAr: text("name_ar").notNull(),
  kind: text("kind", { enum: ["fixed_price", "percent_off", "amount_off"] }).notNull(),
  /** Minor units for fixed_price and amount_off; percent for percent_off. */
  value: integer("value").notNull(),
  priority: integer("priority").notNull().default(0),
  schedule: jsonb("schedule"),
  allowZeroPrice: boolean("allow_zero_price").notNull().default(false),
  /** Every branch of the brand, including ones opened later. Otherwise only branchIds. */
  allBranches: boolean("all_branches").notNull().default(false),
  branchIds: jsonb("branch_ids").$type<string[]>().notNull(),
  productIds: jsonb("product_ids").$type<string[]>().notNull(),
  categoryIds: jsonb("category_ids").$type<string[]>().notNull(),
  optionIds: jsonb("option_ids").$type<string[]>().notNull(),
  /** Archived promotions leave each branch's menu on its next publish. */
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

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
    /** Sold out "for today only": back to available at this moment (the branch's next midnight). */
    soldOutUntil: timestamp("sold_out_until", { withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.branchId, t.productId] }), index("branch_products_sold_out_until").on(t.soldOutUntil)],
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

/** A size, choice or extra sold out or hidden at one branch. No row: available. */
export const branchOptionAvailability = pgTable(
  "branch_option_availability",
  {
    branchId: text("branch_id").notNull().references(() => branches.id, { onDelete: "cascade" }),
    optionId: text("option_id").notNull().references(() => options.id, { onDelete: "cascade" }),
    availability: text("availability", { enum: ["sold_out", "hidden"] }).notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.branchId, t.optionId] })],
);

/** Printed QR codes point at a token, never at a menu version, so reprints are never needed. */
export const qrCodes = pgTable("qr_codes", {
  token: text("token").primaryKey(),
  branchId: text("branch_id").notNull().references(() => branches.id),
  label: text("label").notNull().default(""),
  /** Table number or name for a code on one table; null for a code for the whole branch (door, flyer). */
  table: text("table"),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
}, (t) => [
  // At most one active code per table, so a printed table card is never ambiguous.
  uniqueIndex("qr_codes_active_table").on(t.branchId, t.table).where(sql`${t.active} and ${t.table} is not null`),
]);

/**
 * A multi-brand QR code for one location where an organization runs several brands side by side (a
 * food court, a shared building). It opens a page where guests choose a brand, then that brand's
 * branch menu. Optional and organization-level; branch and table codes never pass through it.
 */
export const placeCodes = pgTable("place_codes", {
  token: text("token").primaryKey(),
  organizationId: text("organization_id").notNull().references(() => organizations.id),
  label: text("label").notNull().default(""),
  /** The branches it lists, in the order guests see their brands. At most one branch per brand. */
  branchIds: jsonb("branch_ids").$type<string[]>().notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: createdAt(),
});

export const publications = pgTable("publications", {
  id: id(),
  branchId: text("branch_id").notNull().references(() => branches.id),
  snapshotKey: text("snapshot_key").notNull(),
  contentHash: text("content_hash").notNull(),
  publishedBy: text("published_by").notNull(),
  /**
   * "full" publishes everything in the draft; "availability" only applies sold-out/hidden changes
   * to the live menu; "design" only the brand's design; "rollback" brings back an earlier
   * publication (restoredFrom) as a new version.
   */
  kind: text("kind", { enum: ["full", "availability", "design", "rollback"] }).notNull().default("full"),
  restoredFrom: text("restored_from"),
  /** The catalog and branch data the snapshot was built from, so later changes can be compared against it. */
  source: jsonb("source"),
  /** Approval request this publication carried, or null when none was needed or the publisher self-approved. */
  approvalRequestId: text("approval_request_id"),
  selfApproved: boolean("self_approved").notNull().default(false),
  createdAt: createdAt(),
});

export const importJobs = pgTable("import_jobs", {
  id: id(),
  brandId: text("brand_id").notNull().references(() => brands.id),
  fileName: text("file_name").notNull(),
  /** failed: the AI extraction gave up (the attempts it made are still costed here). undone: accepted, then undone (preview.applied says what it changed). */
  status: text("status", { enum: ["previewed", "accepted", "discarded", "failed", "undone"] }).notNull(),
  preview: jsonb("preview").notNull(),
  /**
   * xlsx, ai for PDFs and photos read by Claude, deyafa for a Deyafa POS menu export (.xls), or
   * translate for missing translations suggested by Claude (no file: kept here so its cost counts).
   */
  kind: text("kind", { enum: ["xlsx", "ai", "deyafa", "translate"] }).notNull().default("xlsx"),
  /** SHA-256 of the uploaded file. */
  fileHash: text("file_hash"),
  aiModel: text("ai_model"),
  aiAttempts: integer("ai_attempts").notNull().default(0),
  aiInputTokens: integer("ai_input_tokens").notNull().default(0),
  aiOutputTokens: integer("ai_output_tokens").notNull().default(0),
  /** What the job cost, in millionths of a US dollar. 0 for spreadsheets and reused results. */
  aiCostMicroUsd: integer("ai_cost_micro_usd").notNull().default(0),
  /** The result was reused from an earlier extraction of the same file, so nothing was paid. */
  aiCached: boolean("ai_cached").notNull().default(false),
  error: text("error"),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt(),
});

/**
 * AI extraction results, reused when the same file is imported again in the same organization
 * with the same model and prompt, so a file is never paid for twice.
 */
export const aiExtractions = pgTable(
  "ai_extractions",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    fileHash: text("file_hash").notNull(),
    model: text("model").notNull(),
    promptVersion: text("prompt_version").notNull(),
    result: jsonb("result").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("ai_extractions_key").on(t.organizationId, t.fileHash, t.model, t.promptVersion)],
);

/**
 * Append-only: a database trigger refuses UPDATE and DELETE (migration 0003). The one exception is
 * the organization purge, which deletes that organization's rows in a transaction that sets
 * `menu.audit_purge_org` to its id (migration 0013).
 */
export const auditLog = core.table("audit_log", {
  id: id(),
  /** Null for platform-level actions (creating organizations or admins). */
  organizationId: text("organization_id"),
  actor: text("actor").notNull(),
  actorKind: text("actor_kind", { enum: ["merchant", "platform", "system"] }).notNull().default("system"),
  /** Brand and branch the entry concerns, so brand and branch managers can read their own part of the log. */
  brandId: text("brand_id"),
  branchId: text("branch_id"),
  action: text("action").notNull(),
  entity: text("entity").notNull(),
  entityId: text("entity_id").notNull(),
  before: jsonb("before"),
  after: jsonb("after"),
  createdAt: createdAt(),
}, (t) => [
  index("audit_log_org_time").on(t.organizationId, t.createdAt),
  index("audit_log_branch_time").on(t.branchId, t.createdAt),
  index("audit_log_brand_time").on(t.brandId, t.createdAt),
]);

/**
 * Everyone who signs in. Platform accounts (super admin, platform admin) have no organization and
 * can only use the platform console; merchant accounts belong to exactly one organization and get
 * their access from grants.
 */
export const users = core.table("users", {
  id: id(),
  /** Stored lower-case. */
  email: text("email").notNull().unique(),
  name: text("name").notNull().default(""),
  kind: text("kind", { enum: ["merchant", "platform"] }).notNull(),
  platformRole: text("platform_role", { enum: ["super_admin", "platform_admin"] }),
  organizationId: text("organization_id").references(() => organizations.id),
  /** Null until the person accepts their invitation and sets a password. */
  passwordHash: text("password_hash"),
  /** Two-step sign-in: the authenticator app's secret (base32), set when setup starts; on once enabledAt is set. */
  totpSecret: text("totp_secret"),
  totpEnabledAt: timestamp("totp_enabled_at", { withTimezone: true }),
  /** The last 30-second step a code was accepted for, so one code can't be used twice. */
  totpLastStep: integer("totp_last_step"),
  /** Hashes of the unused one-time recovery codes. */
  recoveryCodes: jsonb("recovery_codes").$type<string[]>(),
  status: text("status", { enum: ["invited", "active", "disabled"] }).notNull().default("invited"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** A named bundle of capabilities, defined per organization. Starter roles are created with the organization. */
export const roles = core.table(
  "roles",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    /** Starter template key (owner, brand_manager, ...) or null for a custom role. */
    starterKey: text("starter_key"),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    capabilities: jsonb("capabilities").$type<string[]>().notNull(),
    /** The Owner role cannot be edited, and is only granted from the platform console. */
    locked: boolean("locked").notNull().default(false),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("roles_org_name").on(t.organizationId, t.name)],
);

/** One role applied to one scope for one person. */
export const grants = core.table("grants", {
  id: id(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  organizationId: text("organization_id").notNull().references(() => organizations.id),
  roleId: text("role_id").notNull().references(() => roles.id),
  scopeType: text("scope_type", { enum: ["organization", "brand", "branch"] }).notNull(),
  /** Organization, brand or branch id, matching scopeType. */
  scopeId: text("scope_id").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt(),
});

/** Signed-in sessions. Only a hash of the token is stored. */
export const sessions = core.table("sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/** One-time links sent by email: invitations and password resets. Only a hash is stored. */
export const emailTokens = pgTable("email_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  purpose: text("purpose", { enum: ["invite", "reset"] }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/**
 * Per-category approval rules. The most specific row wins (branch, then brand, then organization);
 * with no row, the defaults in the API apply.
 */
export const approvalPolicies = pgTable(
  "approval_policies",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    category: text("category").notNull(),
    scopeType: text("scope_type", { enum: ["organization", "brand", "branch"] }).notNull(),
    scopeId: text("scope_id").notNull(),
    required: boolean("required").notNull(),
    /** Lets the person who made the change approve it. Owners may always approve their own changes. */
    allowSelfApproval: boolean("allow_self_approval").notNull().default(false),
    updatedBy: text("updated_by").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("approval_policies_scope").on(t.organizationId, t.category, t.scopeType, t.scopeId)],
);

/** A request to approve one branch's pending changes, tied to the exact content it was made for. */
export const approvalRequests = pgTable("approval_requests", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id),
  branchId: text("branch_id").notNull().references(() => branches.id),
  /** "publish" approves the branch draft; "rollback" approves going back to targetPublicationId. */
  kind: text("kind", { enum: ["publish", "rollback"] }).notNull().default("publish"),
  targetPublicationId: text("target_publication_id"),
  /**
   * Publish: hash of the draft (without availability) when requested; any later edit changes it and
   * the approval no longer applies. Rollback: hash of the live and target publications, so a publish
   * in between makes it stale.
   */
  changeHash: text("change_hash").notNull(),
  categories: jsonb("categories").$type<string[]>().notNull(),
  changes: jsonb("changes").notNull(),
  status: text("status", { enum: ["pending", "approved", "rejected", "stale", "published"] }).notNull().default("pending"),
  note: text("note").notNull().default(""),
  requestedBy: text("requested_by").notNull(),
  decidedBy: text("decided_by"),
  decidedAt: timestamp("decided_at", { withTimezone: true }),
  reason: text("reason").notNull().default(""),
  createdAt: createdAt(),
});

/**
 * In-app inbox (permissions plan, section 8). Every notification lands here whatever the person's
 * email preference, so the inbox is the reliable record of what they were told.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    /** Null for platform-level notices. */
    organizationId: text("organization_id").references(() => organizations.id),
    /** Event type, e.g. "approval.requested" or "access.granted". */
    event: text("event").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    /** Path in the dashboard to open, e.g. /approvals/apr_… */
    link: text("link"),
    branchId: text("branch_id"),
    /** What the notice is about (approval request, grant, publication...). */
    entity: text("entity"),
    entityId: text("entity_id"),
    /** Who caused it, when it was a person. */
    actor: text("actor"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("notifications_user_time").on(t.userId, t.createdAt)],
);

/** Per-person email choice for one event type. No row means email is on; the inbox is always on. */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    email: boolean("email").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.event] })],
);

/**
 * Temporary, read-only access an Owner gives a platform admin to help with their organization
 * (permissions plan, section 7). Always expires: 3 days by default, 14 at most (D7). The admin reads
 * as themselves; nobody can act as a restaurant person.
 */
export const supportGrants = pgTable(
  "support_grants",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    /** The platform account given access (users.kind = "platform"). */
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    scopeType: text("scope_type", { enum: ["organization", "brand", "branch"] }).notNull(),
    /** Organization, brand or branch id, matching scopeType. */
    scopeId: text("scope_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: text("revoked_by"),
    /** Why support was asked for; shown to the admin and kept in the log. */
    note: text("note").notNull().default(""),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("support_grants_user").on(t.userId, t.organizationId)],
);

/**
 * A branch publish set for a later time (PRD section 10). The draft is locked when it is scheduled:
 * `source` is exactly what goes live, so edits made afterwards stay in the draft for a later publish.
 * Permissions, the approval and the menu's problems are checked again when it runs.
 */
export const scheduledReleases = pgTable(
  "scheduled_releases",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    branchId: text("branch_id").notNull().references(() => branches.id),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    /** The draft as it was when scheduled (sold-out states are refreshed when it runs). */
    source: jsonb("source").notNull(),
    /** Approval hash of `source`, so the approval it relies on can be matched when it runs. */
    changeHash: text("change_hash").notNull(),
    /** The approved request it relies on, or null when none was needed or the scheduler approved it themselves. */
    approvalRequestId: text("approval_request_id"),
    selfApproved: boolean("self_approved").notNull().default(false),
    scheduledBy: text("scheduled_by").notNull(),
    /** "running" while a runner holds it; the claim is a conditional update, so only one runner publishes it. */
    status: text("status", { enum: ["scheduled", "running", "published", "late_published", "failed", "cancelled"] }).notNull().default("scheduled"),
    /** Why it failed or was cancelled, or how late it ran. */
    reason: text("reason").notNull().default(""),
    publicationId: text("publication_id"),
    cancelledBy: text("cancelled_by"),
    ranAt: timestamp("ran_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("scheduled_releases_due").on(t.status, t.scheduledAt), index("scheduled_releases_branch").on(t.branchId, t.scheduledAt)],
);

/**
 * Feature suggestions people send from Your account. Only super admins read them, in the platform
 * console, most important first. Deleting an organization deletes its people's suggestions.
 */
export const featureSuggestions = pgTable(
  "feature_suggestions",
  {
    id: id(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    /** Null when a platform admin sent it. */
    organizationId: text("organization_id").references(() => organizations.id),
    title: text("title").notNull(),
    details: text("details").notNull().default(""),
    importance: text("importance", { enum: ["low", "medium", "high", "urgent"] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("feature_suggestions_user_time").on(t.userId, t.createdAt)],
);

/** POS systems menus are imported from and exported to. Each has a reader/writer in @menu/importer. */
export const POS_PROVIDERS = ["deyafa", "foodics"] as const;

/**
 * POS menu files an organization uploaded (e.g. Deyafa .xls exports). The latest one per POS is the
 * template prices are written back into, so every column the POS needs comes back exactly as it was.
 */
export const posFiles = pgTable(
  "pos_files",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    pos: text("pos", { enum: POS_PROVIDERS }).notNull(),
    fileName: text("file_name").notNull(),
    fileHash: text("file_hash").notNull(),
    /** R2 key of the original file. */
    fileKey: text("file_key").notNull(),
    uploadedBy: text("uploaded_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("pos_files_org_time").on(t.organizationId, t.pos, t.createdAt)],
);

/**
 * Which branch and sales channel each POS price list belongs to (Deyafa: OrderChannelsPrice). Lists
 * with no branch are left untouched on export. Channel: "dine_in" (the guest menu's prices) or a
 * delivery channel slug such as "talabat" or "breadfast".
 */
export const posPriceLists = pgTable(
  "pos_price_lists",
  {
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    pos: text("pos", { enum: POS_PROVIDERS }).notNull(),
    listId: text("list_id").notNull(),
    name: text("name").notNull(),
    branchId: text("branch_id").references(() => branches.id, { onDelete: "set null" }),
    channel: text("channel").notNull().default("dine_in"),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.pos, t.listId] })],
);

/**
 * POS codes merged into another code's option on import (Foodics repeats the same choices as
 * "1st Sandwich", "2nd Sandwich"...). Exports write the kept code's price to every alias too.
 */
export const posCodeAliases = pgTable(
  "pos_code_aliases",
  {
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    pos: text("pos", { enum: POS_PROVIDERS }).notNull(),
    code: text("code").notNull(),
    keptCode: text("kept_code").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.pos, t.code] })],
);

/**
 * Prices for other sales channels (delivery apps such as Talabat or Breadfast) per branch, for a dish
 * (optionId "") or one of its options. Kept for the POS only: guests always see the dine-in price.
 */
export const channelPrices = pgTable(
  "channel_prices",
  {
    branchId: text("branch_id").notNull().references(() => branches.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    productId: text("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
    /** "" for the dish itself, otherwise the option id (not a foreign key, so it can be part of the key). */
    optionId: text("option_id").notNull().default(""),
    price: integer("price").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.branchId, t.channel, t.productId, t.optionId] })],
);

/*
 * Crumb Core (vault: platform/Crumb Core build plan, step 2). Shared tables every Crumb module
 * reads, in their own Postgres schema. Only new tables so far: the menu doesn't read them yet,
 * and the organization, brand and branch tables above stay where they are until a later step.
 */

/** Optional operating group inside an organization, holding shared resources (fleet, warehouse, central kitchen). */
export const coreGroups = core.table("groups", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id),
  nameEn: text("name_en").notNull(),
  nameAr: text("name_ar").notNull(),
  createdAt: createdAt(),
});

/** Which group a brand belongs to. Brands without a row belong to no group. */
export const coreBrandGroups = core.table("brand_groups", {
  brandId: text("brand_id").primaryKey().references(() => brands.id, { onDelete: "cascade" }),
  groupId: text("group_id").notNull().references(() => coreGroups.id, { onDelete: "cascade" }),
});

/** A physical site. Several brands' branches can share one (multi-brand and cloud kitchens). */
export const coreLocations = core.table("locations", {
  id: id(),
  organizationId: text("organization_id").notNull().references(() => organizations.id),
  groupId: text("group_id").references(() => coreGroups.id),
  nameEn: text("name_en").notNull(),
  nameAr: text("name_ar").notNull(),
  address: text("address"),
  lat: doublePrecision("lat"),
  lng: doublePrecision("lng"),
  timezone: text("timezone").notNull().default("Africa/Cairo"),
  createdAt: createdAt(),
});

/** Which location a branch operates at. */
export const coreBranchLocations = core.table("branch_locations", {
  branchId: text("branch_id").primaryKey().references(() => branches.id, { onDelete: "cascade" }),
  locationId: text("location_id").notNull().references(() => coreLocations.id, { onDelete: "cascade" }),
});

/** Anyone who works for the organization. A dashboard account is optional: drivers and cooks may only use devices. */
export const coreStaff = core.table(
  "staff",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    phone: text("phone"),
    status: text("status", { enum: ["active", "inactive"] }).notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("staff_org").on(t.organizationId), uniqueIndex("staff_user").on(t.userId)],
);

export const coreStaffBranches = core.table(
  "staff_branches",
  {
    staffId: text("staff_id").notNull().references(() => coreStaff.id, { onDelete: "cascade" }),
    branchId: text("branch_id").notNull().references(() => branches.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.staffId, t.branchId] })],
);

/** Crumb modules an organization has switched on (see MODULES in @crumb/core). Core is always on and has no row. */
export const coreModuleActivations = core.table(
  "module_activations",
  {
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    module: text("module").notNull(),
    active: boolean("active").notNull().default(true),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.module] })],
);

/**
 * Inherited settings: a value set at organization, group, brand or branch level, read with
 * resolveSetting() from @crumb/core. A value with `until` is a temporary override.
 */
export const coreSettings = core.table(
  "settings",
  {
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    key: text("key").notNull(),
    level: text("level", { enum: ["organization", "group", "brand", "branch"] }).notNull(),
    /** Id of the organization, group, brand or branch, matching level. */
    scopeId: text("scope_id").notNull(),
    value: jsonb("value").notNull(),
    until: timestamp("until", { withTimezone: true }),
    updatedBy: text("updated_by").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.key, t.level, t.scopeId] }), index("settings_org_key").on(t.organizationId, t.key)],
);

/**
 * The Crumb event log (CrumbEvent in @crumb/core): append-only, written in the same transaction
 * as the change it records, then relayed to subscribers. relayedAt stays null until it is.
 */
export const coreEvents = core.table(
  "events",
  {
    id: id(),
    organizationId: text("organization_id").notNull(),
    brandId: text("brand_id"),
    branchId: text("branch_id"),
    type: text("type").notNull(),
    entityId: text("entity_id").notNull(),
    source: text("source").notNull(),
    actorKind: text("actor_kind", { enum: ["user", "staff", "system", "integration"] }).notNull(),
    actorId: text("actor_id").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    metadata: jsonb("metadata").notNull().default({}),
    reason: text("reason"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    relayedAt: timestamp("relayed_at", { withTimezone: true }),
  },
  (t) => [
    index("events_org_time").on(t.organizationId, t.occurredAt),
    index("events_entity_time").on(t.entityId, t.occurredAt),
    index("events_unrelayed").on(t.occurredAt).where(sql`${t.relayedAt} is null`),
  ],
);

/** A guest who ordered, one per organization and phone number. Shared context for Dispatch, Care and loyalty later. */
export const coreCustomers = core.table(
  "customers",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    name: text("name"),
    phone: text("phone"),
    /** Digits only with the country code (e.g. 201001234567), so the same person matches across sources. */
    phoneKey: text("phone_key"),
    email: text("email"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("customers_org_phone").on(t.organizationId, t.phoneKey)],
);

/**
 * A one-time sign-in code for the guest apps, sent by SMS or WhatsApp. Only a hash is stored. A newer
 * code replaces older unused ones; a code dies after a few wrong tries or ten minutes.
 */
export const coreCustomerCodes = core.table(
  "customer_codes",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    /** Same form as customers.phone_key: digits with the country code. */
    phoneKey: text("phone_key").notNull(),
    codeHash: text("code_hash").notNull(),
    channel: text("channel", { enum: ["sms", "whatsapp", "test"] }).notNull(),
    /** Who asked, to cap codes per address (SMS costs money). */
    ip: text("ip"),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("customer_codes_phone").on(t.organizationId, t.phoneKey, t.createdAt), index("customer_codes_ip").on(t.ip, t.createdAt)],
);

/**
 * A guest's phone the apps may send push notifications to (Expo push token), saved when the guest
 * turns notifications on in the app. Set disabledAt once the push service says the token is gone.
 */
export const coreCustomerDevices = core.table(
  "customer_devices",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    platform: text("platform").$type<"ios" | "android">().notNull(),
    lang: text("lang").$type<"ar" | "en">().notNull().default("ar"),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("customer_devices_token").on(t.customerId, t.token)],
);

/** A guest app sign-in. Only the token's SHA-256 is stored, like staff sessions. */
export const coreCustomerSessions = core.table(
  "customer_sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("customer_sessions_customer").on(t.customerId)],
);

export const coreAddresses = core.table("addresses", {
  id: id(),
  customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
  text: text("text").notNull(),
  area: text("area"),
  lat: doublePrecision("lat"),
  lng: doublePrecision("lng"),
  notes: text("notes"),
  createdAt: createdAt(),
});

/**
 * A Crumb order: one per order in its source (Foodics, Deyafa, phone...). Commercial state only;
 * kitchen, delivery, assignment and run states live in their own modules (Dispatch PRD section 74).
 * Money in minor units.
 */
export const coreOrders = core.table(
  "orders",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    branchId: text("branch_id").notNull().references(() => branches.id),
    source: text("source").notNull(),
    /** The order's id in its source, so a re-import updates the same order. */
    externalRef: text("external_ref").notNull(),
    channel: text("channel", { enum: ["delivery", "pickup", "dine_in"] }).notNull(),
    commercialState: text("commercial_state", { enum: ["pending", "accepted", "cancelled", "completed"] }).notNull().default("accepted"),
    customerId: text("customer_id").references(() => coreCustomers.id, { onDelete: "set null" }),
    addressId: text("address_id").references(() => coreAddresses.id, { onDelete: "set null" }),
    subtotal: integer("subtotal").notNull(),
    discount: integer("discount").notNull().default(0),
    deliveryFee: integer("delivery_fee").notNull().default(0),
    total: integer("total").notNull(),
    paymentType: text("payment_type", { enum: ["cash", "card", "online", "other"] }),
    notes: text("notes"),
    placedAt: timestamp("placed_at", { withTimezone: true }).notNull(),
    /** When the customer asked for it, for an order placed ahead; null means as soon as possible. */
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("orders_org_source_ref").on(t.organizationId, t.source, t.externalRef), index("orders_branch_time").on(t.branchId, t.placedAt)],
);

/**
 * A guest paying online (card, wallet, Apple Pay) through a payment provider (Paymob, or "test" on
 * staging). The order isn't recorded until the provider confirms the money: until then the priced
 * order waits here (draft), so the kitchen, the branch board and Dispatch never see an unpaid order.
 * Once paid, orderId points at the order, recorded with payment type online (no cash to collect).
 * Money in minor units.
 */
export const corePayments = core.table(
  "payments",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    branchId: text("branch_id").notNull().references(() => branches.id),
    /** The order, once the payment is confirmed and the order recorded. */
    orderId: text("order_id").references(() => coreOrders.id, { onDelete: "set null" }),
    provider: text("provider").notNull(),
    state: text("state", { enum: ["pending", "paid", "failed", "refunded"] }).notNull().default("pending"),
    amount: integer("amount").notNull(),
    currency: text("currency").notNull().default("EGP"),
    /** The provider's reference for this checkout (Paymob's order id), to match its callbacks. */
    providerRef: text("provider_ref"),
    /** The provider's transaction id once paid, for refunds and reconciling settlements. */
    transactionRef: text("transaction_ref"),
    /** How it was paid, as the provider says (card, wallet, apple_pay), for reports. */
    method: text("method"),
    /** Guest's phone (phoneKey), to limit how many checkouts one phone opens. */
    phoneKey: text("phone_key"),
    /** The priced order to record once paid (online-orders.ts PaymentDraft). */
    draft: jsonb("draft").notNull(),
    failureReason: text("failure_reason"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    /** Given back so far, minor units. State turns refunded once it reaches amount. */
    refunded: integer("refunded").notNull().default(0),
    /** Each refund: by staff here (by = user id) or seen in the provider's callbacks (by null). ref = the provider's refund transaction. */
    refunds: jsonb("refunds").$type<{ ref: string; amount: number; at: string; by: string | null; reason: string | null }[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("payments_provider_ref").on(t.provider, t.providerRef),
    index("payments_org_phone_time").on(t.organizationId, t.phoneKey, t.createdAt),
    index("payments_order").on(t.orderId),
  ],
);

/**
 * A guest's card kept by the payment provider (Paymob card token), so they can pay with it again
 * without typing it. We hold only the provider's token and what the guest needs to recognise the
 * card (brand, last 4, expiry); the token is useless without our secret key. removedAt: the guest
 * took it off their account.
 */
export const coreSavedCards = core.table(
  "saved_cards",
  {
    id: id(),
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    token: text("token").notNull(),
    brand: text("brand"),
    last4: text("last4").notNull(),
    expMonth: integer("exp_month"),
    expYear: integer("exp_year"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("saved_cards_token").on(t.provider, t.customerId, t.token), index("saved_cards_customer").on(t.customerId)],
);

export const coreOrderItems = core.table("order_items", {
  id: id(),
  orderId: text("order_id").notNull().references(() => coreOrders.id, { onDelete: "cascade" }),
  /** The Crumb item, when the source line matched one (by POS reference or SKU). */
  itemId: text("item_id").references(() => products.id, { onDelete: "set null" }),
  externalItemRef: text("external_item_ref"),
  name: text("name").notNull(),
  quantity: integer("quantity").notNull(),
  unitPrice: integer("unit_price").notNull(),
  /** Chosen sizes and extras: Crumb option id when matched, with the source's name and price. */
  options: jsonb("options").$type<{ optionId: string | null; externalRef: string | null; name: string; price: number }[]>().notNull().default([]),
  notes: text("notes"),
  sort: integer("sort").notNull().default(0),
});

/**
 * How far the branch is with an order that has no Dispatch delivery task (pickup, or delivery while
 * Dispatch is off): queued → preparing → ready → handed_off. Delivery orders keep this on their
 * Dispatch task. A row appears on the first change; no row means queued. Until Crumb Kitchen exists.
 */
export const coreOrderPrep = core.table(
  "order_prep",
  {
    orderId: text("order_id").primaryKey().references(() => coreOrders.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").notNull().references(() => organizations.id),
    branchId: text("branch_id").notNull().references(() => branches.id),
    state: text("state", { enum: ["queued", "preparing", "ready", "handed_off", "cancelled"] }).notNull().default("queued"),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    handedOffAt: timestamp("handed_off_at", { withTimezone: true }),
    version: integer("version").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("order_prep_branch").on(t.branchId)],
);

/**
 * Order numbers staff read out and type into the POS: one sequence per organization and local day,
 * shared by every branch and by phone and WhatsApp orders, so a number is never reused within the
 * organization. Taken atomically (insert, or add one, returning the new number).
 */
export const coreOrderCounters = core.table(
  "order_counters",
  {
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    /** The ordering branch's local date, YYYY-MM-DD. */
    day: text("day").notNull(),
    last: integer("last").notNull(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.day] })],
);
