import type { Badge, Dietary, DishPhoto, Localized, MenuSnapshot } from "@menu/core";

/** An API error with the server's plain-language message. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** Calls the management API on the same origin; the session cookie identifies the person. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  // Ids from the address bar go into these paths as they are; a crafted link with "../" in an id
  // must not be able to point a request at a different endpoint.
  if (path.split(/[?#]/)[0]!.split("/").some((seg) => /^(\.|%2e){1,2}$/i.test(seg) || seg.includes("\\"))) {
    throw new ApiError("That link isn't valid.", 400, {});
  }
  const isForm = body instanceof FormData;
  // Sign-out, password changes and the like act on the admin's own account, never the organization
  // being viewed, so only /auth/me (which describes the support view) carries the support header.
  const route = path.split(/[?#]/)[0]!;
  const support = route.startsWith("/auth/") && route !== "/auth/me" ? null : supportOrg();
  const res = await fetch(`/api${path}`, {
    method,
    credentials: "same-origin",
    headers: { ...(body === undefined || isForm ? {} : { "content-type": "application/json" }), ...(support ? { "x-support-org": support } : {}) },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    // The support grant expired or was revoked: leave support mode and go back to the console,
    // which says why. Without this the tab would keep sending the header and keep being refused.
    if (support && res.status === 403 && json.code === SUPPORT_ENDED) {
      setSupportOrg(null);
      flagSupportEnded();
      if (!window.location.pathname.startsWith("/console")) window.location.assign("/console");
    }
    throw new ApiError(typeof json.error === "string" ? json.error : `Request failed (${res.status})`, res.status, json);
  }
  // Lets always-visible parts of the page (the unpublished-changes count) refresh after any save.
  // Rebuilding analytics figures changes no menu, so it doesn't count as one.
  if (method !== "GET" && !route.startsWith("/analytics/")) window.dispatchEvent(new CustomEvent<SavedDetail>(SAVED_EVENT, { detail: { method, path: route } }));
  return json as T;
}

/** Fired on the window after every successful change request. */
export const SAVED_EVENT = "menu-manager:saved";

/** What the SAVED_EVENT was for: the request's method and path (without its query). */
export interface SavedDetail {
  method: string;
  path: string;
}

/** The server's `code` when a support request has no active grant behind it any more. */
export const SUPPORT_ENDED = "support_ended";

const SUPPORT_ENDED_KEY = "menu-manager:support-ended";

function flagSupportEnded() {
  try {
    sessionStorage.setItem(SUPPORT_ENDED_KEY, "1");
  } catch {
    /* storage blocked: the console just won't explain why */
  }
}

/** True once after support mode ended on its own, so the console can say so. */
export function takeSupportEnded(): boolean {
  try {
    const was = sessionStorage.getItem(SUPPORT_ENDED_KEY) === "1";
    sessionStorage.removeItem(SUPPORT_ENDED_KEY);
    return was;
  } catch {
    return false;
  }
}

export const get = <T,>(path: string) => api<T>("GET", path);

/**
 * The organization a platform admin is viewing under a support grant, for this browser tab only.
 * While set, every request carries it and the server answers read-only for that organization.
 */
const SUPPORT_KEY = "menu-manager:support-org";

export function supportOrg(): string | null {
  try {
    return sessionStorage.getItem(SUPPORT_KEY);
  } catch {
    return null;
  }
}

export function setSupportOrg(orgId: string | null) {
  try {
    if (orgId) sessionStorage.setItem(SUPPORT_KEY, orgId);
    else sessionStorage.removeItem(SUPPORT_KEY);
  } catch {
    /* storage blocked: support view can't be opened in this browser */
  }
}

/* ----- shapes returned by the API ----- */

export interface User {
  id: string;
  email: string;
  name: string;
  kind: "merchant" | "platform";
  platformRole: "super_admin" | "platform_admin" | null;
  organizationId: string | null;
  status: "invited" | "active" | "disabled";
  /** Two-step sign-in is on. */
  twoStep?: boolean;
}

export interface Me {
  user: User;
  grants: { id: string; roleId: string; roleName: string; scopeType: "organization" | "brand" | "branch"; scopeId: string; expiresAt: string | null }[];
  capabilities: string[];
  /** The platform suspended this person's organization: every restaurant screen is refused. */
  organizationSuspended?: boolean;
  /** Set while a platform admin views an organization read-only under a support grant. */
  support?: { orgId: string; organizationName: string; expiresAt: string } | null;
  /** Where guests open menus, such as https://menu.crumblabs.app. */
  guestBaseUrl?: string;
}

