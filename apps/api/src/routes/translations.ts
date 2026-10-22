import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { eq, inArray } from "drizzle-orm";
import type { Locale, TextKind } from "@menu/core";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { estimateTranslations, suggestTranslations, type TranslateAsk } from "../ai-translate";
import { brandTarget, demand } from "../auth/access";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";

const { products, categories, optionGroups, options } = schema;

const bad = (message: string) => new HTTPException(400, { message });

/** One missing text, typed in on the Translations page. */
interface Fill {
  kind: TextKind;
  id: string;
  missing: Locale;
  text: string;
}

const KINDS: TextKind[] = ["name", "description", "section", "group", "option"];

function checkAsks(v: unknown): TranslateAsk[] {
  if (!Array.isArray(v) || !v.length) throw bad("items must be a list of texts");
  return v.map((raw, i) => {
    const f = (raw ?? {}) as Record<string, unknown>;
    if (!KINDS.includes(f.kind as TextKind) || typeof f.id !== "string" || (f.missing !== "en" && f.missing !== "ar")) throw bad(`Text ${i + 1}: give its kind, id and the missing language`);
    return { kind: f.kind as TextKind, id: f.id, missing: f.missing };
  });
}

function checkFills(v: unknown): Fill[] {
  if (!Array.isArray(v) || !v.length) throw bad("fills must be a list of texts");
  if (v.length > 2000) throw bad("Send at most 2000 texts at a time");
  return v.map((raw, i) => {
    const f = (raw ?? {}) as Record<string, unknown>;
    if (!KINDS.includes(f.kind as TextKind)) throw bad(`Text ${i + 1}: kind must be name, description, section, group or option`);
    if (typeof f.id !== "string" || !f.id) throw bad(`Text ${i + 1}: id is missing`);
    if (f.missing !== "en" && f.missing !== "ar") throw bad(`Text ${i + 1}: missing must be en or ar`);
    const text = typeof f.text === "string" ? f.text.trim() : "";
    if (!text) throw bad(`Text ${i + 1}: type the translation`);
    if (text.length > (f.kind === "description" ? 2000 : 200)) throw bad(`Text ${i + 1} is too long`);
    return { kind: f.kind as TextKind, id: f.id, missing: f.missing, text };
  });
}

/**
 * Filling in text that exists in only one language (Deyafa items are Arabic only; a sheet may
 * have only English). Only empty fields are written, so a translation typed here never replaces
 * one someone else saved in the meantime; those come back as skipped.
 */
