import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { buildSnapshot, keys, type BranchProductState, type BrandDesign, type MenuSnapshot } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { loadBranchStates } from "./catalog";
import { buildSource, stableStringify, type MenuSource } from "./approvals/changes";
import { newId, sha256 } from "./ids";
import { audit, type AuditActor } from "./audit";
import type { MenuStore } from "./store";
import { syncPicker } from "./picker";
import { recordPublishEvents } from "./events";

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

/**
 * Each branch's live publication without its menu: when it went live and the brand design it
 * shows. One small query, so screens that list a brand's branches never load whole menus.
 */
export async function liveDesigns(db: Db, branchIds: string[]): Promise<Map<string, { createdAt: Date; design: BrandDesign | undefined }>> {
  if (!branchIds.length) return new Map();
  const rows = await db
    .select({ branchId: schema.branches.id, createdAt: schema.publications.createdAt, design: sql<BrandDesign | null>`${schema.publications.source}->'brand'->'design'` })
    .from(schema.branches)
    .innerJoin(schema.publications, eq(schema.publications.id, schema.branches.livePublicationId))
    .where(inArray(schema.branches.id, branchIds));
  return new Map(rows.map((r) => [r.branchId, { createdAt: r.createdAt, design: r.design ?? undefined }]));
}

export interface PublishOptions {
  /** Build from this data instead of the current draft (used for availability-only releases). */
  source?: MenuSource;
  kind?: "full" | "availability" | "design" | "rollback";
  /** For a rollback: the publication brought back. */
  restoredFrom?: string;
  approvalRequestId?: string | null;
  selfApproved?: boolean;
  /** The scheduled release this publish carries out, recorded in the audit entry. */
  scheduledReleaseId?: string;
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
    if (q.active && q.table) await store.kv.put(keys.qrTable(q.token), q.table);
    else await store.kv.delete(keys.qrTable(q.token));
  }

  await syncPicker(db, store, source.brand.id);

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
    restoredFrom: opts.restoredFrom ?? null,
    source,
    approvalRequestId: opts.approvalRequestId ?? null,
    selfApproved: opts.selfApproved ?? false,
  });
  await db.update(schema.branches).set({ livePublicationId: publicationId }).where(eq(schema.branches.id, branchId));
  await audit(db, {
    ...by,
    action: opts.kind === "availability" ? "publish.availability" : opts.kind === "design" ? "publish.design" : opts.kind === "rollback" ? "rollback" : "publish",
    entity: "branch",
    entityId: branchId,
    after: { publicationId, ...(opts.restoredFrom ? { restoredFrom: opts.restoredFrom } : {}), approvalRequestId: opts.approvalRequestId ?? null, selfApproved: opts.selfApproved ?? false, ...(opts.scheduledReleaseId ? { scheduledReleaseId: opts.scheduledReleaseId } : {}) },
  });
  // For the Crumb event log: what guests saw before this publication (the first one starts from nothing).
  const previous = live?.source ? buildSnapshot({ ...live.source, publicationId: live.id, publishedAt: live.createdAt.toISOString() }) : null;
  await recordPublishEvents(db, { brandId: source.brand.id, branchId, by, kind: opts.kind ?? "full", previous, next: snapshot });
  return { publicationId, snapshotKey, unchanged: false };
}

/**
 * Sold-out release: the live menu with only the current availability (of dishes and of their
 * sizes and extras) applied, so nothing else
 * waiting in the draft (a price change pending approval, say) goes live with it. Returns null
 * when the branch has never been published or nothing changed.
 */