/** An Owner's view of one support grant (Team screen). */
export interface SupportGrant {
  id: string;
  adminEmail: string;
  adminName: string;
  scopeType: "organization" | "brand" | "branch";
  scopeId: string;
  scopeName: string;
  note: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  createdByName: string | null;
  status: "active" | "expired" | "revoked";
}

/** A platform admin's view of their own active support access (console). */
export interface SupportAccess {
  id: string;
  organizationId: string;
  organizationName: string;
  scopeName: string;
  note: string;
  expiresAt: string;
  createdAt: string;
}

export interface Brand {
  id: string;
  organizationId: string;
  slug: string;
  nameEn: string;
  nameAr: string;
  currency: string;
}

export interface Branch {
  id: string;
  brandId: string;
  slug: string;
  nameEn: string;
  nameAr: string;
  /** Contact guests see when nothing on the menu is available. */
  phone?: string | null;
  whatsapp?: string | null;
  /** Shown near the end of the guest menu. */
  wifiName?: string | null;
  wifiPassword?: string | null;
  hoursEn?: string | null;
  hoursAr?: string | null;
}

export interface Option {
  id: string;
  name: Localized;
  price: number;
}

export interface OptionGroup {
  id: string;
  kind: "size" | "choice" | "extra";
  name: Localized;
  /** Fewest and most picks; missing means the kind's default (one for choices, any number of extras). */
  min?: number;
  max?: number;
  options: Option[];
}

export interface Product {
  id: string;
  name: Localized;
  description: Localized;
  price: number | null;
  imageUrl: string | null;
  photo?: DishPhoto;
  optionGroups: OptionGroup[];
  /** Missing when the merchant set none. */
  badges?: Badge[];
  dietary?: Dietary[];
  /** When the dish is offered, in each branch's local time. Missing = always. */
  schedule?: Schedule | null;
}

export interface Catalog {
  products: Product[];
  categories: { id: string; name: Localized; productIds: string[] }[];
}

/** The catalog as the editor sees it: archived dishes and sections, and internal references, included. */
export interface EditorProduct extends Product {
  /** Internal stock code and POS reference; never shown to guests. */
  sku: string | null;
  posRef: string | null;
  archivedAt: string | null;
}

export interface EditorCatalog {
  products: EditorProduct[];
  categories: (Catalog["categories"][number] & { archivedAt: string | null })[];
}

export interface BranchProduct extends Product {
  active: boolean;
  availability: "available" | "sold_out" | "hidden" | null;
  /** Sold out for today only: when it comes back by itself. */
  soldOutUntil?: string | null;
  priceOverride: number | null;
  optionPriceOverrides: Record<string, number>;
  /** optionId -> sold out or hidden at this branch; missing options are available. */
  optionAvailability: Record<string, "sold_out" | "hidden">;
  effectivePrice: number | null;
}

export type ChangeCategory = "price.master" | "price.branch" | "availability" | "catalog" | "menu" | "promotion" | "promotion.zero_price" | "branding";

export interface Change {
  category: ChangeCategory;
  text: string;
  productId?: string;
  /** Follows from another change (an offer price recalculated after a price edit): shown under it, not counted as an edit. */
  calculated?: true;
}

/** How many edits a list of changes holds: recalculated offer prices go with the price edit that moved them. */
export const editCount = (changes: Change[]) => changes.filter((c) => !c.calculated).length;

export interface ApprovalRequest {
  id: string;
  organizationId: string;
  branchId: string;
  changeHash: string;
  categories: ChangeCategory[];
  changes: Change[];
  note: string;
  status: "pending" | "approved" | "rejected" | "stale" | "published";
  /** publish: the branch draft. rollback: going back to targetPublicationId. Missing on servers before version history. */
  kind?: "publish" | "rollback";
  targetPublicationId?: string | null;
  requestedBy: string;
  decidedBy: string | null;
  decidedAt: string | null;
  reason: string | null;
  createdAt: string;
}

export interface PendingChanges {
  livePublicationId: string | null;
  changes: Change[];
  categories: ChangeCategory[];
  needsApproval: ChangeCategory[];
  /** The person asking can approve these changes themselves, so publishing records their approval. */
  selfApproves?: boolean;
  changeHash: string;
  approvalRequest: ApprovalRequest | null;
  /** With no request for this draft: the latest since the live version that was rejected or went out of date after edits. */
  lastRequest?: ApprovalRequest | null;
  /** Block publishing and approval requests until fixed. */
  problems?: string[];
  /** Shown before publishing, but don't block it. */
  warnings?: PromotionWarning[];
  /** Texts on this branch's menu with no Arabic, or no English. Guests reading that language see the other one. */
  untranslated?: { ar: number; en: number };
}

