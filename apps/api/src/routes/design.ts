import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, eq, isNull } from "drizzle-orm";
import {
  bannerProblems,
  bannersAt,
  defaultDesign,
  designCss,
  designProblems,
  DEFAULT_TIMEZONE,
  fontsUrl,
  FONTS,
  OPTIONAL_BRANDING,
  resolveDesign,
  scheduleProblems,
  switchTemplate,
  templateByKey,
  TEMPLATES,
  type Branding,
  type DesignDraft,
  type Layout,
  type Localized,
  type Schedule,
} from "@menu/core";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { branchTarget, brandTarget, demand, type Principal, type Target } from "../auth/access";
import { latestDesignVersion, stylingOf, toBanner } from "../catalog";
import { editorsSince, mayApprove, rulesFor } from "../approvals/policy";
import { diffDesign, stableStringify, type Change } from "../approvals/changes";
import { liveDesigns, livePublication, publishDesign } from "../publish";
import { newId } from "../ids";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";

const { brands, branches, banners, categories, promotions, designVersions, users } = schema;

const bad = (message: string) => new HTTPException(400, { message });
const notFound = (what: string) => new HTTPException(404, { message: `${what} not found` });

const localized = (v: unknown, name: string): Localized => {
  if (v === undefined || v === null) return { en: "", ar: "" };
  const o = v as Partial<Localized>;
  if (typeof v !== "object" || (o.en !== undefined && typeof o.en !== "string") || (o.ar !== undefined && typeof o.ar !== "string")) throw bad(`${name} must be {en, ar}`);
  return { en: (o.en ?? "").trim().slice(0, 120), ar: (o.ar ?? "").trim().slice(0, 120) };
};

/**
 * Brand visual design (PRD section 8; permissions plan: branding.edit at brand level only (D8),
 * banner.edit per branch). Everything here edits a draft. Guests see the design only through
 * "Publish design" (the release below), which sends only the design and banners to the chosen
 * branches and records a numbered brand version; a branch publishing prices or dishes keeps the
 * design it already shows. Banners also go out with a branch publish. Releases follow the branding
 * approval rule: Marketing's changes need a brand manager or Owner; theirs don't.
 */
