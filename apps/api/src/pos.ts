import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import {
  NEW_DISH, POS_ADAPTERS, applyMerges, buildPosPreview, combinedPrice, commonPrice, guessChannel, nameTokens, normalizeArabic, posChoiceCategories,
  type PosMerges, type CatalogDishRef, type CatalogOptionRef, type PosImportPreview, type PosListMapping, type PosMenu, type PosPriceChange, type PosProvider, type PosTarget,
} from "@menu/importer";
import { schema, type Db } from "@menu/db";
import { contentTypeOf, PHOTO_LIMITS, sniffImage } from "@menu/core";
import { newId } from "./ids";
import { audit, type AuditActor } from "./audit";
import { createBranch } from "./brands";
import type { MenuStore } from "./store";

/**
 * POS menu import and export (Deyafa now; any POS with an adapter in @menu/importer). The uploaded
 * file is kept, every POS item is linked to a dish or option by its code (posRef), and exporting
 * writes the platform's current prices back into that same file for the POS to load.
 */

const { brands, branches, products, categories, placements, optionGroups, options, branchProducts, branchOptionPrices, importJobs, posFiles, posPriceLists, posCodeAliases, channelPrices } = schema;

export const DINE_IN = "dine_in";

const adapterFor = (provider: PosProvider) => {
  const a = POS_ADAPTERS[provider];
  if (!a) throw new HTTPException(400, { message: `${provider} files can't be imported yet.` });
  return a;
};

const fileKey = (orgId: string, provider: PosProvider, hash: string, ext: string) => `pos/${orgId}/${provider}/${hash}${ext}`;