export interface Publication {
  id: string;
  branchId: string;
  snapshotKey: string;
  publishedBy: string;
  createdAt: string;
  kind?: string;
}

export type PublicationKind = "full" | "availability" | "design" | "rollback";

/** A publish set for a later time; the draft it publishes was locked when it was scheduled. */
export interface ScheduledRelease {
  id: string;
  branchId: string;
  /** UTC instant. */
  scheduledAt: string;
  status: "scheduled" | "running" | "published" | "late_published" | "failed" | "cancelled";
  reason: string;
  publicationId: string | null;
  approvalRequestId: string | null;
  selfApproved: boolean;
  scheduledBy: string;
  scheduledByName: string | null;
  ranAt: string | null;
  createdAt: string;
  canCancel: boolean;
}

/** One version in a branch's history, with what it changed from the one before. */
export interface HistoryEntry {
  id: string;
  publishedAt: string;
  kind: PublicationKind;
  /** For a rollback: the version brought back. */
  restoredFrom: string | null;
  publishedBy: { id: string; name: string };
  approvalRequestId: string | null;
  selfApproved: boolean;
  live: boolean;
  canRestore: boolean;
  changes: Change[];
}

/** What going back to a version would change on the live menu, and what of that needs approval. */
export interface RollbackPlan {
  publicationId: string;
  livePublicationId: string | null;
  changes: Change[];
  categories: ChangeCategory[];
  needsApproval: ChangeCategory[];
  /** This person may go back without anyone else's approval (nothing needs it, or they may approve it themselves). */
  selfApproves?: boolean;
  approvalRequest: ApprovalRequest | null;
}

/** A version of the brand's master catalog as branches published it. */
export interface CatalogVersion {
  publicationId: string;
  publishedAt: string;
  branchIds: string[];
  dishes: number;
  sections: number;
  /** The draft catalog is exactly this version now. */
  matchesDraft: boolean;
  changes: string[];
}

export interface CatalogRestoreResult {
  restoredFrom: string;
  dishesChanged: string[];
  sectionsChanged: string[];
  dishesAddedSince: string[];
  sectionsAddedSince: string[];
}

export interface QrCode {
  token: string;
  branchId?: string;
  label: string;
  /** Table name or number; null for a code for the whole branch. Missing on servers before table codes. */
  table?: string | null;
  active: boolean;
  createdAt?: string;
  url: string;
}

export interface Role {
  id: string;
  name: string;
  description: string;
  capabilities: string[];
  locked: boolean;
  archivedAt: string | null;
  assigned: number;
}

export interface MemberGrant {
  id: string;
  roleId: string;
  roleName: string;
  scopeType: "organization" | "brand" | "branch";
  scopeId: string;
  scopeName?: string;
  expiresAt: string | null;
  expired: boolean;
}

export interface Member {
  user: User;
  grants: MemberGrant[];
}

export interface ApprovalRule {
  id: string;
  category: ChangeCategory;
  scopeType: "organization" | "brand" | "branch";
  scopeId: string;
  required: boolean;
  allowSelfApproval: boolean;
}

export interface ImportIssue {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  rows: number[];
}

/** How an accepted sheet changes the catalog (see apps/api/src/imports.ts). */
export type ImportMode = "merge" | "update" | "replace";

/** Everything accepting a sheet in one mode would add, update and take out. Branches are ids, named in `branches`. */
export interface ImportPlan {
  mode: ImportMode;
  dishes: {
    added: { name: Localized; branches: string[] }[];
    updated: { name: Localized; branches: string[]; fields: string[]; price?: { from: number | null; to: number | null } }[];
    unchanged: number;
    skipped: { name: Localized; branches: string[] }[];
  };
  sections: { added: Localized[]; renamed: { from: Localized; to: Localized }[] };
  placements: { added: { section: Localized; dish: Localized; branches: string[] }[]; removed: { section: Localized; dish: Localized; branches: string[] }[]; reordered: Localized[] };
  options: Record<"added" | "changed" | "removed", { dish: Localized; option: Localized; from?: number; to?: number; branches: string[] }[]>;
  branches: { id: string; name: Localized }[];
  removals: number;
}

export interface ImportAcceptResult {
  created: number;
  updated: number;
  unchanged: number;
  priceChanges: unknown[];
  mode: ImportMode;
  placementsAdded: number;
  placementsRemoved: number;
  optionsRemoved: number;
  branches: number;
}

