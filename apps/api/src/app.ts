import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, desc, eq } from "drizzle-orm";
import type { Theme } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { loadBranchStates, loadCatalog, getBranchProduct } from "./catalog";
import { acceptImport, createImportJob } from "./imports";
import { draftSnapshot, publishBranch, rollbackBranch } from "./publish";
import { audit } from "./audit";
import { newId, newQrToken } from "./ids";
import type { MenuStore } from "./store";

const { brands, branches, products, branchProducts, branchOptionPrices, qrCodes, publications, importJobs, auditLog } = schema;

export const DEFAULT_THEME: Theme = {
  primary: "#9a3412",
  background: "#fdf8f3",
  surface: "#ffffff",
  text: "#1c1917",
  fontEn: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
  fontAr: "'Noto Kufi Arabic', 'Segoe UI', Tahoma, sans-serif",
};

export interface ApiDeps {
  db: Db;
  store: MenuStore;
  /** Base URL of the guest menu, used to build QR links. */
  guestBaseUrl: string;
}

const isPrice = (v: unknown): v is number | null => v === null || (typeof v === "number" && Number.isInteger(v) && v >= 0);

/**
 * Management API. The same app runs on Node locally and on Cloudflare Workers in production;
 * only the database client and the KV/R2 bindings passed in differ.
 *
 * Sign-in and roles are not built yet: the acting person is read from the X-Actor header
 * and recorded in the audit log. Do not expose this API publicly until auth lands.
 */
