import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { branchTarget, demand } from "../auth/access";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";

const { products, optionGroups, options, branchProducts, branchOptionPrices, posPriceLists, channelPrices } = schema;

/** Delivery channels every branch can price, whether or not a POS file named them yet. */
const DEFAULT_CHANNELS = ["talabat", "breadfast"];
const CHANNEL = /^[a-z0-9_]{1,32}$/;

export interface ChannelPriceRow {
  productId: string;
  /** "" for the dish itself. */
  optionId: string;
  nameEn: string;
  nameAr: string;
  optionEn?: string;
  optionAr?: string;
  posRef: string | null;
  /** What guests pay at this branch (branch price, or the master price). */
  dineIn: number | null;
  /** Channel → price; missing when the channel has no price for it. */
  prices: Record<string, number>;
}

/**
 * Delivery app prices (Talabat, Breadfast...) per branch. Guests never see them: they are kept so
 * the POS export carries every channel's prices, and so they can be changed here instead of in the POS.
 */
export function registerChannelPriceRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  app.get("/branches/:branchId/channel-prices", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "catalog.view", t);
    const branchId = t.branchId;

    const dishes = await db
      .select({ p: products, bp: branchProducts })
      .from(branchProducts)
      .innerJoin(products, eq(products.id, branchProducts.productId))
      .where(and(eq(branchProducts.branchId, branchId), isNull(products.archivedAt)));
    const productIds = dishes.map((d) => d.p.id);
    const prices = await db.select().from(channelPrices).where(eq(channelPrices.branchId, branchId));
    const groups = productIds.length ? await db.select().from(optionGroups).where(inArray(optionGroups.productId, productIds)) : [];
    const opts = groups.length ? await db.select().from(options).where(inArray(options.groupId, groups.map((g) => g.id))) : [];
    const optionOverrides = new Map((await db.select().from(branchOptionPrices).where(eq(branchOptionPrices.branchId, branchId))).map((r) => [r.optionId, r.price]));
    const groupOf = new Map(groups.map((g) => [g.id, g]));
    const priced = new Set(prices.filter((r) => r.optionId).map((r) => r.optionId));

    const channels = new Set(DEFAULT_CHANNELS);
    for (const l of await db.select({ channel: posPriceLists.channel }).from(posPriceLists).where(and(eq(posPriceLists.branchId, branchId), ne(posPriceLists.channel, "dine_in")))) channels.add(l.channel);
    for (const r of prices) channels.add(r.channel);

    const byKey = new Map<string, Record<string, number>>();
    for (const r of prices) {
      const k = `${r.productId}/${r.optionId}`;
      byKey.set(k, { ...(byKey.get(k) ?? {}), [r.channel]: r.price });
    }
    const rows: ChannelPriceRow[] = [];
    for (const { p: d, bp } of dishes) {
      const dishPrice = bp.priceOverride ?? d.price;
      rows.push({ productId: d.id, optionId: "", nameEn: d.nameEn, nameAr: d.nameAr, posRef: d.posRef, dineIn: dishPrice, prices: byKey.get(`${d.id}/`) ?? {} });
      // Options are listed when the POS sells them as items of their own, or they already have a channel price.
      for (const o of opts.filter((o) => groupOf.get(o.groupId)!.productId === d.id && (o.posRef || priced.has(o.id)))) {
        rows.push({
          productId: d.id,
          optionId: o.id,
          nameEn: d.nameEn,
          nameAr: d.nameAr,
          optionEn: o.nameEn,
          optionAr: o.nameAr,
          posRef: o.posRef,
          dineIn: optionOverrides.get(o.id) ?? o.price,
          prices: byKey.get(`${d.id}/${o.id}`) ?? {},
        });
      }
    }
    return c.json({ channels: [...channels], rows });
  });

  /** { changes: [{ productId, optionId?, channel, price }] }; price null removes that channel's price. */
  app.put("/branches/:branchId/channel-prices", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "branch.price.edit", t);
    const body = await c.req.json<{ changes?: { productId: string; optionId?: string; channel: string; price: number | null }[] }>();
    const changes = body.changes ?? [];
    if (!Array.isArray(changes) || !changes.length) throw new HTTPException(400, { message: "Nothing to change" });
    if (changes.length > 2000) throw new HTTPException(400, { message: "Too many changes at once" });

    const productIds = [...new Set(changes.map((x) => x.productId))];
    const inBrand = new Set((await db.select({ id: products.id }).from(products).where(and(inArray(products.id, productIds), eq(products.brandId, t.brandId)))).map((r) => r.id));
    const optionIds = [...new Set(changes.map((x) => x.optionId).filter((x): x is string => !!x))];
    const optionProduct = new Map(
      optionIds.length
        ? (await db.select({ id: options.id, productId: optionGroups.productId }).from(options).innerJoin(optionGroups, eq(optionGroups.id, options.groupId)).where(inArray(options.id, optionIds))).map((r) => [r.id, r.productId])
        : [],
    );
    for (const x of changes) {
      if (!inBrand.has(x.productId)) throw new HTTPException(404, { message: "Dish not found" });
      if (x.optionId && optionProduct.get(x.optionId) !== x.productId) throw new HTTPException(404, { message: "Option not found" });
      if (!CHANNEL.test(x.channel ?? "") || x.channel === "dine_in") throw new HTTPException(400, { message: "Unknown channel" });
      if (x.price !== null && (!Number.isInteger(x.price) || x.price < 0 || x.price > 100_000_000)) throw new HTTPException(400, { message: "Prices must be whole amounts of at least zero" });
    }

    await db.transaction(async (tx) => {
      for (const x of changes) {
        const key = and(eq(channelPrices.branchId, t.branchId), eq(channelPrices.channel, x.channel), eq(channelPrices.productId, x.productId), eq(channelPrices.optionId, x.optionId ?? ""));
        if (x.price === null) await tx.delete(channelPrices).where(key);
        else
          await tx
            .insert(channelPrices)
            .values({ branchId: t.branchId, channel: x.channel, productId: x.productId, optionId: x.optionId ?? "", price: x.price })
            .onConflictDoUpdate({ target: [channelPrices.branchId, channelPrices.channel, channelPrices.productId, channelPrices.optionId], set: { price: x.price, updatedAt: new Date() } });
      }
      await audit(tx, { ...actorOf(p), action: "channel_prices.update", entity: "branch", entityId: t.branchId, after: { changes } });
    });
    return c.json({ updated: changes.length });
  });
}