export interface ImportJob {
  id: string;
  preview: {
    stats: { rows: number; products: number; categories: number; placements: number; options: number };
    issues: ImportIssue[];
    products: { importKey: string; name: Localized; price: number | null }[];
    /** Set when Claude read a PDF or photo: which page each row came from. */
    source?: { kind: "ai"; model: string; currency: string | null; pages: Record<number, number> };
  };
  /** What reading a PDF or photo cost. */
  cost?: { credits: number; inputTokens: number; outputTokens: number; attempts: number; cached: boolean };
}

/** What a POS item is in the catalog: a dish, or one of its options. */
export interface PosTarget {
  productId: string;
  optionId?: string;
}

/** A POS menu export (Deyafa .xls or Foodics .csv) matched against the brand's catalog. See buildPosPreview in @menu/importer. */
export interface PosImportJob {
  id: string;
  kind: "deyafa";
  fileName: string;
  status: string;
  preview: {
    kind: "pos";
    provider: "deyafa" | "foodics";
    lists: { listId: string; name: string; branchId: string | null; channel: string; allBranches?: boolean }[];
    items: {
      code: string;
      name: string;
      nameEn?: string;
      categoryName: string;
      categoryNameEn?: string;
      imageUrl?: string;
      role: "dish" | "option";
      match: (PosTarget & { how: "pos_ref" | "name" | "suggested"; score: number }) | null;
      suggestions: (PosTarget & { score: number })[];
      prices: Record<string, Record<string, number>>;
      /** Proposed as a new dish (nothing in the catalog looks like it). */
      create?: boolean;
    }[];
    /** A productId starting "new:" is the dish added from the item with that code. */
    newGroups: { itemCode: string; productId: string; categoryCode: string; nameAr: string; nameEn?: string; kind: "size" | "choice" | "extra"; minChoices: number | null; maxChoices: number | null; options: { code: string; nameAr: string; nameEn?: string }[] }[];
    unmatchedProducts: { productId: string; nameEn: string; nameAr: string }[];
    stats: { items: number; matched: number; suggested: number; unmatched: number; lists: number };
    /** Choices the POS repeats ("1st Sandwich" … "6th Sandwich"), offered for merging. */
    duplicates?: PosDuplicateSet[];
    merges?: Record<string, PosMergeChoice>;
  };
}

/** See PosDuplicateSet in @menu/importer. */
export interface PosDuplicateSet {
  id: string;
  categoryCodes: string[];
  categoryNames: string[];
  mergedName: string;
  mergedNameEn?: string;
  options: { name: string; nameEn?: string; codes: string[]; prices: (number | null)[] }[];
}

export interface PosMergeChoice {
  merge: boolean;
  /** Major units, by the option's first code. */
  prices?: Record<string, number>;
}

export interface PosAcceptResult {
  linked: number;
  priceChanges: unknown[];
  branchPrices: number;
  channelPrices: number;
  groupsAdded: number;
  created: number;
  categoriesCreated: number;
  /** Dishes with no photo whose POS item has one, for the dashboard to copy. */
  photos: { productId: string; url: string }[];
  /** Filled in by the dashboard after copying them. */
  photosAdded?: number;
  photosFailed?: number;
  /** Why the first photo copy failed, as the server said it. */
  photosReason?: string;
  notOnBranch: number;
}

export type AiBudget =
  | { enabled: false }
  | {
      enabled: true;
      month: string;
      spentCredits: number;
      monthCredits: number;
      remainingCredits: number;
      jobCredits: number;
      jobsThisMonth: number;
      jobsAllowed: number;
      maxPages: number;
      maxMegabytes: number;
      model: string;
    };

export interface AiEstimate {
  cached: boolean;
  pages: number;
  inputTokens: number | null;
  likelyMaxCredits: number;
  maxCredits: number;
  allowed: boolean;
  reason: string | null;
  reasonCode?: "job_limit" | "month_left" | "jobs_used" | null;
  budget?: { remainingCredits: number; jobCredits: number; jobsAllowed: number };
}

/* ----- scheduled menus and promotions ----- */

/** Branch-local times: "YYYY-MM-DDTHH:MM" and "HH:MM". Days are 0 (Sunday) to 6. */
export interface WeeklyWindow {
  days: number[];
  start: string;
  end: string;
}

export interface Schedule {
  from?: string | null;
  until?: string | null;
  weekly?: WeeklyWindow[] | null;
}

/** A brand menu: a named set of sections each branch can run on its own schedule. */
export interface MenuRecord {
  id: string;
  brandId: string;
  nameEn: string;
  nameAr: string;
  categoryIds: string[];
  archivedAt: string | null;
}