export function registerDesignRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db, store } = deps;

  const loadBrand = async (p: Principal, brandId: string) => {
    const t = await brandTarget(db, p, brandId);
    const [brand] = await db.select().from(brands).where(eq(brands.id, brandId));
    return { t, brand: brand! };
  };
  const draftOf = (brand: typeof brands.$inferSelect): DesignDraft => (brand.design as DesignDraft | null) ?? defaultDesign();

  const brandBanners = async (brandId: string) =>
    (await db.select().from(banners).where(and(eq(banners.brandId, brandId), isNull(banners.archivedAt))).orderBy(asc(banners.sort), asc(banners.id))).map(toBanner);

  /** Save a new draft if the caller started from the current revision (PRD 10: no silent last-write-wins). */
  const saveDraft = async (p: Principal, brand: typeof brands.$inferSelect, revision: unknown, next: DesignDraft, action: string) => {
    if (revision !== brand.designRevision) throw new HTTPException(409, { message: `Someone else changed the design (now revision ${brand.designRevision}). Reload it and apply your change again.` });
    const { problems, warnings } = designProblems(next);
    if (problems.length) throw bad(problems.join(" "));
    const nextRevision = brand.designRevision + 1;
    const saved = await db
      .update(brands)
      .set({ design: next, designRevision: nextRevision })
      .where(and(eq(brands.id, brand.id), eq(brands.designRevision, brand.designRevision)))
      .returning({ id: brands.id });
    if (!saved.length) throw new HTTPException(409, { message: "Someone else changed the design just now. Reload it and apply your change again." });
    await audit(db, { ...actorOf(p), action, entity: "brand_design", entityId: brand.id, before: brand.design ?? null, after: { revision: nextRevision, design: next } });
    return { revision: nextRevision, design: next, warnings, css: designCss(next), fontsUrl: fontsUrl(next) };
  };

  /* ----- library ----- */

  app.get("/design/templates", (c) => {
    merchant(c);
    return c.json({ templates: TEMPLATES, fonts: FONTS });
  });

  /* ----- the brand's draft design ----- */

  /**
   * Draft design, its CSS, the published (live) version, what the draft changes against it, and
   * which version each branch shows.
   */
  app.get("/brands/:brandId/design", async (c) => {
    const p = merchant(c);
    const { t, brand } = await loadBrand(p, c.req.param("brandId"));
    demand(p, "catalog.view", t);
    const draft = draftOf(brand);
    const all = await brandBanners(brand.id);
    const branchRows = await db.select().from(branches).where(eq(branches.brandId, brand.id)).orderBy(asc(branches.createdAt));
    const lives = await liveDesigns(db, branchRows.map((b) => b.id));
    const versions = await db
      .select({ version: designVersions.version, design: designVersions.design, createdAt: designVersions.createdAt })
      .from(designVersions)
      .where(eq(designVersions.brandId, brand.id))
      .orderBy(asc(designVersions.version));
    const versionOf = new Map(versions.map((v) => [stableStringify(v.design), v.version]));
    const latest = versions.at(-1);
    const status = branchRows.map((b) => {
      const live = lives.get(b.id);
      const wanted = brand.design || all.length ? resolveDesign(draft, all, b.id) : undefined;
      const liveVersion = live?.design ? (versionOf.get(stableStringify(stylingOf(live.design))) ?? null) : null;
      return { branchId: b.id, name: { en: b.nameEn, ar: b.nameAr }, published: !!live, upToDate: !!live && stableStringify(live.design) === stableStringify(wanted), liveVersion, livePublishedAt: live?.createdAt ?? null };
    });
    // What the draft changes, measured against the published design (before the first "Publish
    // design", against what the first published branch shows).
    const baseline = (latest?.design as DesignDraft | undefined) ?? [...lives.values()].map((l) => l.design && stylingOf(l.design)).find(Boolean);
    const changes: Change[] = [];
    if (brand.design) diffDesign(changes, baseline ? { version: 1, ...baseline, banners: [] } : undefined, { version: 1, ...draft, banners: [] });
    return c.json({
      revision: brand.designRevision,
      saved: !!brand.design,
      design: draft,
      ...designProblems(draft),
      css: designCss(draft),
      fontsUrl: fontsUrl(draft),
      live: latest ? { version: latest.version, publishedAt: latest.createdAt } : null,
      liveDesign: baseline ?? null,
      changes: changes.map((x) => x.text),
      branches: status,
    });
  });

  /**
   * Change parts of the draft: { revision, layout?: {...}, branding?: {...} }. Branding merges one
   * level deep, so { branding: { light: { accent: "#123456" } } } changes one color.
   */
  app.patch("/brands/:brandId/design", async (c) => {
    const p = merchant(c);
    const { t, brand } = await loadBrand(p, c.req.param("brandId"));
    demand(p, "branding.edit", t);
    const body = await c.req.json<{ revision?: number; template?: string; layout?: Partial<Layout>; branding?: Partial<Branding> }>();
    const cur = draftOf(brand);
    // The template key alone (an undo of a template switch); its layout comes in body.layout.
    if (body.template !== undefined && (typeof body.template !== "string" || !templateByKey(body.template))) throw notFound("Template");
    const b = body.branding ?? {};
    const merge = <T extends object>(base: T, patch: unknown): T => (patch && typeof patch === "object" && !Array.isArray(patch) && base ? { ...base, ...(patch as object) } : (patch as T));
    const branding: Branding = { ...cur.branding };
    for (const [k, v] of Object.entries(b)) {
      // Guest features, the footer note and simple colors are optional, so older designs lack the keys.
      if (!(k in cur.branding) && !(OPTIONAL_BRANDING as readonly string[]).includes(k)) throw bad(`Unknown branding setting "${k}"`);
      (branding as unknown as Record<string, unknown>)[k] = ["light", "dark", "fonts", "social", "sectionCovers", "features"].includes(k) ? merge((cur.branding as unknown as Record<string, object>)[k] ?? {}, v) : v;
    }
    if (b.dark && !cur.branding.dark) branding.dark = merge(cur.branding.light, b.dark);
    if (b.sectionCovers) branding.sectionCovers = Object.fromEntries(Object.entries(branding.sectionCovers).filter(([, url]) => url));
    // A cleared link comes as "" (JSON has no undefined), so it leaves the merged links.
    if (b.social) branding.social = Object.fromEntries(Object.entries(branding.social).filter(([, v]) => v));
    if (b.sectionCovers) {
      const ids = Object.keys(branding.sectionCovers);
      const found = ids.length ? (await db.select({ id: categories.id }).from(categories).where(eq(categories.brandId, brand.id))).map((r) => r.id) : [];
      const missing = ids.filter((id) => !found.includes(id));
      if (missing.length) throw notFound(`Section ${missing.join(", ")}`);
    }
    const next: DesignDraft = { template: body.template ?? cur.template, layout: { ...cur.layout, ...(body.layout ?? {}) }, branding };
    return c.json(await saveDraft(p, brand, body.revision, next, "update"));
  });

  /** Switch template: the layout changes, the branding stays (adoptBranding: true takes the template's too). */
  app.post("/brands/:brandId/design/template", async (c) => {
    const p = merchant(c);
    const { t, brand } = await loadBrand(p, c.req.param("brandId"));
    demand(p, "branding.edit", t);
    const body = await c.req.json<{ revision?: number; template?: string; adoptBranding?: boolean }>();
    const template = templateByKey(String(body.template));
    if (!template) throw notFound(`Template ${body.template}`);
    const next = brand.design ? switchTemplate(draftOf(brand), template, !!body.adoptBranding) : defaultDesign(template);
    return c.json(await saveDraft(p, brand, body.revision, next, "update"));
  });

  /**
   * The draft design on a branch's live menu at a moment: the CSS to apply, the fonts, and the
   * banners that would show. Live prices and dishes stay as they are, so a preview never mixes
   * draft prices in (PRD 8).
   */
  app.get("/brands/:brandId/design/preview", async (c) => {
    const p = merchant(c);
    const { t, brand } = await loadBrand(p, c.req.param("brandId"));
    demand(p, "catalog.view", t);
    const branchId = c.req.query("branchId");
    const bt = branchId ? await branchTarget(db, p, branchId) : null;
    if (bt && bt.brandId !== brand.id) throw notFound("Branch");
    const at = c.req.query("at") ? new Date(c.req.query("at")!) : new Date();
    if (Number.isNaN(at.getTime())) throw bad("at must be a date and time");
    const design = resolveDesign(draftOf(brand), await brandBanners(brand.id), bt?.branchId ?? "");
    const live = bt ? await livePublication(db, bt.branchId) : null;
    const tz = live?.source?.branch.timezone ?? DEFAULT_TIMEZONE;
    const liveDesign = live?.source?.brand.design;
    return c.json({
      at: at.toISOString(),
      draft: { design, css: designCss(design), fontsUrl: fontsUrl(design), banners: bannersAt(design, at, tz) },
      live: live ? { publicationId: live.id, design: liveDesign ?? null, css: liveDesign ? designCss(liveDesign) : null, banners: liveDesign ? bannersAt(liveDesign, at, tz) : [] } : null,
    });
  });

  /**
   * Design history: every published version, newest first, with who published it, to how many
   * branches, and what it changed against the version before. The design itself comes along so the
   * dashboard can preview it or restore it as the draft (restoring never touches what guests see).
   */
  app.get("/brands/:brandId/design/versions", async (c) => {
    const p = merchant(c);
    const { t, brand } = await loadBrand(p, c.req.param("brandId"));
    demand(p, "catalog.view", t);
    const rows = await db
      .select({ version: designVersions.version, design: designVersions.design, createdAt: designVersions.createdAt, branchIds: designVersions.branchIds, name: users.name, email: users.email })
      .from(designVersions)
      .leftJoin(users, eq(users.id, designVersions.publishedBy))
      .where(eq(designVersions.brandId, brand.id))
      .orderBy(asc(designVersions.version));
    // Only what a draft holds: banners are kept and published on their own.
    const draftPart = ({ template, layout, branding }: DesignDraft): DesignDraft => ({ template, layout, branding });
    const versions = rows.map((r, i) => {
      const changes: Change[] = [];
      const before = rows[i - 1]?.design as DesignDraft | undefined;
      const design = draftPart(r.design as DesignDraft);
      diffDesign(changes, before ? { version: 1, ...draftPart(before), banners: [] } : undefined, { version: 1, ...design, banners: [] });
      return { version: r.version, publishedAt: r.createdAt, publishedBy: r.name || r.email || null, branches: r.branchIds.length, changes: changes.map((x) => x.text), design };
    });
    return c.json({ versions: versions.reverse() });
  });

  /**
   * Send the draft design (and banners) to the brand's branches without anything else waiting in
   * their drafts. The caller needs publish on each branch and, where the branding rule asks for
   * approval, must be able to approve it: brand managers and Owners can, Marketing can't.
   */
  app.post("/brands/:brandId/design/release", async (c) => {
    const p = merchant(c);
    const { t, brand } = await loadBrand(p, c.req.param("brandId"));
    const body = await c.req.json<{ branchIds?: string[] }>().catch(() => ({}) as { branchIds?: string[] });
    const all = await db.select().from(branches).where(eq(branches.brandId, brand.id));
    const chosen = body.branchIds ? all.filter((b) => body.branchIds!.includes(b.id)) : all;
    if (body.branchIds && chosen.length !== new Set(body.branchIds).size) throw notFound("Branch");
    const bannerRows = await brandBanners(brand.id);
    const draft = brand.design || bannerRows.length ? draftOf(brand) : null;
    if (!draft) throw bad("This brand has no design to release yet");
    const { problems } = designProblems(draft);
    if (problems.length) throw bad(problems.join(" "));

    // Check every branch first, so a release never goes out to some branches and not others.
    const plan: { branchId: string; selfApproved: boolean }[] = [];
    const lives = await liveDesigns(db, chosen.map((b) => b.id));
    for (const b of chosen) {
      const bt = { orgId: t.orgId, brandId: brand.id, branchId: b.id };
      demand(p, "publish", bt);
      const rules = await rulesFor(db, bt);
      const live = lives.get(b.id);
      const authors = await editorsSince(db, bt, live?.createdAt ?? null, ["brand_design", "banner"]);
      if (rules.branding.required) {
        const ok = mayApprove(p, bt, ["branding"], rules, authors);
        if (!ok.ok) throw new HTTPException(403, { message: `${b.nameEn}: ${ok.reason}. Ask a brand manager or an Owner to release it.` });
      }
      plan.push({ branchId: b.id, selfApproved: authors.has(p.user.id) });
    }
    // Every published design is a numbered brand version; releasing the same design again reuses it.
    const latest = await latestDesignVersion(db, brand.id);
    let version = latest?.version ?? 0;
    if (brand.design && (!latest || stableStringify(latest.design) !== stableStringify(draft))) {
      version += 1;
      await db.insert(designVersions).values({ id: newId("dsv"), brandId: brand.id, version, design: draft, revision: brand.designRevision, publishedBy: p.user.id, branchIds: chosen.map((b) => b.id) });
    }
    const results = [];
    for (const { branchId, selfApproved } of plan) {
      const r = await publishDesign(db, store, branchId, actorOf(p), resolveDesign(draft, bannerRows, branchId), { selfApproved });
      results.push({ branchId, publicationId: r?.publicationId ?? null, status: r ? "published" : (await livePublication(db, branchId)) ? "unchanged" : "never_published" });
    }
    await audit(db, { ...actorOf(p), action: "design.release", entity: "brand_design", entityId: brand.id, after: { revision: brand.designRevision, version: version || null, results } });
    return c.json({ revision: brand.designRevision, version: version || null, results });
  });

  /* ----- banners ----- */

  type BannerBody = Partial<{
    kicker: Localized;
    headline: Localized;
    meta: Localized;
    badge: string;
    imageUrl: string | null;
    style: "highlight" | "deep" | "warm";
    categoryId: string | null;
    promotionId: string | null;
    schedule: Schedule | null;
    branchIds: string[];
    sort: number;
  }>;

  /** banner.edit on every branch the banner shows on (brand-wide banners need it on the brand). */
  const demandBanner = (p: Principal, t: Target, branchIds: string[]) => {
    if (!branchIds.length) demand(p, "banner.edit", t);
    else for (const branchId of branchIds) demand(p, "banner.edit", { ...t, branchId });
  };

  const bannerRow = async (brandId: string, body: BannerBody, base?: typeof banners.$inferSelect) => {
    const row = {
      kicker: body.kicker !== undefined ? localized(body.kicker, "kicker") : ((base?.kicker as Localized) ?? { en: "", ar: "" }),
      headline: body.headline !== undefined ? localized(body.headline, "headline") : ((base?.headline as Localized) ?? { en: "", ar: "" }),
      meta: body.meta !== undefined ? localized(body.meta, "meta") : ((base?.meta as Localized) ?? { en: "", ar: "" }),
      badge: body.badge ?? base?.badge ?? "",
      imageUrl: body.imageUrl !== undefined ? body.imageUrl : (base?.imageUrl ?? null),
      style: body.style ?? base?.style ?? "highlight",
      categoryId: body.categoryId !== undefined ? body.categoryId : (base?.categoryId ?? null),
      promotionId: body.promotionId !== undefined ? body.promotionId : (base?.promotionId ?? null),
      schedule: body.schedule !== undefined ? body.schedule : ((base?.schedule as Schedule | null) ?? null),
      branchIds: body.branchIds !== undefined ? [...new Set(body.branchIds)] : (base?.branchIds ?? []),
      sort: body.sort ?? base?.sort ?? 0,
    };
    const problems = [...bannerProblems(row), ...scheduleProblems(row.schedule)];
    if (!Number.isInteger(row.sort)) problems.push("sort must be a whole number");
    if (!Array.isArray(row.branchIds) || row.branchIds.some((x) => typeof x !== "string")) problems.push("branchIds must be a list of ids");
    if (problems.length) throw bad(problems.join(" "));
    if (row.branchIds.length) {
      const found = (await db.select({ id: branches.id }).from(branches).where(eq(branches.brandId, brandId))).map((r) => r.id);
      if (row.branchIds.some((id) => !found.includes(id))) throw notFound("Branch");
    }
    if (row.categoryId && !(await db.select({ id: categories.id }).from(categories).where(and(eq(categories.id, row.categoryId), eq(categories.brandId, brandId)))).length) throw notFound("Section");
    if (row.promotionId && !(await db.select({ id: promotions.id }).from(promotions).where(and(eq(promotions.id, row.promotionId), eq(promotions.brandId, brandId)))).length) throw notFound("Promotion");
    return row;
  };

  app.get("/brands/:brandId/banners", async (c) => {
    const p = merchant(c);
    const { t, brand } = await loadBrand(p, c.req.param("brandId"));
    const branchId = c.req.query("branchId");
    demand(p, "catalog.view", branchId ? await branchTarget(db, p, branchId) : t);
    const rows = await brandBanners(brand.id);
    return c.json(rows.filter((b) => !branchId || !b.branchIds.length || b.branchIds.includes(branchId)));
  });

  app.post("/brands/:brandId/banners", async (c) => {
    const p = merchant(c);
    const { t, brand } = await loadBrand(p, c.req.param("brandId"));
    const row = await bannerRow(brand.id, await c.req.json<BannerBody>());
    demandBanner(p, t, row.branchIds);
    const full = { ...row, id: newId("bnr"), brandId: brand.id, createdBy: p.user.id };
    await db.insert(banners).values(full);
    await audit(db, { ...actorOf(p), action: "create", entity: "banner", entityId: full.id, after: full });
    return c.json(toBanner({ ...full, archivedAt: null, createdAt: new Date(), updatedAt: new Date() }), 201);
  });

  const bannerTarget = async (p: Principal, id: string) => {
    const [row] = await db.select().from(banners).where(eq(banners.id, id));
    if (!row) throw notFound("Banner");
    return { row, t: await brandTarget(db, p, row.brandId) };
  };

  app.patch("/banners/:id", async (c) => {
    const p = merchant(c);
    const { row: before, t } = await bannerTarget(p, c.req.param("id"));
    if (before.archivedAt) throw bad("This banner was removed. Create a new one.");
    demandBanner(p, t, before.branchIds);
    const after = await bannerRow(before.brandId, await c.req.json<BannerBody>(), before);
    demandBanner(p, t, after.branchIds);
    await db.update(banners).set({ ...after, updatedAt: new Date() }).where(eq(banners.id, before.id));
    await audit(db, { ...actorOf(p), action: "update", entity: "banner", entityId: before.id, before, after: { ...after, brandId: before.brandId } });
    return c.json(toBanner({ ...before, ...after }));
  });

  /** Removes the banner from each branch at its next publish or design release. */
  app.post("/banners/:id/archive", async (c) => {
    const p = merchant(c);
    const { row, t } = await bannerTarget(p, c.req.param("id"));
    demandBanner(p, t, row.branchIds);
    const archivedAt = new Date();
    await db.update(banners).set({ archivedAt }).where(eq(banners.id, row.id));
    await audit(db, { ...actorOf(p), action: "archive", entity: "banner", entityId: row.id, after: { brandId: row.brandId, archivedAt } });
    return c.json({ ok: true });
  });

}