export function registerTranslationRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  /**
   * Translations suggested by Claude for texts still missing one language: { items, estimate? }.
   * With estimate, only what it would cost. Paid from the organization's monthly AI credits, so it
   * needs import.run as well as catalog.edit; nothing is saved until someone saves the suggestions.
   */
  app.post("/brands/:brandId/translations/suggest", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, ["catalog.edit", "import.run"], t);
    if (!deps.ai) throw new HTTPException(503, { message: "AI suggestions aren't set up yet. Type the translations instead." });
    const body = await c.req.json<{ items?: unknown; estimate?: unknown }>();
    const asks = checkAsks(body.items);
    if (body.estimate === true) return c.json(await estimateTranslations(db, deps.ai, t.orgId, t.brandId!, asks));
    return c.json(await suggestTranslations(db, deps.ai, t.orgId, t.brandId!, asks, actorOf(p)));
  });

  app.put("/brands/:brandId/translations", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "catalog.edit", t);
    const fills = checkFills((await c.req.json<{ fills?: unknown }>()).fills);
    const ids = (k: TextKind[]) => [...new Set(fills.filter((f) => k.includes(f.kind)).map((f) => f.id))];

    // Everything named must belong to this brand.
    const productIds = ids(["name", "description"]);
    const prods = productIds.length ? await db.select().from(products).where(inArray(products.id, productIds)) : [];
    const sectionIds = ids(["section"]);
    const secs = sectionIds.length ? await db.select().from(categories).where(inArray(categories.id, sectionIds)) : [];
    const groupIds = ids(["group"]);
    const groups = groupIds.length
      ? await db.select({ group: optionGroups, brandId: products.brandId }).from(optionGroups).innerJoin(products, eq(products.id, optionGroups.productId)).where(inArray(optionGroups.id, groupIds))
      : [];
    const optionIds = ids(["option"]);
    const opts = optionIds.length
      ? await db
          .select({ option: options, productId: optionGroups.productId, brandId: products.brandId })
          .from(options)
          .innerJoin(optionGroups, eq(optionGroups.id, options.groupId))
          .innerJoin(products, eq(products.id, optionGroups.productId))
          .where(inArray(options.id, optionIds))
      : [];
    const mine = <T>(rows: T[], brand: (r: T) => string) => rows.filter((r) => brand(r) === t.brandId);
    const prodById = new Map(mine(prods, (r) => r.brandId).map((r) => [r.id, r]));
    const secById = new Map(mine(secs, (r) => r.brandId).map((r) => [r.id, r]));
    const groupById = new Map(mine(groups, (r) => r.brandId).map((r) => [r.group.id, r.group]));
    const optById = new Map(mine(opts, (r) => r.brandId).map((r) => [r.option.id, r]));
    for (const f of fills) {
      const known = f.kind === "section" ? secById.has(f.id) : f.kind === "group" ? groupById.has(f.id) : f.kind === "option" ? optById.has(f.id) : prodById.has(f.id);
      if (!known) throw new HTTPException(404, { message: `${f.kind === "section" ? "Section" : f.kind === "group" ? "Group" : f.kind === "option" ? "Option" : "Dish"} ${f.id} not found in this brand` });
    }

    const col = (f: Fill) => (f.kind === "description" ? (f.missing === "en" ? "descriptionEn" : "descriptionAr") : f.missing === "en" ? "nameEn" : "nameAr");
    let filled = 0;
    const skipped: Fill[] = [];
    await db.transaction(async (tx) => {
      // Per dish: what was filled, logged on the dish so its editors count as authors (like any catalog edit).
      const byProduct = new Map<string, Record<string, unknown>>();
      const logOn = (productId: string, key: string, text: string) => byProduct.set(productId, { ...byProduct.get(productId), [key]: text });
      for (const f of fills) {
        const k = col(f);
        if (f.kind === "name" || f.kind === "description") {
          const row = prodById.get(f.id)!;
          if ((row[k as "nameEn"] ?? "").trim()) {
            skipped.push(f);
            continue;
          }
          row[k as "nameEn"] = f.text;
          await tx.update(products).set({ [k]: f.text, updatedAt: new Date() }).where(eq(products.id, f.id));
          logOn(f.id, k, f.text);
        } else if (f.kind === "section") {
          const row = secById.get(f.id)!;
          if ((row[k as "nameEn"] ?? "").trim()) {
            skipped.push(f);
            continue;
          }
          row[k as "nameEn"] = f.text;
          await tx.update(categories).set({ [k]: f.text }).where(eq(categories.id, f.id));
          // Logged on the brand, like any section edit, so whoever filled it counts as an author.
          await audit(tx, { ...actorOf(p), action: "update", entity: "brand", entityId: t.brandId!, before: { section: f.id, [k]: "" }, after: { section: f.id, [k]: f.text } });
        } else if (f.kind === "group") {
          const row = groupById.get(f.id)!;
          if ((row[k as "nameEn"] ?? "").trim()) {
            skipped.push(f);
            continue;
          }
          row[k as "nameEn"] = f.text;
          await tx.update(optionGroups).set({ [k]: f.text }).where(eq(optionGroups.id, f.id));
          await tx.update(products).set({ updatedAt: new Date() }).where(eq(products.id, row.productId));
          logOn(row.productId, `group ${f.id} ${k}`, f.text);
        } else {
          const r = optById.get(f.id)!;
          if ((r.option[k as "nameEn"] ?? "").trim()) {
            skipped.push(f);
            continue;
          }
          r.option[k as "nameEn"] = f.text;
          await tx.update(options).set({ [k]: f.text }).where(eq(options.id, f.id));
          await tx.update(products).set({ updatedAt: new Date() }).where(eq(products.id, r.productId));
          logOn(r.productId, `option ${f.id} ${k}`, f.text);
        }
        filled++;
      }
      for (const [productId, after] of byProduct) await audit(tx, { ...actorOf(p), action: "update", entity: "product", entityId: productId, after });
    });
    return c.json({ filled, skipped });
  });
}
