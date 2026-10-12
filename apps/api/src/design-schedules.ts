import { and, asc, eq, inArray, isNull, lte } from "drizzle-orm";
import { defaultDesign, designProblems, resolveDesign, type DesignDraft } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { can, type Principal } from "./auth/access";
import { editorsSince, mayApprove, rulesFor } from "./approvals/policy";
import { stableStringify } from "./approvals/changes";
import { latestDesignVersion, stylingOf, toBanner } from "./catalog";
import { liveDesigns, publishDesign } from "./publish";
import { principalAt } from "./scheduled-releases";
import { audit } from "./audit";
import { actorOf } from "./env";
import { newId } from "./ids";
import type { MenuStore } from "./store";

const { designSchedules, designVersions, branches, banners } = schema;

export type DesignSchedule = typeof designSchedules.$inferSelect;
type Branch = typeof branches.$inferSelect;

/**
 * Whether `p` may publish the brand's design to these branches now: publish on each one and, where
 * the branding rule asks for approval, the right to approve it (brand managers and Owners can,
 * Marketing can't). Checked for every branch first, so a design never goes to some and not others.
 */
export async function designReleasePlan(db: Db, p: Principal, orgId: string, brandId: string, chosen: Branch[]) {
  const plan: { branchId: string; selfApproved: boolean }[] = [];
  const lives = await liveDesigns(db, chosen.map((b) => b.id));
  for (const b of chosen) {
    const bt = { orgId, brandId, branchId: b.id };
    if (!can(p, "publish", bt)) return { ok: false as const, reason: `${b.nameEn}: you don't have permission to publish this branch.` };
    const rules = await rulesFor(db, bt);
    const authors = await editorsSince(db, bt, lives.get(b.id)?.createdAt ?? null, ["brand_design", "banner"]);
    if (rules.branding.required) {
      const ok = mayApprove(p, bt, ["branding"], rules, authors);
      if (!ok.ok) return { ok: false as const, reason: `${b.nameEn}: ${ok.reason}. Ask a brand manager or an Owner to publish it.` };
    }
    plan.push({ branchId: b.id, selfApproved: authors.has(p.user.id) });
  }
  return { ok: true as const, plan, lives };
}

/** Every published design is a numbered brand version; publishing the same design again reuses it. */
export async function designVersionFor(db: Db, brandId: string, design: DesignDraft, revision: number, by: string, branchIds: string[]): Promise<number> {
  const latest = await latestDesignVersion(db, brandId);
  if (latest && stableStringify(latest.design) === stableStringify(design)) return latest.version;
  const version = (latest?.version ?? 0) + 1;
  await db.insert(designVersions).values({ id: newId("dsv"), brandId, version, design, revision, publishedBy: by, branchIds });
  return version;
}

const brandBanners = async (db: Db, brandId: string) =>
  (await db.select().from(banners).where(and(eq(banners.brandId, brandId), isNull(banners.archivedAt))).orderBy(asc(banners.sort), asc(banners.id))).map(toBanner);

/** Puts a schedule's design live on its branches, keeping each branch's design before it to go back to. */
async function start(db: Db, store: MenuStore, s: DesignSchedule, now: Date) {
  const fail = async (reason: string) => {
    await db.update(designSchedules).set({ status: "failed", reason, startedAt: now }).where(eq(designSchedules.id, s.id));
    await audit(db, { actor: s.scheduledBy, actorKind: "merchant", organizationId: s.organizationId, action: "design_schedule.fail", entity: "brand_design", entityId: s.brandId, after: { scheduleId: s.id, reason } });
    return { id: s.id, status: "failed" as const, reason };
  };
  if (s.endAt && s.endAt <= now) return fail("Its end time passed before it could go live.");
  const scheduler = await principalAt(db, s.scheduledBy, now);
  if (!scheduler) return fail("The person who scheduled it no longer has an active account.");
  const design = s.design as DesignDraft;
  const { problems } = designProblems(design);
  if (problems.length) return fail(`The design has problems to fix: ${problems.join(" ")}`);
  const chosen = await db.select().from(branches).where(inArray(branches.id, s.branchIds));
  if (!chosen.length) return fail("Its branches no longer exist.");
  const checked = await designReleasePlan(db, scheduler, s.organizationId, s.brandId, chosen);
  if (!checked.ok) return fail(checked.reason);

  const previous = Object.fromEntries(chosen.map((b) => [b.id, checked.lives.get(b.id)?.design ? stylingOf(checked.lives.get(b.id)!.design!) : null]));
  const [brand] = await db.select({ revision: schema.brands.designRevision }).from(schema.brands).where(eq(schema.brands.id, s.brandId));
  const version = await designVersionFor(db, s.brandId, design, brand?.revision ?? 0, s.scheduledBy, chosen.map((b) => b.id));
  const bannerRows = await brandBanners(db, s.brandId);
  for (const { branchId, selfApproved } of checked.plan) await publishDesign(db, store, branchId, actorOf(scheduler), resolveDesign(design, bannerRows, branchId), { selfApproved });
  const status = s.endAt ? "live" : "done";
  await db.update(designSchedules).set({ status, version, previous, startedAt: now }).where(eq(designSchedules.id, s.id));
  await audit(db, { ...actorOf(scheduler), action: "design_schedule.start", entity: "brand_design", entityId: s.brandId, after: { scheduleId: s.id, version, branchIds: s.branchIds } });
  return { id: s.id, status, reason: "" };
}