export function createApi({ db, store, guestBaseUrl }: ApiDeps) {
  const app = new Hono<{ Variables: { actor: string } }>().basePath("/api");

  app.use(async (c, next) => {
    c.set("actor", c.req.header("x-actor") || "local-dev");
    await next();
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    return c.json({ error: err.message }, 400);
  });

  const notFound = (what: string) => new HTTPException(404, { message: `${what} not found` });

  /* ----- brands and branches ----- */

  app.get("/brands", async (c) => c.json(await db.select().from(brands).orderBy(asc(brands.createdAt))));

  app.post("/brands", async (c) => {
    const b = await c.req.json<{ slug: string; nameEn: string; nameAr: string; notice?: { en: string; ar: string } }>();
    const row = { id: newId("brd"), slug: b.slug, nameEn: b.nameEn, nameAr: b.nameAr, theme: DEFAULT_THEME, notice: b.notice ?? null };
    await db.insert(brands).values(row);
    await audit(db, { actor: c.get("actor"), action: "create", entity: "brand", entityId: row.id, after: row });
    return c.json(row, 201);
  });

  app.get("/brands/:brandId/branches", async (c) =>
    c.json(await db.select().from(branches).where(eq(branches.brandId, c.req.param("brandId"))).orderBy(asc(branches.createdAt))),
  );

  /** Creating a branch also issues its first QR token. */
  app.post("/brands/:brandId/branches", async (c) => {
    const b = await c.req.json<{ slug: string; nameEn: string; nameAr: string }>();
    const row = { id: newId("brn"), brandId: c.req.param("brandId"), slug: b.slug, nameEn: b.nameEn, nameAr: b.nameAr };
    await db.insert(branches).values(row);
    const token = newQrToken();
    await db.insert(qrCodes).values({ token, branchId: row.id, label: "Tables" });
    await audit(db, { actor: c.get("actor"), action: "create", entity: "branch", entityId: row.id, after: row });
    return c.json({ ...row, qrToken: token }, 201);
  });

  /* ----- imports ----- */

  app.post("/brands/:brandId/imports", async (c) => {
    const form = await c.req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new HTTPException(400, { message: "Upload a spreadsheet in the 'file' field" });
    const job = await createImportJob(db, c.req.param("brandId"), file.name, await file.arrayBuffer(), c.get("actor"));
    return c.json(job, 201);
  });

  app.get("/imports/:id", async (c) => {
    const [job] = await db.select().from(importJobs).where(eq(importJobs.id, c.req.param("id")));
    if (!job) throw notFound("Import");
    return c.json(job);
  });

  app.post("/imports/:id/accept", async (c) => c.json(await acceptImport(db, c.req.param("id"), c.get("actor"))));

  /* ----- master catalog ----- */

  app.get("/brands/:brandId/catalog", async (c) => c.json(await loadCatalog(db, c.req.param("brandId"))));

  /** Edit master product content or price. Every branch picks it up on its next publish. */
  app.patch("/products/:id", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json<Partial<{ nameEn: string; nameAr: string; descriptionEn: string; descriptionAr: string; price: number | null; imageUrl: string | null }>>();
    if ("price" in body && !isPrice(body.price)) throw new HTTPException(400, { message: "price must be a whole number of piastres, or null" });
    const allowed = ["nameEn", "nameAr", "descriptionEn", "descriptionAr", "price", "imageUrl"] as const;
    const set = Object.fromEntries(allowed.filter((k) => k in body).map((k) => [k, body[k]]));
    const [before] = await db.select().from(products).where(eq(products.id, id));
    if (!before) throw notFound("Product");
    await db.update(products).set({ ...set, updatedAt: new Date() }).where(eq(products.id, id));
    await audit(db, { actor: c.get("actor"), action: "update", entity: "product", entityId: id, before, after: set });
    return c.json({ ok: true });
  });

  /* ----- branch menus ----- */

  /** Master catalog merged with this branch's activations, overrides and availability. */
  app.get("/branches/:branchId/products", async (c) => {
    const branchId = c.req.param("branchId");
    const [branch] = await db.select().from(branches).where(eq(branches.id, branchId));
    if (!branch) throw notFound("Branch");
    const { products: all } = await loadCatalog(db, branch.brandId);
    const states = new Map((await loadBranchStates(db, branchId)).map((s) => [s.productId, s]));
    return c.json(
      all.map((p) => {
        const s = states.get(p.id);
        return {
          ...p,
          active: !!s,
          availability: s?.availability ?? null,
          priceOverride: s?.priceOverride ?? null,
          optionPriceOverrides: s?.optionPriceOverrides ?? {},
          effectivePrice: s?.priceOverride ?? p.price,
        };
      }),
    );
  });

  /** Activate every master product in the branch (used when opening a branch). */
  app.post("/branches/:branchId/activate-all", async (c) => {
    const branchId = c.req.param("branchId");
    const [branch] = await db.select().from(branches).where(eq(branches.id, branchId));
    if (!branch) throw notFound("Branch");
    const all = await db.select({ id: products.id }).from(products).where(eq(products.brandId, branch.brandId));
    if (all.length) await db.insert(branchProducts).values(all.map((p) => ({ branchId, productId: p.id }))).onConflictDoNothing();
    await audit(db, { actor: c.get("actor"), action: "activate_all", entity: "branch", entityId: branchId, after: { count: all.length } });
    return c.json({ activated: all.length });
  });

  /** Activate/deactivate a product in a branch, set availability, or set/clear its price override. */
  app.put("/branches/:branchId/products/:productId", async (c) => {
    const { branchId, productId } = c.req.param();
    const body = await c.req.json<{ active?: boolean; availability?: "available" | "sold_out" | "hidden"; priceOverride?: number | null }>();
    if ("priceOverride" in body && !isPrice(body.priceOverride)) throw new HTTPException(400, { message: "priceOverride must be a whole number of piastres, or null" });
    const before = await getBranchProduct(db, branchId, productId);
    const where = and(eq(branchProducts.branchId, branchId), eq(branchProducts.productId, productId));
    if (body.active === false) {
      await db.delete(branchProducts).where(where);
    } else {
      const set = {
        ...(body.availability ? { availability: body.availability } : {}),
        ...("priceOverride" in body ? { priceOverride: body.priceOverride ?? null } : {}),
        updatedAt: new Date(),
      };
      await db.insert(branchProducts).values({ branchId, productId, ...set }).onConflictDoUpdate({ target: [branchProducts.branchId, branchProducts.productId], set });
    }
    const after = await getBranchProduct(db, branchId, productId);
    await audit(db, { actor: c.get("actor"), action: "update", entity: "branch_product", entityId: `${branchId}/${productId}`, before, after });
    return c.json(after ?? { active: false });
  });

  app.put("/branches/:branchId/options/:optionId/price", async (c) => {
    const { branchId, optionId } = c.req.param();
    const { price } = await c.req.json<{ price: number | null }>();
    if (!isPrice(price)) throw new HTTPException(400, { message: "price must be a whole number of piastres, or null" });
    const where = and(eq(branchOptionPrices.branchId, branchId), eq(branchOptionPrices.optionId, optionId));
    if (price === null) await db.delete(branchOptionPrices).where(where);
    else await db.insert(branchOptionPrices).values({ branchId, optionId, price }).onConflictDoUpdate({ target: [branchOptionPrices.branchId, branchOptionPrices.optionId], set: { price } });
    await audit(db, { actor: c.get("actor"), action: "update", entity: "branch_option_price", entityId: `${branchId}/${optionId}`, after: { price } });
    return c.json({ ok: true });
  });

  /* ----- preview, publish, QR ----- */

  app.get("/branches/:branchId/preview", async (c) => {
    const snap = await draftSnapshot(db, c.req.param("branchId"));
    if (!snap) throw notFound("Branch");
    return c.json(snap);
  });

  app.post("/branches/:branchId/publish", async (c) => c.json(await publishBranch(db, store, c.req.param("branchId"), c.get("actor"))));

  app.get("/branches/:branchId/publications", async (c) =>
    c.json(await db.select().from(publications).where(eq(publications.branchId, c.req.param("branchId"))).orderBy(desc(publications.createdAt))),
  );

  app.post("/branches/:branchId/rollback", async (c) => {
    const { publicationId } = await c.req.json<{ publicationId: string }>();
    await rollbackBranch(db, store, c.req.param("branchId"), publicationId, c.get("actor"));
    return c.json({ ok: true });
  });

  app.get("/branches/:branchId/qr", async (c) => {
    const rows = await db.select().from(qrCodes).where(eq(qrCodes.branchId, c.req.param("branchId")));
    return c.json(rows.map((q) => ({ ...q, url: `${guestBaseUrl}/m/${q.token}` })));
  });

  app.get("/audit", async (c) => c.json(await db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(200)));

  return app;
}