export interface BranchMenu {
  id: string;
  name: Localized;
  priority: number;
  fallback: boolean;
  schedule: Schedule | null;
  categoryIds: string[];
}

export type PromotionKind = "fixed_price" | "percent_off" | "amount_off";

export interface Promotion {
  id: string;
  brandId: string;
  nameEn: string;
  nameAr: string;
  kind: PromotionKind;
  /** Piastres for fixed_price and amount_off, a percentage for percent_off. */
  value: number;
  priority: number;
  schedule: Schedule | null;
  allowZeroPrice: boolean;
  allBranches: boolean;
  branchIds: string[];
  productIds: string[];
  categoryIds: string[];
  optionIds: string[];
  archivedAt: string | null;
  createdAt: string;
}

export interface PromotionWarning {
  promotionId: string;
  productId?: string;
  text: string;
}

/** The draft as guests would see it at a moment: which menus are on and prices with offers applied. */
export interface DraftPreview extends MenuSnapshot {
  view?: {
    at: string;
    timezone: string;
    nextChange: string | null;
    menus: { id: string; name: Localized }[];
    prices: Record<string, { displayPrice: number | null; priceIsFrom: boolean; wasPrice: number | null; promotionIds: string[] }>;
  };
}

export interface AuditEntry {
  id: string;
  actor: string;
  actorKind?: string;
  action: string;
  entity: string;
  entityId: string;
  before: unknown;
  after: unknown;
  createdAt: string;
}

export interface Organization {
  id: string;
  name: string;
  /** deleted: purged; only the name and when and by whom it was deleted remain. */
  status: "active" | "suspended" | "deleted";
  suspendedAt: string | null;
  suspendedBy: string | null;
  suspensionReason: string | null;
  /** The suspension also takes the public menu offline. */
  suspensionHidesMenu: boolean;
  /** A pending deletion: everything is purged at this time unless a super admin cancels it. */
  deletionScheduledFor: string | null;
  deletionRequestedAt: string | null;
  deletionRequestedBy: string | null;
  deletionReason: string | null;
  purgedAt: string | null;
  brands: { id: string; nameEn: string; nameAr: string; slug: string }[];
}

export interface Owner {
  user: User;
  scope: "all_brands" | string[];
}

export type { MenuSnapshot };

/* ----- brand design ----- */

export type { Banner, Branding, DesignDraft, FontInfo, Layout, Palette, Template } from "@menu/core";
import type { Banner, BrandKit, DesignDraft, FontInfo, Template } from "@menu/core";

export interface DesignState {
  revision: number;
  /** False until someone saves a design; the template's defaults show until then. */
  saved: boolean;
  design: DesignDraft;
  problems: string[];
  warnings: string[];
  css: string;
  fontsUrl: string;
  /** The brand's newest published design version, or null before the first "Publish design". */
  live: { version: number; publishedAt: string } | null;
  /** Template, layout and branding guests see now (the live version), to reset the draft to. */
  liveDesign: DesignDraft | null;
  /** What the saved draft changes against the live version, in plain words. */
  changes: string[];
  branches: { branchId: string; name: Localized; published: boolean; upToDate: boolean; liveVersion: number | null; livePublishedAt: string | null }[];
}

export interface DesignLibrary {
  templates: Template[];
  fonts: FontInfo[];
}

export type BannerRecord = Banner;

/* ----- notifications ----- */

export interface AppNotification {
  id: string;
  event: string;
  title: string;
  body: string;
  /** Dashboard path to open, e.g. /approvals/apr_… */
  link: string | null;
  branchId: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationInbox {
  items: AppNotification[];
  unread: number;
}

export type Importance = "low" | "medium" | "high" | "urgent";
/** A feature suggestion as its sender sees it on Your account. */
export interface Suggestion {
  id: string;
  title: string;
  importance: Importance;
  createdAt: string;
}
/** A feature suggestion in the platform console, with who sent it. */
export interface PlatformSuggestion extends Suggestion {
  details: string;
  senderName: string;
  senderEmail: string;
  organizationName: string | null;
}

export interface NotificationPreference {
  event: string;
  label: string;
  description: string;
  inApp: true;
  email: boolean;
}

/** The brand kit (Branding page): palettes and fonts Menu Design picks from; logos are the library's Logos folder. */
export interface BrandKitState {
  kit: BrandKit;
  canEdit: boolean;
  /** Library paths the draft design shows as its main, dark and icon logos. */
  logosInUse: { main: string | null; dark: string | null; icon: string | null };
}
