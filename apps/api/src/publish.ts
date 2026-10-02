import { eq } from "drizzle-orm";
import { buildSnapshot, keys, type BrandDesign, type MenuSnapshot } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { loadBranchStates } from "./catalog";
import { buildSource, type MenuSource } from "./approvals/changes";
import { newId, sha256 } from "./ids";
import { audit, type AuditActor } from "./audit";
import type { MenuStore } from "./store";

/** Build the branch menu from current draft data without publishing it (for previews). */
export async function draftSnapshot(db: Db, branchId: string): Promise<MenuSnapshot | null> {
  const source = await buildSource(db, branchId);
  return source ? buildSnapshot({ ...source, publicationId: "draft", publishedAt: new Date().toISOString() }) : null;
}

export interface PublishResult {
  publicationId: string;
  snapshotKey: string;
  unchanged: boolean;
}

/** The publication guests see now, with the data it was built from (null source for publications made before sources were stored). */
export async function livePublication(db: Db, branchId: string) {
  const [row] = await db
    .select({ pub: schema.publications })
    .from(schema.branches)
    .innerJoin(schema.publications, eq(schema.publications.id, schema.branches.livePublicationId))
    .where(eq(schema.branches.id, branchId));
  return row ? { ...row.pub, source: (row.pub.source as MenuSource | null) ?? null } : null;
}

export interface PublishOptions {
  /** Build from this data instead of the current draft (used for availability-only releases). */
  source?: MenuSource;
  kind?: "full" | "availability" | "design";
  approvalRequestId?: string | null;
  selfApproved?: boolean;
}

/**
 * Publish a branch: write an immutable snapshot to R2, then move the branch's live pointer
 * in KV to it. The pointer moves last, so guests only ever see a complete snapshot, and an
 * earlier snapshot stays available for rollback. QR tokens are (re)registered on every
 * publish; they point at the branch, never at a snapshot, so printed codes never change.
 * Approval checks happen before this is called (routes/approvals.ts).
 */
export async function publishBranch(db: Db, store: MenuStore, branchId: string, by: AuditActor, opts: PublishOptions = {}): Promise<PublishResult> {
  const source = opts.source ?? (await buildSource(db, branchId));
  if (!source) throw new Error("Branch not found");
  const draft = buildSnapshot({ ...source, publicationId: "draft", publishedAt: new Date().toISOString() });

  const { publicationId: _, publishedAt: __, ...content } = draft;
  const contentHash = await sha256(JSON.stringify(content));
  const live = await livePublication(db, branchId);

  const qrs = await db.select().from(schema.qrCodes).where(eq(schema.qrCodes.branchId, branchId));
  for (const q of qrs) {
    if (q.active) await store.kv.put(keys.qr(q.token), branchId);
    else await store.kv.delete(keys.qr(q.token));
  }

  if (live && live.contentHash === contentHash) {
    await store.kv.put(keys.live(branchId), live.snapshotKey);
    // Keep the newest source so later changes are measured against what was actually reviewed.
    await db.update(schema.publications).set({ source }).where(eq(schema.publications.id, live.id));
    return { publicationId: live.id, snapshotKey: live.snapshotKey, unchanged: true };
  }

  const publicationId = newId("pub");
  const snapshot: MenuSnapshot = { ...draft, publicationId, publishedAt: new Date().toISOString() };
  const snapshotKey = keys.snapshot(branchId, publicationId);
  await store.r2.put(snapshotKey, JSON.stringify(snapshot), { httpMetadata: { contentType: "application/json" } });
  await store.kv.put(keys.live(branchId), snapshotKey);
  await db.insert(schema.publications).values({
    id: publicationId,
    branchId,
    snapshotKey,
    contentHash,
    publishedBy: by.actor,
    kind: opts.kind ?? "full",
    source,
    approvalRequestId: opts.approvalRequestId ?? null,
    selfApproved: opts.selfApproved ?? false,
  });
  await db.update(schema.branches).set({ livePublicationId: publicationId }).where(eq(schema.branches.id, branchId));
  await audit(db, {
    ...by,
    action: opts.kind === "availability" ? "publish.availability" : opts.kind === "design" ? "publish.design" : "publish",
    entity: "branch",
    entityId: branchId,
    after: { publicationId, approvalRequestId: opts.approvalRequestId ?? null, selfApproved: opts.selfApproved ?? false },
  });
  return { publicationId, snapshotKey, unchanged: false };
}

/**
 * Sold-out release: the live menu with only the current availability applied, so nothing else
 * waiting in the draft (a price change pending approval, say) goes live with it. Returns null
 * when the branch has never been published or nothing changed.
 */
export async function publishAvailability(db: Db, store: MenuStore, branchId: string, by: AuditActor): Promise<PublishResult | null> {
  const live = await livePublication(db, branchId);
  if (!live?.source) return null;
  const current = new Map((await loadBranchStates(db, branchId)).map((s) => [s.productId, s.availability]));
  let changed = false;
  const branchStates = live.source.branchStates.map((s) => {
    const now = current.get(s.productId);
    if (!now || now === s.availability) return s;
    changed = true;
    return { ...s, availability: now };
  });
  if (!changed) return null;
  return publishBranch(db, store, branchId, by, { source: { ...live.source, branchStates }, kind: "availability" });
}

/**
 * Design release: the live menu with only the brand's current design applied, so price or menu
 * changes waiting in the branch draft don't go out with it. Null when the branch has never been
 * published or its design is already live.
 */
export async function publishDesign(db: Db, store: MenuStore, branchId: string, by: AuditActor, design: BrandDesign | undefined, opts: { selfApproved?: boolean } = {}): Promise<PublishResult | null> {
  const live = await livePublication(db, branchId);
  if (!live?.source) return null;
  const { design: _, ...brand } = live.source.brand;
  const source = { ...live.source, brand: design ? { ...brand, design } : brand };
  const result = await publishBranch(db, store, branchId, by, { source, kind: "design", selfApproved: opts.selfApproved });
  return result.unchanged ? null : result;
}

/** Point a branch back at an earlier publication. */
export async function rollbackBranch(db: Db, store: MenuStore, branchId: string, publicationId: string, by: AuditActor) {
  const [pub] = await db.select().from(schema.publications).where(eq(schema.publications.id, publicationId));
  if (!pub || pub.branchId !== branchId) throw new Error("Publication not found for this branch");
  await store.kv.put(keys.live(branchId), pub.snapshotKey);
  await db.update(schema.branches).set({ livePublicationId: pub.id }).where(eq(schema.branches.id, branchId));
  await audit(db, { ...by, action: "rollback", entity: "branch", entityId: branchId, after: { publicationId } });
}
