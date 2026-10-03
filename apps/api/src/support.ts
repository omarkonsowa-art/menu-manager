import { and, eq, gt, isNull } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import type { Capability } from "./auth/capabilities";
import type { LoadedGrant, Principal } from "./auth/access";
import type { UserRow } from "./auth/sessions";

const { supportGrants, branches } = schema;

/** Header a platform session sends to read one organization under a support grant. */
export const SUPPORT_HEADER = "x-support-org";

/** `code` of support-mode refusals. SUPPORT_ENDED: no active grant (never opened, expired or revoked). */
export const SUPPORT_ENDED = "support_ended";
export const SUPPORT_READ_ONLY = "support_read_only";

/** D7: support access lasts 3 days unless the Owner picks otherwise, and never more than 14. */
export const SUPPORT_DEFAULT_DAYS = 3;
export const SUPPORT_MAX_DAYS = 14;

/**
 * What support may read. Deliberately view-only, and never raw IP records or exports: even if a route
 * forgot to check the method, these capabilities don't allow a change. The GET-only choke point in the
 * session middleware is the real guarantee.
 */
export const SUPPORT_CAPABILITIES: Capability[] = ["catalog.view", "analytics.view", "audit.view"];

/** Methods that only read. Anything else in support mode is refused before any route runs. */
export const READ_METHODS = new Set(["GET", "HEAD"]);

/** Support grants of one admin in one organization that are neither revoked nor expired. */
export async function activeSupportGrants(db: Db, userId: string, orgId: string) {
  return db
    .select({ grant: supportGrants, branchBrand: branches.brandId })
    .from(supportGrants)
    .leftJoin(branches, and(eq(supportGrants.scopeType, "branch"), eq(branches.id, supportGrants.scopeId)))
    .where(and(eq(supportGrants.userId, userId), eq(supportGrants.organizationId, orgId), isNull(supportGrants.revokedAt), gt(supportGrants.expiresAt, new Date())));
}

/**
 * The read-only principal of a platform admin inside an organization, or null without an active
 * support grant. The user stays the admin (only organizationId is filled in), so everything they
 * touch is recorded against them, never against a restaurant person.
 */
export async function supportPrincipal(db: Db, user: UserRow, orgId: string): Promise<Principal | null> {
  if (user.kind !== "platform" || user.status !== "active") return null;
  const rows = await activeSupportGrants(db, user.id, orgId);
  if (!rows.length) return null;
  const grants: LoadedGrant[] = rows.map(({ grant, branchBrand }) => ({
    id: grant.id,
    roleId: "support",
    roleName: "Support (read-only)",
    scopeType: grant.scopeType,
    scopeId: grant.scopeId,
    brandOfBranch: branchBrand ?? null,
    capabilities: SUPPORT_CAPABILITIES,
    locked: false,
    expiresAt: grant.expiresAt,
  }));
  return { user: { ...user, organizationId: orgId }, grants, support: { orgId, grantIds: grants.map((g) => g.id) } };
}