export async function publishAvailability(db: Db, store: MenuStore, branchId: string, by: AuditActor): Promise<PublishResult | null> {
  const live = await livePublication(db, branchId);
  if (!live?.source) return null;
  const current = new Map((await loadBranchStates(db, branchId)).map((s) => [s.productId, s]));
  let changed = false;
  const branchStates = live.source.branchStates.map((s) => {
    const now = current.get(s.productId);
    if (!now) return s;
    const next = withAvailabilityOf(s, now);
    if (stableStringify(next) === stableStringify(s)) return s;
    changed = true;
    return next;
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

/** One publication of a branch, with the data it was built from. */
export async function publicationOf(db: Db, branchId: string, publicationId: string) {
  const [pub] = await db.select().from(schema.publications).where(and(eq(schema.publications.id, publicationId), eq(schema.publications.branchId, branchId)));
  return pub ? { ...pub, source: (pub.source as MenuSource | null) ?? null } : null;
}

/**
 * What going back to an earlier publication publishes: its catalog, prices and dishes, with each
 * dish's sold-out state as it is now (a rollback must not bring back yesterday's sold-outs).
 */
export async function rollbackSource(db: Db, branchId: string, target: MenuSource): Promise<MenuSource> {
  const now = new Map((await loadBranchStates(db, branchId)).map((s) => [s.productId, s]));
  return { ...target, branchStates: target.branchStates.map((s) => { const n = now.get(s.productId); return n ? withAvailabilityOf(s, n) : s; }) };
}

/** A branch state with the dish's and its options' sold-out/hidden state taken from another (the current one). */
function withAvailabilityOf(s: BranchProductState, now: BranchProductState): BranchProductState {
  const { optionAvailability: _, ...rest } = s;
  return { ...rest, availability: now.availability, ...(now.optionAvailability ? { optionAvailability: now.optionAvailability } : {}) };
}

/**
 * Go back to an earlier publication. It is published again as a new version (kind "rollback"), so
 * the history reads in order and guests' analytics name the version they actually saw. With
 * restoreDraft, the branch's own draft (which dishes it sells, its prices) is put back too, so the
 * next publish doesn't quietly bring the rolled-back change back. Brand-wide catalog content stays
 * as it is in the draft; restoring that is a catalog restore. Approval checks happen before this.
 */
export async function rollbackBranch(
  db: Db,
  store: MenuStore,
  branchId: string,
  target: { id: string; source: MenuSource },
  by: AuditActor,
  opts: { restoreDraft?: boolean; approvalRequestId?: string | null; selfApproved?: boolean } = {},
): Promise<PublishResult> {
  const source = await rollbackSource(db, branchId, target.source);
  if (opts.restoreDraft ?? true) await restoreBranchDraft(db, branchId, source, by, target.id);
  return publishBranch(db, store, branchId, by, { source, kind: "rollback", restoredFrom: target.id, approvalRequestId: opts.approvalRequestId ?? null, selfApproved: opts.selfApproved ?? false });
}

/**
 * Throw away a branch's unpublished draft: which dishes it sells, its own prices and option prices,
 * and the menus it runs go back to what guests see now. Sold-out states stay as they are (they go
 * live on their own). Master Catalog edits are shared by every branch, so they are not touched here;
 * the answer says how many changes are still waiting. Returns null when nothing was ever published.
 */
export async function discardBranchDraft(db: Db, branchId: string, by: AuditActor): Promise<{ restoredFrom: string } | null> {
  const live = await livePublication(db, branchId);
  if (!live?.source) return null;
  const source = await rollbackSource(db, branchId, live.source);
  await restoreBranchDraft(db, branchId, source, by, live.id, "discard");
  const liveMenus = live.source.menus;
  // Sources from before scheduled menus existed don't list them; leave the branch's menus alone then.
  if (liveMenus) await db.transaction(async (tx) => {
    const { branchMenus, menus } = schema;
    const [branch] = await tx.select({ brandId: schema.branches.brandId }).from(schema.branches).where(eq(schema.branches.id, branchId));
    // Only menus that still exist and aren't archived: an archived menu's assignment is kept for when it comes back.
    const open = (await tx.select({ id: menus.id }).from(menus).where(and(eq(menus.brandId, branch!.brandId), isNull(menus.archivedAt)))).map((m) => m.id);
    if (!open.length) return;
    await tx.delete(branchMenus).where(and(eq(branchMenus.branchId, branchId), inArray(branchMenus.menuId, open)));
    const keep = new Set(open);
    const rows = liveMenus.filter((m) => keep.has(m.id)).map((m) => ({ branchId, menuId: m.id, priority: m.priority, fallback: m.fallback, schedule: m.schedule ?? null }));
    if (rows.length) await tx.insert(branchMenus).values(rows);
  });
  return { restoredFrom: live.id };
}

/** Put a branch's dishes, branch prices and option prices back to a source's, for dishes and options that still exist. */
async function restoreBranchDraft(outer: Db, branchId: string, source: MenuSource, by: AuditActor, from: string, action: "restore" | "discard" = "restore") {
  // One transaction, so a failure part way never leaves the branch with no dishes.
  await outer.transaction(async (db) => {
    const { branchProducts, branchOptionPrices, products, options, optionGroups } = schema;
    const [branch] = await db.select({ brandId: schema.branches.brandId }).from(schema.branches).where(eq(schema.branches.id, branchId));
    const existing = new Set((await db.select({ id: products.id }).from(products).where(eq(products.brandId, branch!.brandId))).map((r) => r.id));
    const states = source.branchStates.filter((s) => existing.has(s.productId));
    const before = await loadBranchStates(db, branchId);
    // Keep "sold out for today" timers: availability stays as it is now, so its timer does too.
    const timers = new Map((await db.select({ productId: branchProducts.productId, at: branchProducts.soldOutUntil }).from(branchProducts).where(eq(branchProducts.branchId, branchId))).map((r) => [r.productId, r.at]));
    await db.delete(branchProducts).where(eq(branchProducts.branchId, branchId));
    await db.delete(branchOptionPrices).where(eq(branchOptionPrices.branchId, branchId));
    if (states.length) {
      await db.insert(branchProducts).values(states.map((s) => ({ branchId, productId: s.productId, availability: s.availability, priceOverride: s.priceOverride, soldOutUntil: s.availability === "sold_out" ? (timers.get(s.productId) ?? null) : null })));
    }
    const optionPrices = states.flatMap((s) => Object.entries(s.optionPriceOverrides).map(([optionId, price]) => ({ optionId, price })));
    if (optionPrices.length) {
      const live = new Set(
        (await db.select({ id: options.id }).from(options).innerJoin(optionGroups, eq(options.groupId, optionGroups.id)).where(inArray(options.id, optionPrices.map((o) => o.optionId)))).map((r) => r.id),
      );
      const rows = optionPrices.filter((o) => live.has(o.optionId)).map((o) => ({ branchId, ...o }));
      if (rows.length) await db.insert(branchOptionPrices).values(rows);
    }
    await audit(db, { ...by, action, entity: "branch", entityId: branchId, before: { branchStates: before }, after: { restoredFrom: from, branchStates: states } });
  });
}
