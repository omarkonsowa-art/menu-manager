import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, eq, inArray } from "drizzle-orm";
import { groupLimits, optionGroupProblems, type OptionGroupKind } from "@menu/core";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { assertOptionInBrand, branchTarget, can, demand, productTarget } from "../auth/access";
import { loadCatalog } from "../catalog";
import { publishAvailability } from "../publish";
import { newId } from "../ids";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";

const { optionGroups, options, branchOptionAvailability } = schema;

const bad = (message: string) => new HTTPException(400, { message });

/** One group as the dish editor sends it. Groups and options without an id are new. */
export interface OptionGroupInput {
  id?: string;
  kind: OptionGroupKind;
  nameEn: string;
  nameAr: string;
  /** Null: the kind's default. Always null for sizes. */
  min: number | null;
  max: number | null;
  options: { id?: string; nameEn: string; nameAr: string; price: number }[];
}

const KINDS: OptionGroupKind[] = ["size", "choice", "extra"];
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * Check a dish's sizes, choices and extras before saving. Throws a 400 with every problem, in
 * plain language. Sizes always mean "pick exactly one", so limits sent for them are dropped.
 */
export function checkOptionGroups(body: unknown): OptionGroupInput[] {
  if (!Array.isArray(body)) throw bad("groups must be a list");
  const problems: string[] = [];
  const groups = body.map((raw, i): OptionGroupInput => {
    const g = (raw ?? {}) as Record<string, unknown>;
    const kind = g.kind as OptionGroupKind;
    const nameEn = text(g.nameEn);
    const nameAr = text(g.nameAr);
    const label = nameEn || nameAr || `Group ${i + 1}`;
    if (!KINDS.includes(kind)) problems.push(`${label}: kind must be size, choice or extra`);
    if (!nameEn && !nameAr) problems.push(`Group ${i + 1}: give it a name in English or Arabic`);
    const list = Array.isArray(g.options) ? g.options : [];
    if (!list.length) problems.push(`${label}: add at least one option`);
    const opts = list.map((o: Record<string, unknown> | null, k) => {
      const x = o ?? {};
      const oEn = text(x.nameEn);
      const oAr = text(x.nameAr);
      if (!oEn && !oAr) problems.push(`${label}, option ${k + 1}: give it a name in English or Arabic`);
      if (!(typeof x.price === "number" && Number.isInteger(x.price) && x.price >= 0)) problems.push(`${label}, ${oEn || oAr || `option ${k + 1}`}: the price must be a whole number of piastres, 0 or more`);
      return { ...(typeof x.id === "string" ? { id: x.id } : {}), nameEn: oEn, nameAr: oAr, price: x.price as number };
    });
    const num = (v: unknown) => (v === undefined || v === null || v === "" ? null : (v as number));
    const min = kind === "size" ? null : num(g.min);
    const max = kind === "size" ? null : num(g.max);
    if (KINDS.includes(kind)) problems.push(...optionGroupProblems({ kind, name: { en: nameEn, ar: nameAr }, min, max }, opts.length));
    return { ...(typeof g.id === "string" ? { id: g.id } : {}), kind, nameEn, nameAr, min, max, options: opts };
  });
  if (groups.filter((g) => g.kind === "size").length > 1) problems.push("A dish can have only one group of sizes");
  if (problems.length) throw bad(problems.join(". "));
  return groups;
}

/**
 * Sizes, choices and extras: the brand edits each dish's groups and their master prices; a branch
 * marks single options sold out or hidden, the same way as whole dishes.
 */
