import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { getCookie } from "hono/cookie";
import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { schema } from "@menu/db";
import { loadBranchStates, loadCatalog, getBranchProduct, getBranchWithBrand } from "./catalog";
import { nextRestock } from "./restock";
import { forgetNextRelease } from "./release-timer";
import { acceptImport, createImportJob, importMode, importPlan, lastUndoableImport, undoImport } from "./imports";
import { acceptPosImport, createPosImport, exportPos, fetchPosPhoto, mergePosImport, missingPosPhotos, remapPosImport, type PosAcceptBody } from "./pos";
import { FOODICS_FILE_KINDS, FoodicsFilesError, POS_ADAPTERS, bundleFoodics, detectPos, packFoodics, type FoodicsBundle, type FoodicsFileKind, type PosMerges, type PosProvider } from "@menu/importer";
import { DEFAULT_AI_CONFIG, aiBudget, createAiImportJob, creditsFor, estimateAiImport, importContext, mediaTypeOf } from "./ai-import";
import { draftSnapshot, publishAvailability } from "./publish";
import { audit } from "./audit";
import { newQrToken, newId } from "./ids";
import { assertOptionInBrand, assertProductInBrand, branchTarget, brandTarget, can, demand, importTarget, loadGrants, productTarget, reaches, scopeCovers, type Principal } from "./auth/access";
import { resolveSession, SESSION_COOKIE } from "./auth/sessions";
import { createBrand, createBranch, type BrandInput } from "./brands";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "./env";
import { registerAuthRoutes } from "./routes/auth";
import { registerPlatformRoutes } from "./routes/platform";
import { registerTeamRoutes } from "./routes/team";
import { registerApprovalRoutes } from "./routes/approvals";
import { registerAuditRoutes } from "./routes/audit";
import { registerQrRoutes } from "./routes/qr";
import { registerBulkRoutes } from "./routes/bulk";
import { registerHistoryRoutes } from "./routes/history";
import { registerNotificationRoutes } from "./routes/notifications";
import { registerAnalyticsRoutes } from "./routes/analytics";
import { registerOpsRoutes } from "./routes/ops";
import { registerScheduleRoutes } from "./routes/schedules";
import { registerBranchLocationRoutes } from "./routes/branch-location";
import { registerDesignRoutes } from "./routes/design";
import { registerSupportRoutes } from "./routes/support";
import { registerSuggestionRoutes } from "./routes/suggestions";
import { READ_METHODS, SUPPORT_ENDED, SUPPORT_HEADER, SUPPORT_READ_ONLY, supportPrincipal } from "./support";
import { registerScheduledReleaseRoutes } from "./routes/scheduled-releases";
import { registerExportRoutes } from "./routes/export";
import { registerChannelPriceRoutes } from "./routes/channel-prices";
import { registerMenuSheetRoutes } from "./routes/menu-sheet";
import { registerPickerRoutes } from "./picker";
import { registerPlaceRoutes } from "./places";
import { registerOptionRoutes } from "./routes/options";
import { registerTranslationRoutes } from "./routes/translations";
import { registerMediaRoutes } from "./routes/media";
import { registerBrandKitRoutes } from "./routes/brand-kit";
import { registerCatalogRoutes, internalRef } from "./routes/catalog";
import { registerCustomerRoutes } from "./routes/customers";
import { registerLoyaltyRoutes } from "./routes/loyalty";
import { registerDispatchRoutes } from "./routes/dispatch";
import { registerOrderRoutes } from "./routes/orders";
import { registerBranchPrepRoutes } from "./routes/branch-prep";
import { registerPublicOrderRoutes } from "./routes/public-orders";
import { registerPublicBrandRoutes } from "./routes/public-brands";
import { registerPublicAccountRoutes } from "./routes/public-account";
import { registerDispatchMapRoutes } from "./routes/dispatch-maps";
import { registerDriverRoutes } from "./routes/dispatch-driver";
import { registerTrackRoutes } from "./routes/dispatch-track";
import { registerDispatchTestRoutes } from "./routes/dispatch-test-data";
import { BADGES, DIETARY, cleanTags, menuAt, priceAt } from "@menu/core";
import { loyaltyPushes } from "./loyalty-notify";