async function hashBytes(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function readMenu(provider: PosProvider, bytes: Uint8Array): PosMenu {
  try {
    return adapterFor(provider).read(bytes);
  } catch (e) {
    if (e instanceof HTTPException) throw e;
    throw new HTTPException(400, { message: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * Which branch a price list is for, from its name: it must name the brand ("سيخ مشوي ...") and
 * exactly one of the brand's branches ("... الدقي"). Anything unclear stays unassigned for a person.
 */
export function guessBranch(listName: string, brand: { nameAr: string; nameEn: string }, brandBranches: { id: string; nameAr: string; nameEn: string }[]): string | null {
  const list = nameTokens(listName, 1);
  const brandWords = nameTokens(brand.nameAr, 1);
  if (!brandWords.size || [...brandWords].some((w) => !list.has(w))) return null;
  const hits = brandBranches.filter((b) => {
    const own = [...nameTokens(b.nameAr, 1)].filter((w) => !brandWords.has(w));
    return own.length > 0 && own.every((w) => list.has(w));
  });
  return hits.length === 1 ? hits[0]!.id : null;
}

const CHANNEL_WORDS = nameTokens("طلبات بريد فاست كريم مرسول talabat breadfast careem mrsool", 1);

/** Where a price list sells, without its channel: "طلبات سيخ مشوي الدقي" and "سيخ مشوي الدقي" are the same place. */
const placeOf = (listName: string) => [...nameTokens(listName, 1)].filter((w) => !CHANNEL_WORDS.has(w)).sort().join(" ");

/** A branch name from a price list's name, without the brand and channel words: "سيخ مشوي الدقي" → "الدقي". */
export function branchNameFromList(listName: string, brandNameAr: string): string {
  const skip = new Set([...nameTokens(brandNameAr, 1), ...CHANNEL_WORDS]);
  const words = listName.trim().split(/\s+/).filter((w) => {
    const t = [...nameTokens(w, 1)];
    return !t.length || !t.every((x) => skip.has(x));
  });
  return words.join(" ").trim() || listName.trim();
}

/**
 * Saves the file's price lists for the organization: new ones get a guessed branch and channel, known
 * ones keep theirs. On a new upload (rematch), a known list still without a branch is guessed again,
 * so a branch added since picks up its codes; while reviewing, a list a person set to "Not used" stays so.
 */
async function syncLists(db: Db, orgId: string, provider: PosProvider, menu: PosMenu, rematch = false): Promise<PosListMapping[]> {
  const saved = await db.select().from(posPriceLists).where(and(eq(posPriceLists.organizationId, orgId), eq(posPriceLists.pos, provider)));
  const known = new Map(saved.map((l) => [l.listId, l]));
  const orgBrands = await db.select().from(brands).where(eq(brands.organizationId, orgId));
  const orgBranches = orgBrands.length ? await db.select().from(branches).where(inArray(branches.brandId, orgBrands.map((b) => b.id))) : [];
  const out: PosListMapping[] = [];
  for (const l of menu.priceLists) {
    const k = known.get(l.id);
    if (k) {
      let branchId = k.branchId;
      if (rematch && !branchId && !l.allBranches) {
        const guesses = orgBrands.map((b) => guessBranch(l.name, b, orgBranches.filter((x) => x.brandId === b.id))).filter((x): x is string => !!x);
        if (guesses.length === 1) branchId = guesses[0]!;
        // Else the branch its place's other lists are matched to ("طلبات سيخ مشوي الدقي" → the branch of "سيخ مشوي الدقي").
        else branchId = withPlaceBranches(saved).find((x) => x.listId === l.id)?.branchId ?? null;
      }
      if (k.name !== l.name || branchId !== k.branchId)
        await db.update(posPriceLists).set({ name: l.name, branchId, updatedAt: new Date() }).where(and(eq(posPriceLists.organizationId, orgId), eq(posPriceLists.pos, provider), eq(posPriceLists.listId, l.id)));
      out.push({ listId: l.id, name: l.name, branchId, channel: k.channel, ...(l.allBranches ? { allBranches: true } : {}) });
      continue;
    }
    if (l.allBranches) {
      const channel = l.channel ?? DINE_IN;
      await db.insert(posPriceLists).values({ organizationId: orgId, pos: provider, listId: l.id, name: l.name, branchId: null, channel });
      out.push({ listId: l.id, name: l.name, branchId: null, channel, allBranches: true });
      continue;
    }
    const guesses = orgBrands.map((b) => guessBranch(l.name, b, orgBranches.filter((x) => x.brandId === b.id))).filter((x): x is string => !!x);
    const branchId = guesses.length === 1 ? guesses[0]! : null;
    const channel = guessChannel(l.name);
    await db.insert(posPriceLists).values({ organizationId: orgId, pos: provider, listId: l.id, name: l.name, branchId, channel });
    out.push({ listId: l.id, name: l.name, branchId, channel });
  }
  return out;
}

async function loadDishes(db: Db, brandId: string): Promise<CatalogDishRef[]> {
  const rows = await db.select().from(products).where(and(eq(products.brandId, brandId), isNull(products.archivedAt)));
  const groups = rows.length ? await db.select().from(optionGroups).where(inArray(optionGroups.productId, rows.map((r) => r.id))) : [];
  const opts = groups.length ? await db.select().from(options).where(inArray(options.groupId, groups.map((g) => g.id))) : [];
  const groupProduct = new Map(groups.map((g) => [g.id, g.productId]));
  const groupKind = new Map(groups.map((g) => [g.id, g.kind]));
  return rows.map((p) => ({
    id: p.id,
    nameEn: p.nameEn,
    nameAr: p.nameAr,
    price: p.price,
    posRef: p.posRef,
    options: opts.filter((o) => groupProduct.get(o.groupId) === p.id).map((o) => ({ id: o.id, groupId: o.groupId, kind: groupKind.get(o.groupId)!, nameEn: o.nameEn, nameAr: o.nameAr, price: o.price, posRef: o.posRef })),
  }));
}

async function brandBranchIds(db: Db, brandId: string) {
  return (await db.select({ id: branches.id }).from(branches).where(eq(branches.brandId, brandId))).map((b) => b.id);
}

/** The preview of a file as read, with the repeated choices the person chose to merge folded together. */
async function previewFor(db: Db, brandId: string, menu: PosMenu, lists: PosListMapping[], merges: PosMerges = {}): Promise<PosImportPreview> {
  const preview = buildPosPreview(applyMerges(menu, merges), lists, await brandBranchIds(db, brandId), await loadDishes(db, brandId));
  return menu.duplicates?.length ? { ...preview, duplicates: menu.duplicates, merges } : preview;
}

/** Photo links the POS keeps that the API fetches for the dashboard: Foodics' image store only, over https. */
export function isPosPhotoUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password && !u.port && /^foodics-[a-z0-9-]+\.s3(\.[a-z0-9-]+)?\.amazonaws\.com$/.test(u.hostname);
  } catch {
    return false;
  }
}

/** A POS photo's bytes, checked to be a JPG, PNG or WebP within the photo limits. */
export async function fetchPosPhoto(raw: string, fetchImpl: typeof fetch = fetch): Promise<{ bytes: Uint8Array; contentType: string }> {
  if (!isPosPhotoUrl(raw)) throw new HTTPException(400, { message: "Only photos stored by Foodics can be copied." });
  let res: Response;
  try {
    // Workers only support "follow" and "manual"; a redirect comes back as a 3xx and is refused below, so only the Foodics link itself is fetched.
    res = await fetchImpl(raw, { redirect: "manual" });
  } catch {
    throw new HTTPException(502, { message: "Couldn't reach the Foodics photo." });
  }
  if (!res.ok) throw new HTTPException(502, { message: `The Foodics photo answered ${res.status}.` });
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > PHOTO_LIMITS.bytes) throw new HTTPException(413, { message: "The Foodics photo is larger than 10 MB." });
  const head = sniffImage(bytes);
  if (!head) throw new HTTPException(415, { message: "The Foodics photo isn't a JPG, PNG or WebP image." });
  return { bytes, contentType: contentTypeOf(head.format) };
}

/**
 * Dishes still without a photo whose POS item has one in the organization's latest file of that
 * POS: photos an import offered but that weren't copied (the page was left mid-copy, or a copy failed).
 */
export async function missingPosPhotos(db: Db, store: MenuStore, orgId: string, brandId: string, provider: PosProvider) {
  const [file] = await db.select().from(posFiles).where(and(eq(posFiles.organizationId, orgId), eq(posFiles.pos, provider))).orderBy(desc(posFiles.createdAt)).limit(1);
  if (!file) return [];
  const obj = await store.r2.get(file.fileKey);
  if (!obj) return [];
  const urls = new Map<string, string>();
  for (const it of readMenu(provider, new Uint8Array(await obj.arrayBuffer())).items) if (it.imageUrl && isPosPhotoUrl(it.imageUrl)) urls.set(it.code, it.imageUrl);
  if (!urls.size) return [];
  const bare = await db
    .select({ id: products.id, posRef: products.posRef })
    .from(products)
    .where(and(eq(products.brandId, brandId), isNull(products.archivedAt), isNull(products.photo), isNull(products.imageUrl), inArray(products.posRef, [...urls.keys()])));
  return bare.map((r) => ({ productId: r.id, url: urls.get(r.posRef!)! }));
}

/** Upload: keep the file, save its price lists, and preview the match against the brand's catalog. */
export async function createPosImport(db: Db, store: MenuStore, orgId: string, brandId: string, provider: PosProvider, fileName: string, bytes: Uint8Array, by: AuditActor) {
  const adapter = adapterFor(provider);
  const menu = readMenu(provider, bytes);
  const hash = await hashBytes(bytes);
  const stored = adapter.stored ?? adapter;
  const key = fileKey(orgId, provider, hash, stored.extension);
  if (!(await store.r2.head(key))) await store.r2.put(key, bytes, { httpMetadata: { contentType: stored.contentType } });
  await db.insert(posFiles).values({ id: newId("pos"), organizationId: orgId, pos: provider, fileName, fileHash: hash, fileKey: key, uploadedBy: by.actor });
  const lists = await syncLists(db, orgId, provider, menu, true);
  const preview = await previewFor(db, brandId, menu, lists);
  const id = newId("imp");
  await db.insert(importJobs).values({ id, brandId, fileName, status: "previewed", kind: "deyafa", fileHash: hash, preview, createdBy: by.actor });
  return { id, kind: "deyafa" as const, fileName, status: "previewed" as const, preview };
}

async function jobFile(db: Db, store: MenuStore, jobId: string) {
  const [job] = await db.select().from(importJobs).where(eq(importJobs.id, jobId));
  if (!job || job.kind !== "deyafa") throw new HTTPException(404, { message: "Import not found" });
  const [brand] = await db.select().from(brands).where(eq(brands.id, job.brandId));
  const preview = job.preview as PosImportPreview;
  const provider = preview.provider;
  const [file] = await db.select().from(posFiles).where(and(eq(posFiles.organizationId, brand!.organizationId), eq(posFiles.fileHash, job.fileHash!))).limit(1);
  const obj = file ? await store.r2.get(file.fileKey) : null;
  if (!obj) throw new HTTPException(410, { message: "The uploaded file is no longer stored. Upload it again." });
  return { job, orgId: brand!.organizationId, provider, menu: readMenu(provider, new Uint8Array(await obj.arrayBuffer())) };
}

/** Change which branch and channel price lists belong to, then match again. */
export async function remapPosImport(
  db: Db,
  store: MenuStore,
  jobId: string,
  changes: { listId: string; branchId: string | null; channel: string; newBranch?: boolean }[],
  by: AuditActor,
) {
  const { job, orgId, provider, menu } = await jobFile(db, store, jobId);
  if (job.status !== "previewed") throw new HTTPException(409, { message: `Import already ${job.status}` });
  const orgBranches = new Set(
    (await db.select({ id: branches.id }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(eq(brands.organizationId, orgId))).map((b) => b.id),
  );
  const fileLists = new Map(menu.priceLists.map((l) => [l.id, l]));
  const saved = await db.select().from(posPriceLists).where(and(eq(posPriceLists.organizationId, orgId), eq(posPriceLists.pos, provider)));
  const setList = (listId: string, set: { branchId: string | null; channel?: string }) =>
    db.update(posPriceLists).set({ ...set, updatedAt: new Date() }).where(and(eq(posPriceLists.organizationId, orgId), eq(posPriceLists.pos, provider), eq(posPriceLists.listId, listId)));
  for (const c of changes) {
    let branchId = c.branchId;
    const list = fileLists.get(c.listId);
    if (c.newBranch) {
      // A branch of the import's brand, named after the list ("سيخ مشوي الدقي" → "الدقي"); rename it on the Branches page.
      if (!list || list.allBranches) throw new HTTPException(400, { message: "Unknown price list" });
      const [brand] = await db.select().from(brands).where(eq(brands.id, job.brandId));
      const name = branchNameFromList(list.name, brand!.nameAr);
      const taken = new Set((await db.select({ slug: branches.slug }).from(branches).where(eq(branches.brandId, job.brandId))).map((b) => b.slug));
      let slug = `${provider}-${c.listId}`.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 40);
      for (let n = 2; taken.has(slug); n++) slug = `${provider}-${c.listId}-${n}`.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
      branchId = (await createBranch(db, job.brandId, { slug, nameEn: name, nameAr: name }, by)).id;
      orgBranches.add(branchId);
    }
    if (branchId && !orgBranches.has(branchId)) throw new HTTPException(400, { message: "Unknown branch" });
    const channel = c.channel.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").slice(0, 32);
    if (!channel) throw new HTTPException(400, { message: "Pick a channel" });
    await setList(c.listId, { branchId, channel });
    // The same place's other channels (its Talabat and Breadfast codes) follow, unless already matched.
    if (branchId && list && !list.allBranches) {
      const place = placeOf(list.name);
      for (const other of menu.priceLists) {
        if (other.id === c.listId || other.allBranches || placeOf(other.name) !== place) continue;
        if (saved.find((x) => x.listId === other.id)?.branchId) continue;
        await setList(other.id, { branchId });
      }
    }
  }
  const lists = await syncLists(db, orgId, provider, menu);
  const preview = await previewFor(db, job.brandId, menu, lists, (job.preview as PosImportPreview).merges);
  await db.update(importJobs).set({ preview }).where(eq(importJobs.id, jobId));
  await audit(db, { ...by, action: "pos.lists", entity: "brand", entityId: job.brandId, after: { provider, changes } });
  return { id: jobId, kind: "deyafa" as const, fileName: job.fileName, status: job.status, preview };
}

/** Say which repeated choices to merge, and the price a merged option takes, then match again. */
export async function mergePosImport(db: Db, store: MenuStore, jobId: string, merges: PosMerges, by: AuditActor) {
  const { job, orgId, provider, menu } = await jobFile(db, store, jobId);
  if (job.status !== "previewed") throw new HTTPException(409, { message: `Import already ${job.status}` });
  const sets = new Map((menu.duplicates ?? []).map((d) => [d.id, d]));
  const clean: PosMerges = {};
  for (const [id, m] of Object.entries(merges ?? {})) {
    const set = sets.get(id);
    if (!set || typeof m?.merge !== "boolean") throw new HTTPException(400, { message: "Unknown repeated choices" });
    const firstCodes = new Set(set.options.map((o) => o.codes[0]!));
    const prices: Record<string, number> = {};
    for (const [code, price] of Object.entries(m.prices ?? {})) {
      if (!firstCodes.has(code) || typeof price !== "number" || !Number.isFinite(price) || price < 0) throw new HTTPException(400, { message: "Pick a price from the file for each merged choice" });
      prices[code] = price;
    }
    clean[id] = { merge: m.merge, ...(Object.keys(prices).length ? { prices } : {}) };
  }
  const lists = await syncLists(db, orgId, provider, menu);
  const preview = await previewFor(db, job.brandId, menu, lists, clean);
  await db.update(importJobs).set({ preview }).where(eq(importJobs.id, jobId));
  await audit(db, { ...by, action: "pos.merges", entity: "brand", entityId: job.brandId, after: { provider, merges: clean } });
  return { id: jobId, kind: "deyafa" as const, fileName: job.fileName, status: job.status, preview };
}

export interface PosAcceptBody {
  /** Item code → what it is in the catalog, or null for "not on our menu". Missing: the preview's match. */
  links?: Record<string, PosTarget | null>;
  /** Choice groups to add, as "itemCode:categoryCode". Missing: all of them. */
  groups?: string[];
  /** Codes of unlinked items to add as new dishes. Missing: the ones the preview proposes (create). */
  create?: string[];
  /** Offer the POS photos of dishes that have none (default true). */
  photos?: boolean;
}

export interface PosAcceptResult {
  linked: number;
  priceChanges: { productId: string; optionId?: string; name: string; from: number | null; to: number }[];
  branchPrices: number;
  channelPrices: number;
  groupsAdded: number;
  /** New dishes added from the POS, and the sections made for them. */
  created: number;
  categoriesCreated: number;
  /** Dishes with no photo whose POS item has one: the dashboard copies each into the dish's photo. */
  photos: { productId: string; url: string }[];
  /** Prices for branches where the dish isn't on the menu: left alone. */
  notOnBranch: number;
}

/**
 * Apply a POS import. The POS is the source of truth for prices: each dish gets the price most of
 * the brand's branches charge as its master price, other branches get an override, and delivery
 * channel prices are stored per branch. Links (posRef) are saved so the next import and every
 * export find the same dishes. Dishes the POS doesn't list are left alone, and existing dishes are
 * never activated. POS items with no dish here are added as new dishes (the review says which), in
 * a section named like the POS category and switched on at the branches the POS sells them at.
 */
export async function acceptPosImport(db: Db, jobId: string, body: PosAcceptBody, by: AuditActor): Promise<PosAcceptResult> {
  return db.transaction(async (tx) => {
    const [job] = await tx.select().from(importJobs).where(eq(importJobs.id, jobId));
    if (!job || job.kind !== "deyafa") throw new HTTPException(404, { message: "Import not found" });
    if (job.status !== "previewed") throw new HTTPException(409, { message: `Import already ${job.status}` });
    const preview = job.preview as PosImportPreview;
    const brandId = job.brandId;
    const dishes = await loadDishes(tx, brandId);
    const dishById = new Map(dishes.map((d) => [d.id, d]));
    const optionById = new Map(dishes.flatMap((d) => d.options.map((o) => [o.id, { ...o, productId: d.id }] as const)));
    const valid = (t: PosTarget) => (t.optionId ? optionById.get(t.optionId)?.productId === t.productId : dishById.has(t.productId));
    const branchIds = await brandBranchIds(tx, brandId);
    // Current branch prices, so only real changes are written.
    const overrides = new Map(
      branchIds.length ? (await tx.select().from(branchProducts).where(inArray(branchProducts.branchId, branchIds))).map((r) => [`${r.branchId}/${r.productId}`, r.priceOverride]) : [],
    );
    const optionOverrides = new Map(
      branchIds.length ? (await tx.select().from(branchOptionPrices).where(inArray(branchOptionPrices.branchId, branchIds))).map((r) => [`${r.branchId}/${r.optionId}`, r.price]) : [],
    );
    const channelNow = new Map(
      branchIds.length ? (await tx.select().from(channelPrices).where(inArray(channelPrices.branchId, branchIds))).map((r) => [`${r.branchId}/${r.channel}/${r.productId}/${r.optionId}`, r.price]) : [],
    );
    const result: PosAcceptResult = { linked: 0, priceChanges: [], branchPrices: 0, channelPrices: 0, groupsAdded: 0, created: 0, categoriesCreated: 0, photos: [], notOnBranch: 0 };

    // Dish prices as this import leaves them, for options whose POS price includes the dish's.
    const masterNow = new Map(dishes.map((d) => [d.id, d.price ?? 0]));
    const dishPriceAt = (branchId: string, productId: string) => overrides.get(`${branchId}/${productId}`) ?? masterNow.get(productId) ?? 0;

    const setPrices = async (t: PosTarget, prices: Record<string, Record<string, number>>, label: string, combined = false) => {
      let dineIn = prices[DINE_IN] ?? {};
      // The POS sells "dish with this choice" as one item: keep only what the choice adds.
      if (combined) dineIn = Object.fromEntries(Object.entries(dineIn).map(([b, price]) => [b, Math.max(0, price - dishPriceAt(b, t.productId))]));
      const master = commonPrice(Object.values(dineIn));
      if (master !== null) {
        if (t.optionId) {
          const o = optionById.get(t.optionId)!;
          if (o.price !== master) {
            await tx.update(options).set({ price: master }).where(eq(options.id, t.optionId));
            result.priceChanges.push({ productId: t.productId, optionId: t.optionId, name: label, from: o.price, to: master });
          }
          for (const [branchId, price] of Object.entries(dineIn)) {
            const now = optionOverrides.get(`${branchId}/${t.optionId}`);
            if (price === master) {
              if (now !== undefined) await tx.delete(branchOptionPrices).where(and(eq(branchOptionPrices.branchId, branchId), eq(branchOptionPrices.optionId, t.optionId)));
            } else {
              if (now !== price) await tx.insert(branchOptionPrices).values({ branchId, optionId: t.optionId, price }).onConflictDoUpdate({ target: [branchOptionPrices.branchId, branchOptionPrices.optionId], set: { price } });
              result.branchPrices++;
            }
          }
        } else {
          const d = dishById.get(t.productId)!;
          if (d.price !== master) {
            await tx.update(products).set({ price: master, updatedAt: new Date() }).where(eq(products.id, t.productId));
            result.priceChanges.push({ productId: t.productId, name: label, from: d.price, to: master });
          }
          masterNow.set(t.productId, master);
          for (const [branchId, price] of Object.entries(dineIn)) {
            const now = overrides.get(`${branchId}/${t.productId}`);
            if (now === undefined) {
              result.notOnBranch++;
              continue;
            }
            const priceOverride = price === master ? null : price;
            overrides.set(`${branchId}/${t.productId}`, priceOverride);
            if (priceOverride !== now) await tx.update(branchProducts).set({ priceOverride, updatedAt: new Date() }).where(and(eq(branchProducts.branchId, branchId), eq(branchProducts.productId, t.productId)));
            if (priceOverride !== null) result.branchPrices++;
          }
        }
      }
      for (const [channel, byBranch] of Object.entries(prices)) {
        if (channel === DINE_IN) continue;
        for (const [branchId, price] of Object.entries(byBranch)) {
          const optionId = t.optionId ?? "";
          result.channelPrices++;
          if (channelNow.get(`${branchId}/${channel}/${t.productId}/${optionId}`) === price) continue;
          await tx
            .insert(channelPrices)
            .values({ branchId, channel, productId: t.productId, optionId, price })
            .onConflictDoUpdate({ target: [channelPrices.branchId, channelPrices.channel, channelPrices.productId, channelPrices.optionId], set: { price, updatedAt: new Date() } });
        }
      }
    };

    const linkRef = async (code: string, t: PosTarget) => {
      // One POS item, one place in the brand's catalog: move the code if it pointed elsewhere.
      await tx.update(products).set({ posRef: null }).where(and(eq(products.brandId, brandId), eq(products.posRef, code), ne(products.id, t.optionId ? "" : t.productId)));
      const brandGroups = tx.select({ id: optionGroups.id }).from(optionGroups).innerJoin(products, eq(products.id, optionGroups.productId)).where(eq(products.brandId, brandId));
      await tx.update(options).set({ posRef: null }).where(and(eq(options.posRef, code), inArray(options.groupId, brandGroups), ne(options.id, t.optionId ?? "")));
      if (t.optionId) await tx.update(options).set({ posRef: code }).where(eq(options.id, t.optionId));
      else await tx.update(products).set({ posRef: code }).where(eq(products.id, t.productId));
    };

    const byCode = new Map(preview.items.map((i) => [i.code, i]));
    const links: { it: (typeof preview.items)[number]; t: PosTarget; combined: boolean }[] = [];
    for (const it of preview.items) {
      const chosen = body.links && it.code in body.links ? body.links[it.code] : it.match;
      if (!chosen) continue;
      const t: PosTarget = { productId: chosen.productId, ...(chosen.optionId ? { optionId: chosen.optionId } : {}) };
      if (!valid(t)) throw new HTTPException(400, { message: `"${it.name}" is linked to a dish that isn't in this brand.` });
      links.push({ it, t, combined: combinedPrice(it.role, t.optionId ? optionById.get(t.optionId)!.kind : undefined) });
    }

    // New dishes: items nobody linked that the person (or the preview) chose to add.
    const linkedCodes = new Set(links.map((l) => l.it.code));
    const wantNew = body.create ? new Set(body.create) : new Set(preview.items.filter((i) => i.create).map((i) => i.code));
    const newItems = preview.items.filter((i) => wantNew.has(i.code) && i.role === "dish" && !linkedCodes.has(i.code));
    const createdIds = new Map<string, string>();
    const sections = await tx.select().from(categories).where(and(eq(categories.brandId, brandId), isNull(categories.archivedAt)));
    const sectionKey = (ar: string, en: string) => normalizeArabic(ar) || en.trim().toLowerCase();
    // Sections named like a POS category but missing their English name (an earlier import) get it from the POS.
    const englishFor = new Map(preview.items.filter((i) => i.categoryName.trim() && i.categoryNameEn?.trim()).map((i) => [normalizeArabic(i.categoryName), i.categoryNameEn!.trim()]));
    for (const c of sections) {
      const en = !c.nameEn.trim() ? englishFor.get(normalizeArabic(c.nameAr)) : undefined;
      if (!en) continue;
      await tx.update(categories).set({ nameEn: en }).where(eq(categories.id, c.id));
      c.nameEn = en;
    }
    if (newItems.length) {
      const sectionIds = new Map(sections.map((c) => [sectionKey(c.nameAr, c.nameEn), c.id]));
      let sectionSort = Math.max(-1, ...sections.map((c) => c.sort)) + 1;
      const placed = sections.length ? await tx.select().from(placements).where(inArray(placements.categoryId, sections.map((c) => c.id))) : [];
      const nextSort = new Map<string, number>();
      for (const pl of placed) nextSort.set(pl.categoryId, Math.max(nextSort.get(pl.categoryId) ?? 0, pl.sort + 1));
      for (const it of newItems) {
        // Items the POS keeps in no category go in one "Other" section.
        const sectionAr = it.categoryName.trim() || "أخرى";
        const sectionEn = it.categoryName.trim() ? (it.categoryNameEn ?? "") : "Other";
        const key = sectionKey(sectionAr, sectionEn);
        let categoryId = sectionIds.get(key);
        if (!categoryId) {
          categoryId = newId("cat");
          await tx.insert(categories).values({ id: categoryId, brandId, nameEn: sectionEn, nameAr: sectionAr, sort: sectionSort++ });
          sectionIds.set(key, categoryId);
          result.categoriesCreated++;
        }
        const productId = newId("prd");
        const price = commonPrice(Object.values(it.prices[DINE_IN] ?? {}));
        await tx.insert(products).values({ id: productId, brandId, nameEn: it.nameEn ?? "", nameAr: it.name, price });
        const sort = nextSort.get(categoryId) ?? 0;
        await tx.insert(placements).values({ categoryId, productId, sort });
        nextSort.set(categoryId, sort + 1);
        // On at every branch the POS sells it at (any channel), at the master price until its prices are set below.
        const sold = [...new Set(Object.values(it.prices).flatMap((byBranch) => Object.keys(byBranch)))].filter((b) => branchIds.includes(b));
        if (sold.length) await tx.insert(branchProducts).values(sold.map((branchId) => ({ branchId, productId })));
        for (const b of sold) overrides.set(`${b}/${productId}`, null);
        const dish: CatalogDishRef = { id: productId, nameEn: it.nameEn ?? "", nameAr: it.name, price, posRef: null, options: [] };
        dishById.set(productId, dish);
        masterNow.set(productId, price ?? 0);
        createdIds.set(it.code, productId);
        links.push({ it, t: { productId }, combined: false });
        result.created++;
      }
    }
    // Dishes first, so options priced on top of a dish see its new price.
    for (const { it, t, combined } of [...links.filter((l) => !l.combined), ...links.filter((l) => l.combined)]) {
      await linkRef(it.code, t);
      result.linked++;
      const d = dishById.get(t.productId)!;
      const o = t.optionId ? optionById.get(t.optionId)! : null;
      await setPrices(t, it.prices, o ? `${d.nameEn || d.nameAr} · ${o.nameEn || o.nameAr}` : d.nameEn || d.nameAr, combined);
    }

    const wanted = body.groups ? new Set(body.groups) : null;
    for (const g of preview.newGroups) {
      if (wanted && !wanted.has(`${g.itemCode}:${g.categoryCode}`)) continue;
      let productId = g.productId;
      if (productId.startsWith(NEW_DISH)) {
        // Only for a dish this import added.
        const id = createdIds.get(g.itemCode);
        if (!id) continue;
        productId = id;
      } else {
        // The dish link may have been changed or removed in review.
        const chosen = body.links && g.itemCode in body.links ? body.links[g.itemCode] : byCode.get(g.itemCode)?.match;
        if (!chosen || chosen.optionId || chosen.productId !== productId) continue;
      }
      const groupId = newId("grp");
      const existing = (await tx.select({ id: optionGroups.id }).from(optionGroups).where(eq(optionGroups.productId, productId))).length;
      await tx.insert(optionGroups).values({ id: groupId, productId, kind: g.kind, nameEn: g.nameEn ?? "", nameAr: g.nameAr, minChoices: g.minChoices, maxChoices: g.maxChoices, sort: existing });
      for (const [i, o] of g.options.entries()) {
        const item = byCode.get(o.code);
        const optionId = newId("opt");
        const price = commonPrice(Object.values(item?.prices[DINE_IN] ?? {})) ?? 0;
        await tx.insert(options).values({ id: optionId, groupId, nameEn: o.nameEn ?? "", nameAr: o.nameAr, price, sort: i, posRef: o.code });
        optionById.set(optionId, { id: optionId, groupId, kind: g.kind, nameEn: o.nameEn ?? "", nameAr: o.nameAr, price, posRef: o.code, productId });
        if (item) await setPrices({ productId, optionId }, item.prices, o.nameAr);
      }
      result.groupsAdded++;
    }

    if (body.photos !== false) {
      const want = new Map<string, string>();
      for (const { it, t } of links) if (!t.optionId && it.imageUrl && isPosPhotoUrl(it.imageUrl)) want.set(t.productId, it.imageUrl);
      if (want.size) {
        const bare = await tx.select({ id: products.id }).from(products).where(and(inArray(products.id, [...want.keys()]), isNull(products.photo), isNull(products.imageUrl)));
        result.photos = bare.map((r) => ({ productId: r.id, url: want.get(r.id)! }));
      }
    }

    // Codes merged into another code's option, so exports write that option's price to every copy.
    // Codes this file lists on their own aren't aliases (any more).
    const [org] = await tx.select({ id: brands.organizationId }).from(brands).where(eq(brands.id, brandId));
    const own = preview.items.map((i) => i.code);
    if (own.length) await tx.delete(posCodeAliases).where(and(eq(posCodeAliases.organizationId, org!.id), eq(posCodeAliases.pos, preview.provider), inArray(posCodeAliases.code, own)));
    for (const [code, keptCode] of Object.entries(preview.aliases ?? {})) {
      await tx
        .insert(posCodeAliases)
        .values({ organizationId: org!.id, pos: preview.provider, code, keptCode })
        .onConflictDoUpdate({ target: [posCodeAliases.organizationId, posCodeAliases.pos, posCodeAliases.code], set: { keptCode, updatedAt: new Date() } });
    }

    await tx.update(importJobs).set({ status: "accepted" }).where(eq(importJobs.id, jobId));
    await audit(tx, { ...by, action: "import.accept", entity: "brand", entityId: brandId, after: { jobId, provider: preview.provider, ...result, priceChanges: result.priceChanges.length } });
    return result;
  });
}

/**
 * Export: the latest uploaded POS file with every linked price replaced by the platform's current
 * one, for the price lists mapped to branches of the given brands. Other lists, items and columns
 * stay exactly as the POS wrote them.
 */
/**
 * Why an export wrote no price: no dish is linked to a POS item (the import wasn't accepted), no price
 * list is matched to the brand's branches, every price already matches, or the file had no cell for them.
 */
export type ExportReason = "no_links" | "no_lists" | "same" | "not_written";

export async function exportPos(db: Db, store: MenuStore, orgId: string, provider: PosProvider, brandIds: string[], part?: string) {
  const adapter = adapterFor(provider);
  if (part && !adapter.priceFiles?.includes(part)) throw new HTTPException(400, { message: `Unknown ${adapter.label} file` });
  const [file] = await db.select().from(posFiles).where(and(eq(posFiles.organizationId, orgId), eq(posFiles.pos, provider))).orderBy(desc(posFiles.createdAt)).limit(1);
  if (!file) throw new HTTPException(404, { message: `Import a ${adapter.label} file first: the export is written into it.` });
  const obj = await store.r2.get(file.fileKey);
  if (!obj) throw new HTTPException(410, { message: `The last ${adapter.label} file is no longer stored. Import it again.` });
  const original = new Uint8Array(await obj.arrayBuffer());
  const menu = readMenu(provider, original);

  const lists = withPlaceBranches(await db.select().from(posPriceLists).where(and(eq(posPriceLists.organizationId, orgId), eq(posPriceLists.pos, provider))));
  const branchRows = brandIds.length ? await db.select().from(branches).where(inArray(branches.brandId, brandIds)) : [];
  const branchBrand = new Map(branchRows.map((b) => [b.id, b.brandId]));
  const listMap = new Map(lists.filter((l) => l.branchId && branchBrand.has(l.branchId)).map((l) => [l.listId, l]));

  // Per brand: what each POS code is in the catalog, and its prices.
  const refs = new Map<string, { productId: string; optionId?: string; kind?: CatalogOptionRef["kind"]; price: number | null; dishPrice: number | null }>();
  for (const brandId of brandIds) {
    for (const d of await loadDishes(db, brandId)) {
      if (d.posRef) refs.set(`${brandId}/${d.posRef}`, { productId: d.id, price: d.price, dishPrice: d.price });
      for (const o of d.options) if (o.posRef) refs.set(`${brandId}/${o.posRef}`, { productId: d.id, optionId: o.id, kind: o.kind, price: o.price, dishPrice: d.price });
    }
  }
  // Copies merged on import take the kept option's price.
  const aliases = await db.select().from(posCodeAliases).where(and(eq(posCodeAliases.organizationId, orgId), eq(posCodeAliases.pos, provider)));
  for (const brandId of brandIds) {
    for (const a of aliases) {
      const kept = refs.get(`${brandId}/${a.keptCode}`);
      if (kept && !refs.has(`${brandId}/${a.code}`)) refs.set(`${brandId}/${a.code}`, kept);
    }
  }
  const choiceCats = posChoiceCategories(menu);
  const roleOf = new Map(menu.items.map((i) => [i.code, choiceCats.has(i.categoryCode) ? ("option" as const) : ("dish" as const)]));
  const ids = [...branchBrand.keys()];
  const overrides = new Map(
    ids.length ? (await db.select().from(branchProducts).where(inArray(branchProducts.branchId, ids))).map((r) => [`${r.branchId}/${r.productId}`, r.priceOverride]) : [],
  );
  const optionOverrides = new Map(ids.length ? (await db.select().from(branchOptionPrices).where(inArray(branchOptionPrices.branchId, ids))).map((r) => [`${r.branchId}/${r.optionId}`, r.price]) : []);
  const channel = new Map(
    ids.length ? (await db.select().from(channelPrices).where(inArray(channelPrices.branchId, ids))).map((r) => [`${r.branchId}/${r.channel}/${r.productId}/${r.optionId}`, r.price]) : [],
  );

  const changes: PosPriceChange[] = [];
  // Which saved branch and channel prices have a cell in the file (written, or already the same), so
  // the rest can be named instead of silently left out (audit: delivery prices missing from the export).
  const covered = new Map<string, PosPriceChange | null>();
  const keyOf = (branchId: string, ch: string, productId: string, optionId = "") => `${branchId}/${ch}/${productId}/${optionId}`;
  const cover = (key: string, change: PosPriceChange | null) => {
    if (!covered.get(key)) covered.set(key, change);
  };
  // A price every branch charges (Foodics) is the master price, or the price most branches charge
  // on the list's channel (Breadfast); branch prices aren't in that file.
  const savedChannel = new Map(lists.map((l) => [l.listId, l.channel]));
  const everywhere = new Map(menu.priceLists.filter((l) => l.allBranches).map((l) => [l.id, savedChannel.get(l.id) ?? l.channel ?? DINE_IN]));
  for (const p of menu.prices) {
    const ch = everywhere.get(p.listId);
    if (ch) {
      const brandId = brandIds.find((b) => refs.has(`${b}/${p.itemCode}`));
      const ref = brandId ? refs.get(`${brandId}/${p.itemCode}`)! : undefined;
      if (!ref) continue;
      const ours =
        ch !== DINE_IN
          ? commonPrice(branchRows.filter((b) => b.brandId === brandId).flatMap((b) => channel.get(`${b.id}/${ch}/${ref.productId}/${ref.optionId ?? ""}`) ?? []))
          : !ref.optionId
            ? ref.dishPrice
            : combinedPrice(roleOf.get(p.itemCode) ?? "dish", ref.kind)
              ? (ref.dishPrice ?? 0) + (ref.price ?? 0)
              : ref.price;
      let change: PosPriceChange | null = null;
      if (ours !== null && (p.price === null || Math.round(p.price * 100) !== ours)) changes.push((change = { listId: p.listId, itemCode: p.itemCode, price: ours / 100 }));
      for (const b of branchRows.filter((b) => b.brandId === brandId)) cover(keyOf(b.id, ch, ref.productId, ref.optionId), change);
      continue;
    }
    const l = listMap.get(p.listId);
    if (!l) continue;
    const ref = refs.get(`${branchBrand.get(l.branchId!)}/${p.itemCode}`);
    if (!ref) continue;
    let ours: number | null | undefined;
    if (l.channel === DINE_IN) {
      const dish = overrides.get(`${l.branchId}/${ref.productId}`) ?? ref.dishPrice;
      if (!ref.optionId) ours = dish;
      else {
        const option = optionOverrides.get(`${l.branchId}/${ref.optionId}`) ?? ref.price;
        ours = combinedPrice(roleOf.get(p.itemCode) ?? "dish", ref.kind) ? (dish ?? 0) + (option ?? 0) : option;
      }
    }
    else ours = channel.get(`${l.branchId}/${l.channel}/${ref.productId}/${ref.optionId ?? ""}`);
    if (ours === null || ours === undefined) continue;
    let change: PosPriceChange | null = null;
    if (p.price === null || Math.round(p.price * 100) !== ours) changes.push((change = { listId: p.listId, itemCode: p.itemCode, price: ours / 100 }));
    cover(keyOf(l.branchId!, l.channel, ref.productId, ref.optionId), change);
  }
  let written: ReturnType<typeof adapter.write>;
  try {
    written = adapter.write(original, changes, part);
  } catch (e) {
    throw new HTTPException(404, { message: e instanceof Error ? e.message : String(e) });
  }
  const unmatched = await unmatchedPrices(db, {
    branchRows,
    covered,
    skipped: new Set(written.skipped.map((x) => `${x.listId}/${x.itemCode}`)),
    channel: [...channel.entries()],
    overrides: [...overrides.entries()],
    hasList: (branchId: string, ch: string) => [...listMap.values()].some((l) => l.branchId === branchId && l.channel === ch) || [...everywhere.values()].includes(ch),
    coded: new Set([...refs.values()].map((r) => `${r.productId}/${r.optionId ?? ""}`)),
    part,
  });
  const stem = (written.fileName ?? file.fileName).replace(/\.[^.]+$/, "");
  // Why nothing changed, so the page can say so instead of handing back the file as it was.
  const reason: ExportReason | null = written.written.length
    ? null
    : !refs.size
      ? "no_links"
      : !listMap.size && !everywhere.size
        ? "no_lists"
        : changes.length
          ? "not_written"
          : "same";
  return {
    file: written.file,
    fileName: `${stem} - ${new Date().toISOString().slice(0, 10)}${adapter.extension}`,
    contentType: adapter.contentType,
    changed: written.written.length,
    skipped: written.skipped.length,
    baseFile: file.fileName,
    reason,
    unmatched,
  };
}

/**
 * A price list with no branch takes the branch of the lists for the same place: "طلبات سيخ مشوي الدقي"
 * follows "سيخ مشوي الدقي" when that one is matched and the other wasn't (lists matched by hand before
 * delivery codes followed their branch). Only when the place's matched lists agree on one branch.
 */
export function withPlaceBranches<T extends { listId: string; name: string; branchId: string | null }>(lists: T[]): T[] {
  const byPlace = new Map<string, Set<string>>();
  for (const l of lists) {
    if (!l.branchId) continue;
    const place = placeOf(l.name);
    byPlace.set(place, (byPlace.get(place) ?? new Set()).add(l.branchId));
  }
  return lists.map((l) => {
    if (l.branchId) return l;
    const found = byPlace.get(placeOf(l.name));
    return found?.size === 1 ? { ...l, branchId: [...found][0]! } : l;
  });
}

/** Why a saved price isn't in the exported file: no price list for that branch and channel, no POS code, no row for it in the list, or no cell. */
export type UnmatchedReason = "no_list" | "no_code" | "not_in_list" | "not_written";
export interface UnmatchedPrice {
  branchId: string;
  branch: { en: string; ar: string };
  channel: string;
  productId: string;
  optionId: string;
  dish: { en: string; ar: string };
  option?: { en: string; ar: string };
  price: number;
  reason: UnmatchedReason;
}

/**
 * Saved delivery prices and branch prices that the export couldn't put in the file. Dine-in branch
 * prices only count for dishes the POS knows; delivery prices always do, since the Delivery prices
 * page exists to fill the POS file.
 */
async function unmatchedPrices(
  db: Db,
  x: {
    branchRows: (typeof branches.$inferSelect)[];
    covered: Map<string, PosPriceChange | null>;
    skipped: Set<string>;
    channel: [string, number][];
    overrides: [string, number | null][];
    hasList: (branchId: string, channel: string) => boolean;
    coded: Set<string>;
    part?: string;
  },
): Promise<UnmatchedPrice[]> {
  // A Foodics export writes one file at a time; only its products file holds dish prices.
  if (x.part && x.part !== "products") return [];
  const wanted: { branchId: string; channel: string; productId: string; optionId: string; price: number }[] = [];
  for (const [k, price] of x.channel) {
    const [branchId, channel, productId, optionId] = k.split("/") as [string, string, string, string];
    wanted.push({ branchId, channel, productId, optionId, price });
  }
  for (const [k, price] of x.overrides) {
    if (price === null) continue;
    const [branchId, productId] = k.split("/") as [string, string];
    if (x.coded.has(`${productId}/`)) wanted.push({ branchId, channel: DINE_IN, productId, optionId: "", price });
  }
  const out: Omit<UnmatchedPrice, "branch" | "dish" | "option">[] = [];
  for (const w of wanted) {
    const key = `${w.branchId}/${w.channel}/${w.productId}/${w.optionId}`;
    if (x.covered.has(key)) {
      const ch = x.covered.get(key);
      if (ch && x.skipped.has(`${ch.listId}/${ch.itemCode}`)) out.push({ ...w, reason: "not_written" });
      continue;
    }
    const reason: UnmatchedReason = !x.hasList(w.branchId, w.channel) ? "no_list" : !x.coded.has(`${w.productId}/${w.optionId}`) ? "no_code" : "not_in_list";
    out.push({ ...w, reason });
  }
  if (!out.length) return [];
  const productIds = [...new Set(out.map((o) => o.productId))];
  const optionIds = [...new Set(out.map((o) => o.optionId).filter(Boolean))];
  const names = new Map((await db.select({ id: products.id, en: products.nameEn, ar: products.nameAr, archived: products.archivedAt }).from(products).where(inArray(products.id, productIds))).map((r) => [r.id, r]));
  const optNames = new Map(optionIds.length ? (await db.select({ id: options.id, en: options.nameEn, ar: options.nameAr }).from(options).where(inArray(options.id, optionIds))).map((r) => [r.id, r]) : []);
  const branchOf = new Map(x.branchRows.map((b) => [b.id, b]));
  return out
    .filter((o) => names.has(o.productId) && !names.get(o.productId)!.archived && (!o.optionId || optNames.has(o.optionId)))
    .map((o) => {
      const b = branchOf.get(o.branchId)!;
      const d = names.get(o.productId)!;
      const opt = o.optionId ? optNames.get(o.optionId) : undefined;
      return { ...o, branch: { en: b.nameEn, ar: b.nameAr }, dish: { en: d.en, ar: d.ar }, ...(opt ? { option: { en: opt.en, ar: opt.ar } } : {}) };
    })
    .sort((a, b) => a.branch.en.localeCompare(b.branch.en) || a.channel.localeCompare(b.channel) || a.dish.ar.localeCompare(b.dish.ar));
}
