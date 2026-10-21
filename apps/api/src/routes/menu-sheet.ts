import type { Hono } from "hono";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { schema } from "@menu/db";
import { writeMenuWorkbook, type MenuSheetRow } from "@menu/importer";
import { audit } from "../audit";
import { brandTarget, demand } from "../auth/access";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";

const { brands, products, optionGroups, options, categories, placements } = schema;

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const pounds = (minor: number | null) => (minor === null ? null : minor / 100);
const attachment = (name: string) => `attachment; filename="menu.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`;

/**
 * The menu sheet in the Import page's Excel layout: a blank template to fill in by hand, and a
 * brand's master catalog written the same way, so it can be edited and imported back.
 */
export function registerMenuSheetRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  app.get("/import-template", async (c) => {
    merchant(c);
    const file = await writeMenuWorkbook([]);
    return c.body(file as Uint8Array<ArrayBuffer>, 200, { "content-type": XLSX, "content-disposition": attachment("menu-template.xlsx"), "cache-control": "no-store" });
  });

  /** The master catalog, draft changes included: one row per dish in each section it is in. */
  app.get("/brands/:brandId/menu-sheet", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "catalog.view", t);
    const [brand] = await db.select().from(brands).where(eq(brands.id, t.brandId!));

    const dishes = await db.select().from(products).where(and(eq(products.brandId, t.brandId!), isNull(products.archivedAt))).orderBy(asc(products.createdAt), asc(products.id));
    const ids = dishes.map((d) => d.id);
    const sections = await db.select().from(categories).where(and(eq(categories.brandId, t.brandId!), isNull(categories.archivedAt))).orderBy(asc(categories.sort), asc(categories.id));
    const placed = ids.length ? await db.select().from(placements).where(inArray(placements.productId, ids)).orderBy(asc(placements.sort)) : [];
    const groups = ids.length ? await db.select().from(optionGroups).where(inArray(optionGroups.productId, ids)).orderBy(asc(optionGroups.sort), asc(optionGroups.id)) : [];
    const opts = groups.length ? await db.select().from(options).where(inArray(options.groupId, groups.map((g) => g.id))).orderBy(asc(options.sort), asc(options.id)) : [];

    const additions = new Map<string, MenuSheetRow["additions"]>();
    for (const g of groups) {
      const list = additions.get(g.productId) ?? [];
      for (const o of opts.filter((o) => o.groupId === g.id)) list.push({ en: o.nameEn, ar: o.nameAr, price: pounds(o.price) });
      additions.set(g.productId, list);
    }
    const dishById = new Map(dishes.map((d) => [d.id, d]));
    const row = (d: (typeof dishes)[number], categoryEn: string, categoryAr: string): MenuSheetRow => ({
      categoryEn,
      categoryAr,
      nameEn: d.nameEn,
      nameAr: d.nameAr,
      descriptionEn: d.descriptionEn,
      descriptionAr: d.descriptionAr,
      price: pounds(d.price),
      additions: additions.get(d.id) ?? [],
    });

    const rows: MenuSheetRow[] = [];
    const listed = new Set<string>();
    for (const s of sections) {
      for (const pl of placed.filter((pl) => pl.categoryId === s.id)) {
        const d = dishById.get(pl.productId);
        if (!d) continue;
        rows.push(row(d, s.nameEn, s.nameAr));
        listed.add(d.id);
      }
    }
    // Dishes in no live section still belong in the sheet, or importing it back would leave them out.
    for (const d of dishes) if (!listed.has(d.id)) rows.push(row(d, "", ""));

    const file = await writeMenuWorkbook(rows);
    await audit(db, { ...actorOf(p), action: "catalog.export", entity: "brand", entityId: t.brandId!, brandId: t.brandId!, branchId: null, after: { format: "xlsx", dishes: dishes.length, rows: rows.length } });
    const slug = (brand?.slug ?? "menu").replace(/[^a-z0-9-]/gi, "") || "menu";
    return c.body(file as Uint8Array<ArrayBuffer>, 200, { "content-type": XLSX, "content-disposition": attachment(`${slug}-menu.xlsx`), "cache-control": "no-store" });
  });
}