export function registerOptionRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db, store } = deps;

  /**
   * Replace a dish's groups and options with the list sent, in that order. Existing ids keep their
   * branch prices, sold-out marks and promotions; anything left out is removed. Needs catalog.edit,
   * and price.edit when a price changes or a new option has one.
   */
  app.put("/products/:id/option-groups", async (c) => {
    const p = merchant(c);
    const productId = c.req.param("id");
    const t = await productTarget(db, p, productId);
    const groups = checkOptionGroups((await c.req.json<{ groups: unknown }>()).groups);

    const beforeGroups = await db.select().from(optionGroups).where(eq(optionGroups.productId, productId)).orderBy(asc(optionGroups.sort));
    const beforeOptions = beforeGroups.length ? await db.select().from(options).where(inArray(options.groupId, beforeGroups.map((g) => g.id))).orderBy(asc(options.sort)) : [];
    const groupIds = new Set(beforeGroups.map((g) => g.id));
    const optionById = new Map(beforeOptions.map((o) => [o.id, o]));
    for (const g of groups) {
      if (g.id && !groupIds.has(g.id)) throw new HTTPException(404, { message: `Group ${g.id} not found on this dish` });
      for (const o of g.options) if (o.id && !optionById.has(o.id)) throw new HTTPException(404, { message: `Option ${o.id} not found on this dish` });
    }
    // Names, order and limits are catalog content; prices need price.edit. Each is asked for only when it changes.
    const priceChanged = groups.some((g) => g.options.some((o) => (o.id ? optionById.get(o.id)!.price !== o.price : o.price !== 0)));
    const shape = (list: { id?: string; kind: string; nameEn: string; nameAr: string; min: number | null; max: number | null; options: { id?: string; nameEn: string; nameAr: string }[] }[]) =>
      JSON.stringify(list.map((g) => [g.id ?? null, g.kind, g.nameEn, g.nameAr, g.min, g.max, g.options.map((o) => [o.id ?? null, o.nameEn, o.nameAr])]));
    const contentChanged =
      shape(groups) !==
      shape(beforeGroups.map((g) => ({ ...g, min: g.minChoices, max: g.maxChoices, options: beforeOptions.filter((o) => o.groupId === g.id) })));
    demand(p, [...(contentChanged ? (["catalog.edit"] as const) : []), ...(priceChanged ? (["price.edit"] as const) : [])], t);
    if (!contentChanged && !priceChanged) return c.json((await loadCatalog(db, t.brandId)).products.find((x) => x.id === productId)!.optionGroups);

    await db.transaction(async (tx) => {
      const keepGroups = new Set(groups.flatMap((g) => (g.id ? [g.id] : [])));
      const keepOptions = new Set(groups.flatMap((g) => g.options.flatMap((o) => (o.id ? [o.id] : []))));
      const dropOptions = beforeOptions.filter((o) => !keepOptions.has(o.id)).map((o) => o.id);
      if (dropOptions.length) await tx.delete(options).where(inArray(options.id, dropOptions));
      const dropGroups = beforeGroups.filter((g) => !keepGroups.has(g.id)).map((g) => g.id);
      if (dropGroups.length) await tx.delete(optionGroups).where(inArray(optionGroups.id, dropGroups));
      for (const [i, g] of groups.entries()) {
        const row = { kind: g.kind, nameEn: g.nameEn, nameAr: g.nameAr, minChoices: g.min ?? null, maxChoices: g.max ?? null, sort: i };
        const groupId = g.id ?? newId("grp");
        if (g.id) await tx.update(optionGroups).set(row).where(eq(optionGroups.id, g.id));
        else await tx.insert(optionGroups).values({ id: groupId, productId, ...row });
        for (const [k, o] of g.options.entries()) {
          const opt = { groupId, nameEn: o.nameEn, nameAr: o.nameAr, price: o.price, sort: k };
          if (o.id) await tx.update(options).set(opt).where(eq(options.id, o.id));
          else await tx.insert(options).values({ id: newId("opt"), ...opt });
        }
      }
      await tx.update(schema.products).set({ updatedAt: new Date() }).where(eq(schema.products.id, productId));
      await audit(tx, {
        ...actorOf(p),
        action: "update",
        entity: "product_options",
        entityId: productId,
        before: beforeGroups.map((g) => ({ ...g, options: beforeOptions.filter((o) => o.groupId === g.id) })),
        after: groups,
      });
    });
    const { products } = await loadCatalog(db, t.brandId);
    return c.json(products.find((x) => x.id === productId)!.optionGroups);
  });

  /**
   * Mark one size, choice or extra sold out or hidden at a branch, or available again. Same rules
   * as a dish: with availability.publish it goes live at once as an availability-only release;
   * with availability.submit it waits for the next publish. Hiding is refused when guests could
   * then no longer pick enough options from a required group.
   */
  app.put("/branches/:branchId/options/:optionId/availability", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    const { branchId } = t;
    const optionId = c.req.param("optionId");
    await assertOptionInBrand(db, optionId, t.brandId);
    const { availability } = await c.req.json<{ availability: "available" | "sold_out" | "hidden" }>();
    if (!["available", "sold_out", "hidden"].includes(availability)) throw bad("availability must be available, sold_out or hidden");
    const live = can(p, "availability.publish", t);
    if (!live) demand(p, "availability.submit", t);

    if (availability === "hidden") {
      const [row] = await db.select({ group: optionGroups }).from(options).innerJoin(optionGroups, eq(optionGroups.id, options.groupId)).where(eq(options.id, optionId));
      const group = row!.group;
      const siblings = await db.select({ id: options.id }).from(options).where(eq(options.groupId, group.id));
      const hidden = new Set(
        (await db.select({ id: branchOptionAvailability.optionId }).from(branchOptionAvailability).where(and(eq(branchOptionAvailability.branchId, branchId), eq(branchOptionAvailability.availability, "hidden"), inArray(branchOptionAvailability.optionId, siblings.map((s) => s.id))))).map((r) => r.id),
      );
      hidden.add(optionId);
      const offered = siblings.filter((s) => !hidden.has(s.id)).length;
      const { min } = groupLimits({ kind: group.kind, min: group.minChoices, max: group.maxChoices });
      if (offered < min) throw bad(`${group.nameEn || group.nameAr}: guests must choose ${min}, so at least ${min} ${min === 1 ? "option has" : "options have"} to stay on the menu. Mark it sold out instead.`);
    }

    const where = and(eq(branchOptionAvailability.branchId, branchId), eq(branchOptionAvailability.optionId, optionId));
    const [before] = await db.select().from(branchOptionAvailability).where(where);
    if (availability === "available") await db.delete(branchOptionAvailability).where(where);
    else await db.insert(branchOptionAvailability).values({ branchId, optionId, availability }).onConflictDoUpdate({ target: [branchOptionAvailability.branchId, branchOptionAvailability.optionId], set: { availability, updatedAt: new Date() } });
    await audit(db, { ...actorOf(p), action: "update", entity: "branch_option_availability", entityId: `${branchId}/${optionId}`, before: { availability: before?.availability ?? "available" }, after: { availability } });
    const released = live ? await publishAvailability(db, store, branchId, actorOf(p)) : null;
    return c.json({ optionId, availability, publishedAvailability: released?.publicationId ?? null });
  });
}
