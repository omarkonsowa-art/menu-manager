import { schema, type Db } from "@menu/db";
import { newId } from "./ids";

export interface AuditActor {
  /** User id, or a label such as "seed" for system work. */
  actor: string;
  actorKind?: "merchant" | "platform" | "system";
  organizationId?: string | null;
}

export async function audit(
  db: Db,
  entry: AuditActor & { action: string; entity: string; entityId: string; before?: unknown; after?: unknown },
) {
  await db.insert(schema.auditLog).values({
    id: newId("aud"),
    ...entry,
    actorKind: entry.actorKind ?? "system",
    organizationId: entry.organizationId ?? null,
    before: entry.before ?? null,
    after: entry.after ?? null,
  });
}
