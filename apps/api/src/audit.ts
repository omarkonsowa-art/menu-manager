import { schema, type Db } from "@menu/db";
import { newId } from "./ids";

export async function audit(
  db: Db,
  entry: { actor: string; action: string; entity: string; entityId: string; before?: unknown; after?: unknown },
) {
  await db.insert(schema.auditLog).values({ id: newId("aud"), ...entry, before: entry.before ?? null, after: entry.after ?? null });
}