/**
 * Takes each branch back to the design it had before the schedule went live. A branch that has had
 * another design published since keeps it: going back would undo that publish.
 */
export async function endDesignSchedule(db: Db, store: MenuStore, s: DesignSchedule, now: Date, by?: Principal) {
  const design = s.design as DesignDraft;
  const previous = (s.previous ?? {}) as Record<string, DesignDraft | null>;
  const chosen = await db.select().from(branches).where(inArray(branches.id, s.branchIds));
  const lives = await liveDesigns(db, chosen.map((b) => b.id));
  const bannerRows = await brandBanners(db, s.brandId);
  const actor = by ? actorOf(by) : { actor: s.scheduledBy, actorKind: "merchant" as const, organizationId: s.organizationId };
  const kept: string[] = [];
  for (const b of chosen) {
    const live = lives.get(b.id)?.design;
    if (!live || stableStringify(stylingOf(live)) !== stableStringify(design)) {
      kept.push(b.nameEn);
      continue;
    }
    const before = previous[b.id] ?? null;
    await publishDesign(db, store, b.id, actor, before || bannerRows.length ? resolveDesign(before ?? defaultDesign(), bannerRows, b.id) : undefined);
  }
  const reason = kept.length ? `Kept the design published since on ${kept.join(", ")}.` : "";
  await db.update(designSchedules).set({ status: "done", endedAt: now, reason }).where(eq(designSchedules.id, s.id));
  await audit(db, { ...actor, action: "design_schedule.end", entity: "brand_design", entityId: s.brandId, after: { scheduleId: s.id, kept } });
  return { id: s.id, status: "done" as const, reason };
}

/**
 * Starts every schedule due at `now` and ends every live one past its end, each exactly once: a
 * schedule is claimed with a conditional update, so two runners at the same moment can't both act.
 */
export async function runDueDesignSchedules(db: Db, store: MenuStore, now: Date = new Date()) {
  const out: { id: string; status: string; reason: string }[] = [];
  const due = await db.select({ id: designSchedules.id }).from(designSchedules).where(and(eq(designSchedules.status, "scheduled"), lte(designSchedules.startAt, now))).orderBy(asc(designSchedules.startAt));
  for (const { id } of due) {
    const [claimed] = await db.update(designSchedules).set({ status: "starting" }).where(and(eq(designSchedules.id, id), eq(designSchedules.status, "scheduled"))).returning();
    if (!claimed) continue;
    try {
      out.push(await start(db, store, claimed, now));
    } catch (e) {
      const reason = `Publishing failed: ${e instanceof Error ? e.message : String(e)}`;
      await db.update(designSchedules).set({ status: "failed", reason, startedAt: now }).where(eq(designSchedules.id, id));
      out.push({ id, status: "failed", reason });
    }
  }
  const ending = await db.select({ id: designSchedules.id }).from(designSchedules).where(and(eq(designSchedules.status, "live"), lte(designSchedules.endAt, now)));
  for (const { id } of ending) {
    const [claimed] = await db.update(designSchedules).set({ status: "ending" }).where(and(eq(designSchedules.id, id), eq(designSchedules.status, "live"))).returning();
    if (!claimed) continue;
    try {
      out.push(await endDesignSchedule(db, store, claimed, now));
    } catch (e) {
      // Stays live, so the next run tries again.
      await db.update(designSchedules).set({ status: "live" }).where(eq(designSchedules.id, id));
      console.error("design schedule: ending failed", e);
    }
  }
  return out;
}