export { DEFAULT_THEME } from "./brands";
export type { ApiDeps } from "./env";

const { brands, branches, products, branchProducts, branchOptionPrices, qrCodes, publications, importJobs } = schema;

const isPrice = (v: unknown): v is number | null => v === null || (typeof v === "number" && Number.isInteger(v) && v >= 0);


/**
 * Management API. The same app runs on Node locally and on Cloudflare Workers in production;
 * only the database client, the KV/R2 bindings and the mailer passed in differ.
 *
 * Every request is identified by its session cookie (or an Authorization: Bearer token for scripts).
 * Restaurant routes check the person's capabilities on the brand or branch they touch; ids from
 * another organization answer "not found".
 */
export function createApi(deps: ApiDeps) {
  const { db, store, guestBaseUrl } = deps;
  const app = new Hono<AppEnv>().basePath("/api");

  app.use(async (c, next) => {
    const bearer = c.req.header("authorization")?.match(/^Bearer (.+)$/i)?.[1];
    const token = bearer ?? getCookie(c, SESSION_COOKIE) ?? null;
    const user = token ? await resolveSession(db, token) : null;
    c.set("sessionToken", user ? token : null);
    // Auth routes act on the admin's own account and session (sign out, change password), so they
    // ignore the support header. /auth/me is the exception: it reads it to describe the support view.
    const path = c.req.path.replace(/^\/api/, "");
    const supportOrg = path.startsWith("/auth/") && path !== "/auth/me" ? undefined : c.req.header(SUPPORT_HEADER);
    if (!user || user.kind !== "platform" || !supportOrg) {
      // A suspended organization's people keep their session (so the dashboard can explain why), but
      // carry no grants: merchant() refuses them, and any check that bypasses it finds no capability.
      const [org] =
        user?.kind === "merchant" && user.organizationId
          ? await db.select({ status: schema.organizations.status }).from(schema.organizations).where(eq(schema.organizations.id, user.organizationId))
          : [];
      const organizationSuspended = !!org && org.status !== "active";
      c.set("principal", user ? { user, grants: user.kind === "merchant" && !organizationSuspended ? await loadGrants(db, user.id) : [], organizationSuspended } : null);
      return next();
    }
    // Support mode: the single choke point. Only reads get past here, whatever route they are for,
    // so no route can let support change, approve or publish anything.
    if (!READ_METHODS.has(c.req.method)) return c.json({ error: "Support access is read-only", code: SUPPORT_READ_ONLY }, 403);
    const p = await supportPrincipal(db, user, supportOrg);
    // A stable code, so the dashboard can tell "the grant is gone" from any other refusal and leave support mode.
    if (!p) return c.json({ error: "You don't have support access to this organization, or it has ended", code: SUPPORT_ENDED }, 403);
    c.set("principal", p);
    await next();
    await audit(db, { ...actorOf(p), action: "support.read", entity: "organization", entityId: supportOrg, brandId: null, branchId: null, after: { method: c.req.method, path: c.req.path, status: c.res.status, grantIds: p.support!.grantIds } });
  });

  /**
   * After any change a restaurant person makes, look for approvals it made stale and tell the
   * author and approver (permissions plan, section 8). A failure here never fails the change itself.
   * Dispatch actions (and GPS) and orders never touch menu approvals, so they skip it.
   */
  let sweepStale: ((orgId: string, actor: string | null) => Promise<void>) | null = null;
  app.use(async (c, next) => {
    await next();
    const p = c.get("principal");
    if (c.req.method === "GET" || c.req.path.startsWith("/api/notifications") || c.req.path.startsWith("/api/dispatch") || c.req.path.startsWith("/api/orders") || c.res.status >= 400 || !sweepStale || p?.user.kind !== "merchant" || !p.user.organizationId) return;
    try {
      await sweepStale(p.user.organizationId, p.user.id);
    } catch (e) {
      console.error(`Checking approvals after a change failed: ${(e as Error).message}`);
    }
  });

  // Loyalty notices a change queued as pushes go out once it has committed (loyalty-notify.ts).
  app.use(loyaltyPushes(db, deps.push, store.kv));

  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    return c.json({ error: err.message }, 400);
  });

  const notFound = (what: string) => new HTTPException(404, { message: `${what} not found` });

  registerAuthRoutes(app, deps);
  registerPlatformRoutes(app, deps);
  registerTeamRoutes(app, deps);
  registerSupportRoutes(app, deps);
  registerSuggestionRoutes(app, deps);
  sweepStale = registerApprovalRoutes(app, deps).sweepStale;
  registerAuditRoutes(app, deps);
  registerQrRoutes(app, deps);
  registerChannelPriceRoutes(app, deps);
  registerMenuSheetRoutes(app, deps);
  registerAnalyticsRoutes(app, deps);
  registerOpsRoutes(app, deps);
  registerScheduleRoutes(app, deps);
  registerBranchLocationRoutes(app, deps);
  registerDesignRoutes(app, deps);
  registerBulkRoutes(app, deps);
  registerHistoryRoutes(app, deps);
  registerNotificationRoutes(app, deps);
  registerScheduledReleaseRoutes(app, deps);
  registerExportRoutes(app, deps);
  registerPickerRoutes(app, deps);
  registerPlaceRoutes(app, deps);
  registerOptionRoutes(app, deps);
  registerTranslationRoutes(app, deps);
  registerMediaRoutes(app, deps);
  registerBrandKitRoutes(app, deps);
  registerCatalogRoutes(app, deps);
  registerCustomerRoutes(app, deps);
  registerLoyaltyRoutes(app, deps);
  registerDispatchRoutes(app, deps);
  registerOrderRoutes(app, deps);
  registerBranchPrepRoutes(app, deps);
  registerPublicOrderRoutes(app, deps);
  registerPublicBrandRoutes(app, deps);
  registerPublicAccountRoutes(app, deps);
  registerDispatchMapRoutes(app, deps);
  registerDriverRoutes(app, deps);
  registerTrackRoutes(app, deps);
  registerDispatchTestRoutes(app, deps);

  /* ----- brands and branches ----- */

  app.get("/brands", async (c) => {
    const p = merchant(c);
    const rows = await db.select().from(brands).where(eq(brands.organizationId, p.user.organizationId!)).orderBy(asc(brands.createdAt));
    return c.json(rows.filter((b) => reaches(p, { orgId: b.organizationId, brandId: b.id })));
  });

  app.post("/brands", async (c) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    demand(p, "brand.manage", { orgId });
    return c.json(await createBrand(db, orgId, await c.req.json<BrandInput>(), actorOf(p)), 201);
  });

  app.get("/brands/:brandId/branches", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    const rows = await db.select().from(branches).where(eq(branches.brandId, t.brandId!)).orderBy(asc(branches.createdAt));
    return c.json(rows.filter((b) => reaches(p, { orgId: t.orgId, brandId: b.brandId, branchId: b.id })));
  });

  /** Creating a branch also issues its first QR token. */
  app.post("/brands/:brandId/branches", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "branch.manage", t);
    const b = await c.req.json<{ slug: string; nameEn: string; nameAr: string }>();
    return c.json(await createBranch(db, t.brandId!, b, actorOf(p)), 201);
  });

  /* ----- imports ----- */

  /**
   * Upload a spreadsheet, or a PDF or photo of a menu for Claude to read. Either way the result is
   * a preview nobody has accepted yet. For PDFs and photos, send estimate=1 first to see what it
   * would cost (nothing is paid); the real upload refuses with 402 when it would go over budget.
   */
  app.post("/brands/:brandId/imports", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "import.run", t);
    const form = await c.req.formData();
    const files = form.getAll("file").filter((f): f is File => f instanceof File);
    // Foodics exports a menu as several CSV files, sent together, each in its own field (products, categories...).
    const slotted = FOODICS_FILE_KINDS.flatMap((kind) => form.getAll(kind).filter((f): f is File => f instanceof File).map((f) => ({ kind, f })));
    const file = files[0] ?? slotted[0]?.f;
    if (!file) throw new HTTPException(400, { message: "Upload a file in the 'file' field" });
    if (slotted.length || files.length > 1 || /\.csv$/i.test(file.name)) {
      const all: { kind?: FoodicsFileKind; f: File }[] = [...slotted, ...files.map((f) => ({ f }))];
      const parts = await Promise.all(all.map(async ({ kind, f }) => ({ ...(kind ? { kind } : {}), name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));
      let bundle: FoodicsBundle;
      try {
        bundle = bundleFoodics(parts);
      } catch (e) {
        // Each file's problem, so the page can show it under the slot it was uploaded in.
        if (e instanceof FoodicsFilesError) return c.json({ error: e.message, fileProblems: e.problems }, 400);
        throw new HTTPException(400, { message: e instanceof Error ? e.message : String(e) });
      }
      return c.json(await createPosImport(db, deps.store, t.orgId, t.brandId!, "foodics", bundle.products!.name, packFoodics(bundle), actorOf(p)), 201);
    }
    if (mediaTypeOf(file)) {
      if (!deps.ai) throw new HTTPException(503, { message: "Reading PDFs and photos isn't set up yet. Upload a spreadsheet instead." });
      // An optional note from the person for Claude ("prices include VAT", "page 2 is breakfast").
      const context = importContext(form.get("context"));
      if (form.get("estimate") === "1") return c.json(await estimateAiImport(db, deps.ai, t.orgId, t.brandId!, file, context));
      return c.json(await createAiImportJob(db, deps.ai, t.orgId, t.brandId!, file, actorOf(p), context), 201);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const pos = detectPos(bytes, file.name);
    if (pos) return c.json(await createPosImport(db, deps.store, t.orgId, t.brandId!, pos, file.name, bytes, actorOf(p)), 201);
    const job = await createImportJob(db, t.brandId!, file.name, bytes.buffer, actorOf(p));
    return c.json(job, 201);
  });

  /** POS imports: say which branch and channel each of the file's price lists is for, and match again. */
  app.put("/imports/:id/pos-lists", async (c) => {
    const p = merchant(c);
    demand(p, "import.run", await importTarget(db, p, c.req.param("id")));
    const body = await c.req.json<{ lists?: { listId: string; branchId: string | null; channel: string; newBranch?: boolean }[] }>();
    if (!Array.isArray(body.lists)) throw new HTTPException(400, { message: "Send the lists to change" });
    // A list can start a new branch of the import's brand, named from the list.
    if (body.lists.some((l) => l.newBranch)) demand(p, "branch.manage", await importTarget(db, p, c.req.param("id")));
    return c.json(await remapPosImport(db, deps.store, c.req.param("id"), body.lists, actorOf(p)));
  });

  /** POS imports: { merges: { [setId]: { merge, prices? } } } — which repeated choices to merge, then match again. */
  app.put("/imports/:id/pos-merges", async (c) => {
    const p = merchant(c);
    demand(p, "import.run", await importTarget(db, p, c.req.param("id")));
    const body = await c.req.json<{ merges?: PosMerges }>();
    if (!body.merges || typeof body.merges !== "object") throw new HTTPException(400, { message: "Send the merges" });
    return c.json(await mergePosImport(db, deps.store, c.req.param("id"), body.merges, actorOf(p)));
  });

  /** The brand's dishes still without a photo whose POS item has one, for the dashboard to copy (?provider=, default foodics). */
  app.get("/brands/:brandId/pos-photos", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, ["catalog.edit", "media.upload"], t);
    const provider = c.req.query("provider") ?? "foodics";
    if (!(provider in POS_ADAPTERS)) throw new HTTPException(404, { message: "Unknown POS" });
    return c.json({ photos: await missingPosPhotos(db, deps.store, t.orgId, t.brandId!, provider as PosProvider) });
  });

  /**
   * A dish's photo as the POS keeps it (?url=, a Foodics image link from an accepted import), for
   * the dashboard to resize and upload as the dish's photo like any other.
   */
  app.get("/products/:id/pos-photo", async (c) => {
    const p = merchant(c);
    const t = await productTarget(db, p, c.req.param("id"));
    demand(p, ["catalog.edit", "media.upload"], t);
    const { bytes, contentType } = await fetchPosPhoto(c.req.query("url") ?? "", deps.photoFetch);
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { "content-type": contentType, "cache-control": "no-store" });
  });

  /**
   * The latest uploaded POS file with the platform's current prices written in, for the brands the
   * person can import for (?brandId= narrows it to one). Load it into the POS as is.
   */
  app.get("/pos/:provider/export", async (c) => {
    const p = merchant(c);
    const provider = c.req.param("provider");
    if (!(provider in POS_ADAPTERS)) throw new HTTPException(404, { message: "Unknown POS" });
    const orgId = p.user.organizationId!;
    const only = c.req.query("brandId");
    const orgBrands = await db.select({ id: brands.id }).from(brands).where(eq(brands.organizationId, orgId));
    const brandIds = orgBrands.map((b) => b.id).filter((id) => (!only || id === only) && can(p, "import.run", { orgId, brandId: id }));
    if (!brandIds.length) throw new HTTPException(403, { message: "You can't export menus for this organization" });
    const x = await exportPos(db, deps.store, orgId, provider as PosProvider, brandIds, c.req.query("file") || undefined);
    await audit(db, { ...actorOf(p), action: "pos.export", entity: "organization", entityId: orgId, brandId: only ?? null, branchId: null, after: { provider, brandIds, baseFile: x.baseFile, changed: x.changed, skipped: x.skipped } });
    return c.body(x.file as Uint8Array<ArrayBuffer>, 200, {
      "content-type": x.contentType,
      "content-disposition": `attachment; filename="export${POS_ADAPTERS[provider as PosProvider]!.extension}"; filename*=UTF-8''${encodeURIComponent(x.fileName)}`,
      "cache-control": "no-store",
      "x-prices-changed": String(x.changed),
      "x-prices-unmatched": String(x.unmatched.length),
      ...(x.reason ? { "x-export-reason": x.reason } : {}),
    });
  });

  /** What an export would write, and every saved branch or delivery price it can't put in the file and why. Nothing is downloaded. */
  app.get("/pos/:provider/export/check", async (c) => {
    const p = merchant(c);
    const provider = c.req.param("provider");
    if (!(provider in POS_ADAPTERS)) throw new HTTPException(404, { message: "Unknown POS" });
    const orgId = p.user.organizationId!;
    const only = c.req.query("brandId");
    const orgBrands = await db.select({ id: brands.id }).from(brands).where(eq(brands.organizationId, orgId));
    const brandIds = orgBrands.map((b) => b.id).filter((id) => (!only || id === only) && can(p, "import.run", { orgId, brandId: id }));
    if (!brandIds.length) throw new HTTPException(403, { message: "You can't export menus for this organization" });
    const x = await exportPos(db, deps.store, orgId, provider as PosProvider, brandIds, c.req.query("file") || undefined);
    return c.json({ changed: x.changed, reason: x.reason, baseFile: x.baseFile, unmatched: x.unmatched });
  });

  /** This month's AI import spend and limits, shown before any paid import. */
  app.get("/brands/:brandId/imports/ai-budget", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "import.run", t);
    if (!deps.ai) return c.json({ enabled: false });
    const { spentMicros: _, ...budget } = await aiBudget(db, deps.ai, t.orgId, t.brandId!);
    return c.json({ enabled: true, ...budget });
  });

  app.get("/imports/:id", async (c) => {
    const p = merchant(c);
    demand(p, "import.run", await importTarget(db, p, c.req.param("id")));
    const [job] = await db.select().from(importJobs).where(eq(importJobs.id, c.req.param("id")));
    if (!job) throw notFound("Import");
    // Restaurants see AI use in credits; the dollar cost stays on the super admin's cost page.
    const { aiCostMicroUsd, ...shown } = job;
    return c.json({ ...shown, aiCredits: creditsFor(deps.ai?.config ?? DEFAULT_AI_CONFIG, Number(aiCostMicroUsd ?? 0)) });
  });

  /** Accepting writes master content and prices, so it needs those capabilities as well as import.run. */
  app.post("/imports/:id/accept", async (c) => {
    const p = merchant(c);
    const t = await importTarget(db, p, c.req.param("id"));
    const [job] = await db.select({ kind: importJobs.kind }).from(importJobs).where(eq(importJobs.id, c.req.param("id")));
    if (job?.kind === "deyafa") {
      // POS imports also set branch prices.
      demand(p, ["import.run", "catalog.edit", "price.edit", "branch.price.edit"], t);
      return c.json(await acceptPosImport(db, c.req.param("id"), await c.req.json<PosAcceptBody>().catch(() => ({})), actorOf(p)));
    }
    demand(p, ["import.run", "catalog.edit", "price.edit"], t);
    const body = await c.req.json<{ mode?: string; confirmRemovals?: boolean }>().catch(() => ({}) as { mode?: string; confirmRemovals?: boolean });
    return c.json(await acceptImport(db, c.req.param("id"), actorOf(p), { mode: importMode(body.mode), confirmRemovals: body.confirmRemovals === true }));
  });

  /** Everything accepting a sheet in this mode would add, update and take out, with sections and branches. */
  app.get("/imports/:id/plan", async (c) => {
    const p = merchant(c);
    demand(p, "import.run", await importTarget(db, p, c.req.param("id")));
    return c.json(await importPlan(db, c.req.param("id"), importMode(c.req.query("mode"))));
  });

  /** Undo one accepted sheet or PDF import: only what it changed goes back. */
  app.post("/imports/:id/undo", async (c) => {
    const p = merchant(c);
    const t = await importTarget(db, p, c.req.param("id"));
    demand(p, ["import.run", "catalog.edit", "price.edit"], t);
    return c.json(await undoImport(db, c.req.param("id"), actorOf(p)));
  });

  /** The brand's latest import that can still be undone, so the Import page can offer it. */
  app.get("/brands/:brandId/imports/last", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "import.run", t);
    return c.json({ last: await lastUndoableImport(db, t.brandId!) });
  });

  /* ----- master catalog ----- */

  app.get("/brands/:brandId/catalog", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "catalog.view", t);
    return c.json(await loadCatalog(db, t.brandId!));
  });

  const FIELD_LABEL = { nameEn: "English name", nameAr: "Arabic name", descriptionEn: "English description", descriptionAr: "Arabic description", price: "price", imageUrl: "image", sku: "SKU", posRef: "POS reference", badges: "badges", dietary: "dietary tags" } as const;
  /**
   * Edit master product content or price. Every branch picks it up on its next publish.
   * Send `was` with the values the editor started from to have stale saves refused (409).
   */
  app.patch("/products/:id", async (c) => {
    const p = merchant(c);
    const id = c.req.param("id");
    const t = await productTarget(db, p, id);
    const body = await c.req.json<Partial<{ nameEn: string; nameAr: string; descriptionEn: string; descriptionAr: string; price: number | null; imageUrl: string | null; sku: string | null; posRef: string | null; badges: string[]; dietary: string[] }>>();
    if ("price" in body && !isPrice(body.price)) throw new HTTPException(400, { message: "price must be a whole number of piastres, or null" });
    if ("sku" in body) body.sku = internalRef(body.sku, "sku");
    if ("posRef" in body) body.posRef = internalRef(body.posRef, "posRef");
    for (const [k, known] of [["badges", BADGES], ["dietary", DIETARY]] as const) {
      if (!(k in body)) continue;
      const clean = cleanTags(body[k], known);
      if (!clean || clean.length !== new Set(body[k]).size) throw new HTTPException(400, { message: `${k} must be a list of: ${known.join(", ")}` });
      body[k] = clean;
    }
    const allowed = ["nameEn", "nameAr", "descriptionEn", "descriptionAr", "price", "imageUrl", "sku", "posRef", "badges", "dietary"] as const;
    const set = Object.fromEntries(allowed.filter((k) => k in body).map((k) => [k, body[k]]));
    demand(p, [...("price" in set ? (["price.edit"] as const) : []), ...(Object.keys(set).some((k) => k !== "price") ? (["catalog.edit"] as const) : [])], t);
    const [before] = await db.select().from(products).where(eq(products.id, id));
    if (!before) throw notFound("Product");
    // PRD 10: no silent last-write-wins. `was` holds each field as the editor first saw it; if
    // someone else has changed that field since, refuse rather than overwrite their edit.
    const was = (body as { was?: Record<string, unknown> }).was;
    if (was && typeof was === "object") {
      const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
      const moved = allowed.filter((k) => k in set && k in was && !same(before[k], was[k]));
      if (moved.length)
        throw new HTTPException(409, { message: `Someone else changed this dish's ${moved.map((k) => FIELD_LABEL[k]).join(", ")} after you opened it. Close it, reopen to see their change, then apply yours again.` });
    }
    // A typed-in image link replaces an uploaded photo.
    await db.update(products).set({ ...set, ...("imageUrl" in set ? { photo: null } : {}), updatedAt: new Date() }).where(eq(products.id, id));
    await audit(db, { ...actorOf(p), action: "update", entity: "product", entityId: id, before, after: set });
    return c.json({ ok: true });
  });

  /* ----- branch menus ----- */

  /** Master catalog merged with this branch's activations, overrides and availability. */
  app.get("/branches/:branchId/products", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "catalog.view", t);
    const { products: all } = await loadCatalog(db, t.brandId);
    const states = new Map((await loadBranchStates(db, t.branchId)).map((s) => [s.productId, s]));
    const backAt = new Map(
      (await db.select({ productId: branchProducts.productId, at: branchProducts.soldOutUntil }).from(branchProducts).where(and(eq(branchProducts.branchId, t.branchId), isNotNull(branchProducts.soldOutUntil)))).map((r) => [r.productId, r.at]),
    );
    return c.json(
      all.map((prod) => {
        const s = states.get(prod.id);
        return {
          ...prod,
          active: !!s,
          availability: s?.availability ?? null,
          /** Sold out for today only: when it comes back by itself. */
          soldOutUntil: backAt.get(prod.id) ?? null,
          priceOverride: s?.priceOverride ?? null,
          optionPriceOverrides: s?.optionPriceOverrides ?? {},
          optionAvailability: s?.optionAvailability ?? {},
          effectivePrice: s?.priceOverride ?? prod.price,
        };
      }),
    );
  });

  /** Activate every master product in the branch (used when opening a branch). */
  app.post("/branches/:branchId/activate-all", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "branch.assign", t);
    const all = await db.select({ id: products.id }).from(products).where(and(eq(products.brandId, t.brandId), isNull(products.archivedAt)));
    if (all.length) await db.insert(branchProducts).values(all.map((x) => ({ branchId: t.branchId, productId: x.id }))).onConflictDoNothing();
    await audit(db, { ...actorOf(p), action: "activate_all", entity: "branch", entityId: t.branchId, after: { count: all.length } });
    return c.json({ activated: all.length });
  });

  /**
   * Activate/deactivate a product in a branch, set availability, or set/clear its price override.
   * Each part needs its own capability, so staff can mark sold out without touching prices.
   * A sold-out change by someone with availability.publish goes live at once as an availability-only
   * release; nothing else waiting in the draft goes with it. With only availability.submit, it waits
   * for the next publish.
   */
  app.put("/branches/:branchId/products/:productId", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    const { branchId } = t;
    const productId = c.req.param("productId");
    await assertProductInBrand(db, productId, t.brandId);
    const body = await c.req.json<{ active?: boolean; availability?: "available" | "sold_out" | "hidden"; priceOverride?: number | null; forToday?: boolean }>();
    if (body.forToday && body.availability !== "sold_out") throw new HTTPException(400, { message: "forToday goes with availability sold_out" });
    if ("priceOverride" in body && !isPrice(body.priceOverride)) throw new HTTPException(400, { message: "priceOverride must be a whole number of piastres, or null" });
    const before = await getBranchProduct(db, branchId, productId);
    const changesAssignment = body.active === false || !before;
    const availabilityLive = !!body.availability && can(p, "availability.publish", t);
    demand(p, [...(changesAssignment ? (["branch.assign"] as const) : []), ...(body.availability && !availabilityLive ? (["availability.submit"] as const) : []), ...("priceOverride" in body ? (["branch.price.edit"] as const) : [])], t);
    const where = and(eq(branchProducts.branchId, branchId), eq(branchProducts.productId, productId));
    if (body.active === false) {
      await db.delete(branchProducts).where(where);
    } else {
      // Sold out "for today only" comes back by itself the next morning (restock.ts); any other availability change cancels that.
      const soldOutUntil = body.forToday ? nextRestock(new Date(), (await getBranchWithBrand(db, branchId))!.branch.timezone) : null;
      const set = {
        ...(body.availability ? { availability: body.availability, soldOutUntil } : {}),
        ...("priceOverride" in body ? { priceOverride: body.priceOverride ?? null } : {}),
        updatedAt: new Date(),
      };
      await db.insert(branchProducts).values({ branchId, productId, ...set }).onConflictDoUpdate({ target: [branchProducts.branchId, branchProducts.productId], set });
    }
    const after = await getBranchProduct(db, branchId, productId);
    await audit(db, { ...actorOf(p), action: "update", entity: "branch_product", entityId: `${branchId}/${productId}`, before, after });
    if (body.forToday) await forgetNextRelease(store.kv);
    const released = availabilityLive ? await publishAvailability(db, store, branchId, actorOf(p)) : null;
    return c.json({ ...(after ?? { active: false }), publishedAvailability: released?.publicationId ?? null });
  });

  app.put("/branches/:branchId/options/:optionId/price", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "branch.price.edit", t);
    const { branchId } = t;
    const optionId = c.req.param("optionId");
    await assertOptionInBrand(db, optionId, t.brandId);
    const { price } = await c.req.json<{ price: number | null }>();
    if (!isPrice(price)) throw new HTTPException(400, { message: "price must be a whole number of piastres, or null" });
    const where = and(eq(branchOptionPrices.branchId, branchId), eq(branchOptionPrices.optionId, optionId));
    if (price === null) await db.delete(branchOptionPrices).where(where);
    else await db.insert(branchOptionPrices).values({ branchId, optionId, price }).onConflictDoUpdate({ target: [branchOptionPrices.branchId, branchOptionPrices.optionId], set: { price } });
    await audit(db, { ...actorOf(p), action: "update", entity: "branch_option_price", entityId: `${branchId}/${optionId}`, after: { price } });
    return c.json({ ok: true });
  });

  /* ----- preview, publish, QR ----- */

  app.get("/branches/:branchId/preview", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "catalog.view", t);
    const snap = await draftSnapshot(db, t.branchId);
    if (!snap) throw notFound("Branch");
    // What guests would see at ?at= (default now): which menus are on and every price with offers applied.
    const at = c.req.query("at") ? new Date(c.req.query("at")!) : new Date();
    if (Number.isNaN(at.getTime())) throw new HTTPException(400, { message: "at must be a date and time" });
    const now = menuAt(snap, at);
    const prices = Object.fromEntries(Object.values(snap.products).map((prod) => [prod.id, priceAt(prod, at, now.timezone)]));
    return c.json({ ...snap, view: { at: at.toISOString(), ...now, prices } });
  });

  app.get("/branches/:branchId/publications", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "catalog.view", t);
    return c.json(await db.select().from(publications).where(eq(publications.branchId, t.branchId)).orderBy(desc(publications.createdAt)));
  });

  return app;
}
