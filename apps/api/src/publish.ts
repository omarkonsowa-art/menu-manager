import { desc, eq } from "drizzle-orm";
import { buildSnapshot, keys, type MenuSnapshot } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { getBranchWithBrand, loadBranchStates, loadCatalog, toBranchInfo, toBrandInfo } from "./catalog";
import { newId, sha256 } from "./ids";
import { audit, type AuditActor } from "./audit";
import type { MenuStore } from "./store";

/** Build the branch menu from current draft data without publishing it (for previews). */
export async function draftSnapshot(db: Db, branchId: string): Promise<MenuSnapshot | null> {
  const row = await getBranchWithBrand(db, branchId);
  if (!row) return null;
  const catalog = await loadCatalog(db, row.brand.id);
  return buildSnapshot({
    publicationId: "draft",
    publishedAt: new Date().toISOString(),
    brand: toBrandInfo(row.brand),
    branch: toBranchInfo(row.branch),
    categories: catalog.categories,
    products: catalog.products,
    branchStates: await loadBranchStates(db, branchId),
  });
}

export interface PublishResult {
  publicationId: string;
  snapshotKey: string;
  unchanged: boolean;
}

/**
 * Publish a branch: write an immutable snapshot to R2, then move the branch's live pointer
 * in KV to it. The pointer moves last, so guests only ever see a complete snapshot, and an
 * earlier snapshot stays available for rollback. QR tokens are (re)registered on every
 * publish; they point at the branch, never at a snapshot, so printed codes never change.
 */
export async function publishBranch(db: Db, store: MenuStore, branchId: string, by: AuditActor): Promise<PublishResult> {
  const draft = await draftSnapshot(db, branchId);
  if (!draft) throw new Error("Branch not found");

  const { publicationId: _, publishedAt: __, ...content } = draft;
  const contentHash = await sha256(JSON.stringify(content));
  const [latest] = await db
    .select()
    .from(schema.publications)
    .where(eq(schema.publications.branchId, branchId))
    .orderBy(desc(schema.publications.createdAt))
    .limit(1);

  const qrs = await db.select().from(schema.qrCodes).where(eq(schema.qrCodes.branchId, branchId));
  for (const q of qrs) {
    if (q.active) await store.kv.put(keys.qr(q.token), branchId);
    else await store.kv.delete(keys.qr(q.token));
  }

  if (latest && latest.contentHash === contentHash) {
    await store.kv.put(keys.live(branchId), latest.snapshotKey);
    return { publicationId: latest.id, snapshotKey: latest.snapshotKey, unchanged: true };
  }

  const publicationId = newId("pub");
  const snapshot: MenuSnapshot = { ...draft, publicationId, publishedAt: new Date().toISOString() };
  const snapshotKey = keys.snapshot(branchId, publicationId);
  await store.r2.put(snapshotKey, JSON.stringify(snapshot), { httpMetadata: { contentType: "application/json" } });
  await store.kv.put(keys.live(branchId), snapshotKey);
  await db.insert(schema.publications).values({ id: publicationId, branchId, snapshotKey, contentHash, publishedBy: by.actor });
  await audit(db, { ...by, action: "publish", entity: "branch", entityId: branchId, after: { publicationId } });
  return { publicationId, snapshotKey, unchanged: false };
}

/** Point a branch back at an earlier publication. */
export async function rollbackBranch(db: Db, store: MenuStore, branchId: string, publicationId: string, by: AuditActor) {
  const [pub] = await db.select().from(schema.publications).where(eq(schema.publications.id, publicationId));
  if (!pub || pub.branchId !== branchId) throw new Error("Publication not found for this branch");
  await store.kv.put(keys.live(branchId), pub.snapshotKey);
  await audit(db, { ...by, action: "rollback", entity: "branch", entityId: branchId, after: { publicationId } });
}
