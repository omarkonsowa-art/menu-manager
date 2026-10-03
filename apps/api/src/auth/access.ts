import { HTTPException } from "hono/http-exception";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import type { Capability } from "./capabilities";
import type { UserRow } from "./sessions";

const { grants, roles, brands, branches } = schema;

/** What a request is about: always an organization, plus a brand and branch when it concerns one. */
export interface Target {
  orgId: string;
  brandId?: string;
  branchId?: string;
}

export interface LoadedGrant {
  id: string;
  roleId: string;
  roleName: string;
  scopeType: "organization" | "brand" | "branch";
  scopeId: string;
  /** For branch grants, the branch's brand (lets branch people read their brand's catalog). */
  brandOfBranch: string | null;
  capabilities: string[];
  /** The Owner role, which only the platform console gives. */
  locked: boolean;
  expiresAt: Date | null;
}

export interface Principal {
  user: UserRow;
  /** Live grants; expired ones are already filtered out. Empty for platform accounts and while the organization is suspended. */
  grants: LoadedGrant[];
  /**
   * Set when a platform admin reads an organization under an Owner's support grant. `user` is still
   * the admin (with organizationId set to that organization) and `grants` hold only read capabilities.
   */
  support?: { orgId: string; grantIds: string[] };
  /** The person's organization is suspended by the platform: merchant() refuses every request. */
  organizationSuspended?: boolean;
}

/** Restaurant people, and platform admins reading under a support grant. */
const actsInOrg = (p: Principal) => p.user.kind === "merchant" || !!p.support;

/**
 * Capabilities a branch grant may use on its brand as a whole. The plan lets branch people read the
 * master catalog (to switch products on for their branch) but never change it.
 */
const BRANCH_READS_BRAND: ReadonlySet<string> = new Set(["catalog.view"]);

export async function loadGrants(db: Db, userId: string): Promise<LoadedGrant[]> {
  const rows = await db
    .select({ grant: grants, role: roles, branchBrand: branches.brandId })
    .from(grants)
    .innerJoin(roles, eq(roles.id, grants.roleId))
    .leftJoin(branches, and(eq(grants.scopeType, "branch"), eq(branches.id, grants.scopeId)))
    .where(and(eq(grants.userId, userId), or(isNull(grants.expiresAt), gt(grants.expiresAt, new Date()))));
  return rows.map(({ grant, role, branchBrand }) => ({
    id: grant.id,
    roleId: role.id,
    roleName: role.name,
    scopeType: grant.scopeType,
    scopeId: grant.scopeId,
    brandOfBranch: branchBrand ?? null,
    capabilities: role.capabilities,
    locked: role.locked,
    expiresAt: grant.expiresAt,
  }));
}

/** Whether a grant's scope contains the target, ignoring capabilities. */
export function scopeCovers(g: Pick<LoadedGrant, "scopeType" | "scopeId">, t: Target): boolean {
  if (g.scopeType === "organization") return g.scopeId === t.orgId;
  if (g.scopeType === "brand") return !!t.brandId && g.scopeId === t.brandId;
  return !!t.branchId && g.scopeId === t.branchId;
}

export function can(p: Principal, cap: Capability, t: Target): boolean {
  if (!actsInOrg(p) || p.user.organizationId !== t.orgId) return false;
  return p.grants.some(
    (g) =>
      g.capabilities.includes(cap) &&
      (scopeCovers(g, t) || (BRANCH_READS_BRAND.has(cap) && g.scopeType === "branch" && !t.branchId && !!t.brandId && g.brandOfBranch === t.brandId)),
  );
}

/** Throws 403 unless the person holds every listed capability on the target. */
export function demand(p: Principal, caps: Capability | Capability[], t: Target) {
  const missing = (Array.isArray(caps) ? caps : [caps]).filter((c) => !can(p, c, t));
  if (missing.length) throw new HTTPException(403, { message: `You don't have permission for this (${missing.join(", ")})` });
}

/** True if the person can use the capability anywhere inside the organization (used to show or hide whole screens). */
export function canAnywhere(p: Principal, cap: Capability): boolean {
  return actsInOrg(p) && p.grants.some((g) => g.capabilities.includes(cap));
}

const notFound = (what: string) => new HTTPException(404, { message: `${what} not found` });

/**
 * Targets are looked up through the person's own organization, so ids from another organization
 * answer "not found" rather than "forbidden" and never reveal that they exist.
 */
export async function brandTarget(db: Db, p: Principal, brandId: string): Promise<Target> {
  const [b] = await db.select({ orgId: brands.organizationId }).from(brands).where(eq(brands.id, brandId));
  if (!b || b.orgId !== p.user.organizationId) throw notFound("Brand");
  return { orgId: b.orgId, brandId };
}

export async function branchTarget(db: Db, p: Principal, branchId: string): Promise<Target & { brandId: string; branchId: string }> {
  const [b] = await db
    .select({ orgId: brands.organizationId, brandId: branches.brandId })
    .from(branches)
    .innerJoin(brands, eq(brands.id, branches.brandId))
    .where(eq(branches.id, branchId));
  if (!b || b.orgId !== p.user.organizationId) throw notFound("Branch");
  return { orgId: b.orgId, brandId: b.brandId, branchId };
}

export async function productTarget(db: Db, p: Principal, productId: string): Promise<Target & { brandId: string }> {
  const [row] = await db
    .select({ orgId: brands.organizationId, brandId: schema.products.brandId })
    .from(schema.products)
    .innerJoin(brands, eq(brands.id, schema.products.brandId))
    .where(eq(schema.products.id, productId));
  if (!row || row.orgId !== p.user.organizationId) throw notFound("Product");
  return { orgId: row.orgId, brandId: row.brandId };
}

export async function importTarget(db: Db, p: Principal, jobId: string): Promise<Target & { brandId: string }> {
  const [row] = await db
    .select({ orgId: brands.organizationId, brandId: schema.importJobs.brandId })
    .from(schema.importJobs)
    .innerJoin(brands, eq(brands.id, schema.importJobs.brandId))
    .where(eq(schema.importJobs.id, jobId));
  if (!row || row.orgId !== p.user.organizationId) throw notFound("Import");
  return { orgId: row.orgId, brandId: row.brandId };
}

/** Option ids are only unique globally, so check the option belongs to a product of the branch's brand. */
export async function assertOptionInBrand(db: Db, optionId: string, brandId: string) {
  const [row] = await db
    .select({ brandId: schema.products.brandId })
    .from(schema.options)
    .innerJoin(schema.optionGroups, eq(schema.optionGroups.id, schema.options.groupId))
    .innerJoin(schema.products, eq(schema.products.id, schema.optionGroups.productId))
    .where(eq(schema.options.id, optionId));
  if (!row || row.brandId !== brandId) throw notFound("Option");
}

export async function assertProductInBrand(db: Db, productId: string, brandId: string) {
  const [row] = await db.select({ brandId: schema.products.brandId }).from(schema.products).where(eq(schema.products.id, productId));
  if (!row || row.brandId !== brandId) throw notFound("Product");
}

/** Whether any of the person's grants reaches this brand or branch at all (used to filter lists). */
export const reaches = (p: Principal, t: { orgId: string; brandId: string; branchId?: string }) =>
  p.grants.some((g) => scopeCovers(g, t) || (!t.branchId && g.scopeType === "branch" && g.brandOfBranch === t.brandId));
