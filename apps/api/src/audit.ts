import { eq } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { newId } from "./ids";

export interface AuditActor {
  /** User id, or a label such as "seed" for system work. */
  actor: string;
  actorKind?: "merchant" | "platform" | "system";
  organizationId?: string | null;
}

export interface AuditEntry extends AuditActor {
  action: string;
  entity: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  /** Filled in from the entity when left out. */
  brandId?: string | null;
  branchId?: string | null;
}

/** Never written to the log, whatever object is passed in (permissions plan, section 6). */
const SECRET_KEYS = new Set(["passwordHash", "password", "tokenHash", "token", "inviteToken"]);

const scrub = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).filter(([k]) => !SECRET_KEYS.has(k)).map(([k, x]) => [k, scrub(x)]));
  return v;
};

/** The brand and branch an entry concerns, worked out from what it points at. */
async function scopeOf(db: Db, e: AuditEntry): Promise<{ brandId: string | null; branchId: string | null }> {
  const branchScope = async (branchId: string) => {
    const [b] = await db.select({ brandId: schema.branches.brandId }).from(schema.branches).where(eq(schema.branches.id, branchId));
    return b ? { brandId: b.brandId, branchId } : { brandId: null, branchId: null };
  };
  switch (e.entity) {
    case "branch":
      return branchScope(e.entityId);
    case "branch_product":
    case "branch_option_price":
      return branchScope(e.entityId.split("/")[0]!);
    case "brand":
      return { brandId: e.entityId, branchId: null };
    case "branch_menu":
      return branchScope(e.entityId.split("/")[0]!);
    case "brand_design":
      return { brandId: e.entityId, branchId: null };
    case "menu":
    case "banner":
    case "promotion": {
      const row = (e.after ?? e.before) as { brandId?: string } | null;
      return { brandId: row?.brandId ?? null, branchId: null };
    }
    case "product": {
      const [p] = await db.select({ brandId: schema.products.brandId }).from(schema.products).where(eq(schema.products.id, e.entityId));
      return { brandId: p?.brandId ?? null, branchId: null };
    }
  }
  // Grants carry their scope: a brand manager's grant to branch staff belongs to that branch.
  const grant = (e.after ?? e.before) as { scopeType?: string; scopeId?: string } | null;
  if (grant?.scopeType === "branch" && grant.scopeId) return branchScope(grant.scopeId);
  if (grant?.scopeType === "brand" && grant.scopeId) return { brandId: grant.scopeId, branchId: null };
  return { brandId: null, branchId: null };
}

/** Appends one entry. The table refuses updates and deletes, so entries are permanent. */
export async function audit(db: Db, entry: AuditEntry) {
  const scope = entry.brandId !== undefined || entry.branchId !== undefined ? { brandId: entry.brandId ?? null, branchId: entry.branchId ?? null } : await scopeOf(db, entry);
  await db.insert(schema.auditLog).values({
    id: newId("aud"),
    actor: entry.actor,
    actorKind: entry.actorKind ?? "system",
    organizationId: entry.organizationId ?? null,
    action: entry.action,
    entity: entry.entity,
    entityId: entry.entityId,
    ...scope,
    before: scrub(entry.before ?? null),
    after: scrub(entry.after ?? null),
  });
}
