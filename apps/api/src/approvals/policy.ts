import { and, eq, gt, inArray, or } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { can, scopeCovers, type Principal, type Target } from "../auth/access";
import type { Capability } from "../auth/capabilities";
import type { ChangeCategory } from "./changes";

const { approvalPolicies, auditLog, products, menus, promotions, banners } = schema;

/** Which approve capability decides each category. */
export const APPROVE_CAP: Record<ChangeCategory, Capability> = {
  "price.master": "approve.price",
  "price.branch": "approve.price",
  availability: "approve.availability",
  catalog: "approve.catalog",
  menu: "approve.menu",
  promotion: "approve.promotion",
  // Plus being an Owner (plan section 5): see mayApprove.
  "promotion.zero_price": "approve.promotion",
  branding: "approve.branding",
};

/**
 * Pilot defaults agreed with Omar on 2 October 2026 (permissions plan, section 5 and decisions D1–D4):
 * prices need a second person, branch prices too unless an Owner switches it off for a branch;
 * catalog text, menu arrangement and sold-out changes do not. Promotions need a second person, and
 * offers that can make a dish free need an Owner.
 */
export const DEFAULT_RULES: Record<ChangeCategory, { required: boolean; allowSelfApproval: boolean }> = {
  "price.master": { required: true, allowSelfApproval: false },
  "price.branch": { required: true, allowSelfApproval: false },
  availability: { required: false, allowSelfApproval: false },
  catalog: { required: false, allowSelfApproval: false },
  menu: { required: false, allowSelfApproval: false },
  promotion: { required: true, allowSelfApproval: false },
  "promotion.zero_price": { required: true, allowSelfApproval: false },
  // Plan section 5: one approver when Marketing made the change, none for brand managers. Brand managers
  // hold approve.branding, so self-approval lets them through; Marketing doesn't, so they need someone.
  branding: { required: true, allowSelfApproval: true },
};

export type Rule = { required: boolean; allowSelfApproval: boolean; source: "default" | "organization" | "brand" | "branch" };

/** The rule for each category on a branch: branch row, else brand row, else organization row, else the default. */
export async function rulesFor(db: Db, t: Required<Target>): Promise<Record<ChangeCategory, Rule>> {
  const rows = await db
    .select()
    .from(approvalPolicies)
    .where(
      and(
        eq(approvalPolicies.organizationId, t.orgId),
        or(
          and(eq(approvalPolicies.scopeType, "organization"), eq(approvalPolicies.scopeId, t.orgId)),
          and(eq(approvalPolicies.scopeType, "brand"), eq(approvalPolicies.scopeId, t.brandId)),
          and(eq(approvalPolicies.scopeType, "branch"), eq(approvalPolicies.scopeId, t.branchId)),
        ),
      ),
    );
  const rank = { organization: 1, brand: 2, branch: 3 } as const;
  const out = Object.fromEntries(Object.entries(DEFAULT_RULES).map(([k, v]) => [k, { ...v, source: "default" }])) as Record<ChangeCategory, Rule>;
  for (const r of rows.sort((a, b) => rank[a.scopeType] - rank[b.scopeType])) {
    if (r.category in out) out[r.category as ChangeCategory] = { required: r.required, allowSelfApproval: r.allowSelfApproval, source: r.scopeType };
  }
  return out;
}

/** Owners may approve their own changes (decision D4). The Owner role is the locked starter role. */
export const isOwnerOf = (p: Principal, t: Target) => p.grants.some((g) => g.locked && scopeCovers(g, t));

/**
 * People who edited this branch's menu since it was last published (from the audit log): branch
 * prices and availability, and master products or imports of its brand. They count as authors, so
 * they can't be the second person who approves.
 */
const EDIT_ENTITIES = ["product", "branch_product", "branch_option_price", "brand", "branch", "branch_menu", "menu", "promotion", "brand_design", "banner"];

export async function editorsSince(db: Db, t: Required<Target>, since: Date | null, entities: string[] = EDIT_ENTITIES): Promise<Set<string>> {
  const rows = await db
    .select({ actor: auditLog.actor, entity: auditLog.entity, entityId: auditLog.entityId })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.organizationId, t.orgId),
        inArray(auditLog.entity, entities),
        // Edits only: approving, requesting and publishing are logged on the branch too but don't make someone an author.
        inArray(auditLog.action, ["create", "update", "archive", "activate_all", "import.accept"]),
        ...(since ? [gt(auditLog.createdAt, since)] : []),
      ),
    );
  const productIds = new Set(rows.some((r) => r.entity === "product") ? (await db.select({ id: products.id }).from(products).where(eq(products.brandId, t.brandId))).map((p) => p.id) : []);
  // Menus and promotions are brand records; anyone who edited one of this brand's counts as an author.
  const brandIds = async (table: typeof menus | typeof promotions | typeof banners, entity: string) =>
    new Set(rows.some((r) => r.entity === entity) ? (await db.select({ id: table.id }).from(table).where(eq(table.brandId, t.brandId))).map((x) => x.id) : []);
  const menuIds = await brandIds(menus, "menu");
  const promotionIds = await brandIds(promotions, "promotion");
  const bannerIds = await brandIds(banners, "banner");
  const editors = new Set<string>();
  for (const r of rows) {
    const mine =
      (r.entity === "product" && productIds.has(r.entityId)) ||
      ((r.entity === "branch_product" || r.entity === "branch_option_price") && r.entityId.startsWith(`${t.branchId}/`)) ||
      (r.entity === "brand" && r.entityId === t.brandId) ||
      (r.entity === "branch" && r.entityId === t.branchId) ||
      (r.entity === "branch_menu" && r.entityId.startsWith(`${t.branchId}/`)) ||
      (r.entity === "menu" && menuIds.has(r.entityId)) ||
      (r.entity === "promotion" && promotionIds.has(r.entityId)) ||
      (r.entity === "brand_design" && r.entityId === t.brandId) ||
      (r.entity === "banner" && bannerIds.has(r.entityId));
    if (mine) editors.add(r.actor);
  }
  return editors;
}

/**
 * Whether this person may approve these categories on this branch: they hold the approve capability
 * for each, and they are not an author of the change unless the rule (or being an Owner) allows it.
 */
export function mayApprove(p: Principal, t: Required<Target>, categories: ChangeCategory[], rules: Record<ChangeCategory, Rule>, authors: Set<string>): { ok: true } | { ok: false; reason: string } {
  const missing = categories.filter((c) => !can(p, APPROVE_CAP[c], t));
  if (missing.length) return { ok: false, reason: `You can't approve ${missing.join(", ")} changes here` };
  if (categories.includes("promotion.zero_price") && !isOwnerOf(p, t)) return { ok: false, reason: "Only an Owner can approve offers that make a dish free" };
  if (authors.has(p.user.id) && !isOwnerOf(p, t)) {
    const blocked = categories.filter((c) => !rules[c].allowSelfApproval);
    if (blocked.length) return { ok: false, reason: "You made some of these changes, so someone else has to approve them" };
  }
  return { ok: true };
}
