import { optionGroupProblems } from "./options";
import { resolveBranchProduct } from "./pricing";
import { promotionConflicts, promotionProblems, resolveOffers, type PromotionInput, type PromotionWarning } from "./promotions";
import { DEFAULT_TIMEZONE, isActive, isValidTimezone, nextChangeOf, scheduleProblems } from "./schedule";
import type {
  BranchInfo,
  BranchMenu,
  BranchProductState,
  BrandInfo,
  CatalogCategory,
  CatalogProduct,
  MenuSnapshot,
  SnapshotProduct,
} from "./types";

export interface SnapshotInput {
  publicationId: string;
  publishedAt: string;
  brand: BrandInfo;
  branch: BranchInfo;
  categories: CatalogCategory[];
  products: CatalogProduct[];
  branchStates: BranchProductState[];
  /** Scheduled menus assigned to the branch. Missing on sources stored before schedules existed. */
  menus?: BranchMenu[];
  /** Promotions targeting the branch. */
  promotions?: PromotionInput[];
}

/**
 * Build the immutable published menu for one branch. Products not activated in the
 * branch, or hidden there, are dropped; categories left empty are dropped too.
 */
export function buildSnapshot(input: SnapshotInput): MenuSnapshot {
  const states = new Map(input.branchStates.map((s) => [s.productId, s]));
  const products: Record<string, SnapshotProduct> = {};
  const unavailable: MenuSnapshot["unavailable"] = [];
  for (const p of input.products) {
    const state = states.get(p.id);
    if (!state) continue;
    const resolved = resolveBranchProduct(p, state);
    if (resolved) products[p.id] = resolved;
    else unavailable.push({ id: p.id, name: p.name });
  }

  const categories = input.categories
    .map((c) => ({ id: c.id, name: c.name, productIds: c.productIds.filter((id) => id in products) }))
    .filter((c) => c.productIds.length > 0);

  const { offers } = resolveOffers(products, input.promotions ?? [], input.products, input.categories);
  for (const [id, list] of Object.entries(offers)) products[id] = { ...products[id]!, offers: list };
  const shown = new Set(categories.map((c) => c.id));
  const menus = (input.menus ?? []).map((m) => ({ ...m, categoryIds: m.categoryIds.filter((id) => shown.has(id)) }));
  const promotions = (input.promotions ?? [])
    .filter((p) => Object.values(offers).some((list) => list.some((o) => o.promotionId === p.id)))
    .map((p) => ({ id: p.id, name: p.name, schedule: p.schedule }));

  return {
    schema: 1,
    publicationId: input.publicationId,
    publishedAt: input.publishedAt,
    brand: input.brand,
    branch: input.branch,
    categories,
    products,
    unavailable,
    ...(menus.length ? { menus } : {}),
    ...(promotions.length ? { promotions } : {}),
  };
}

/**
 * Checks before publishing. Problems block the publish (overlapping equal-priority offers, no
 * fallback menu, bad schedules); warnings are shown but don't block (an offer that lowers nothing).
 */
export function checkSource(input: Omit<SnapshotInput, "publicationId" | "publishedAt">): { problems: string[]; warnings: PromotionWarning[] } {
  const problems: string[] = [];
  const tz = input.branch.timezone ?? DEFAULT_TIMEZONE;
  if (!isValidTimezone(tz)) problems.push(`The branch timezone "${tz}" isn't a known timezone`);
  const menus = input.menus ?? [];
  if (menus.length && !menus.some((m) => m.fallback)) problems.push("This branch has scheduled menus but no fallback menu. Mark one menu as the fallback so guests always see something.");
  for (const m of menus) for (const x of scheduleProblems(m.schedule)) problems.push(`Menu "${m.name.en || m.name.ar}": ${x}`);
  const sold = new Set(input.branchStates.map((s) => s.productId));
  for (const p of input.products) if (sold.has(p.id)) for (const x of scheduleProblems(p.schedule)) problems.push(`Dish "${p.name.en || p.name.ar}": ${x}`);
  const promotions = input.promotions ?? [];
  for (const p of promotions) for (const x of [...promotionProblems(p), ...scheduleProblems(p.schedule)]) problems.push(`Promotion "${p.name.en || p.name.ar}": ${x}`);
  for (const c of promotionConflicts(promotions, input.products, input.categories)) problems.push(c.text);
  // Sizes and option limits of every dish the branch shows. Hidden options don't count as offered;
  // sold-out ones do, since selling out is temporary and goes live on its own.
  const states = new Map(input.branchStates.map((s) => [s.productId, s]));
  for (const p of input.products) {
    const state = states.get(p.id);
    if (!state || state.availability === "hidden") continue;
    for (const g of p.optionGroups) {
      const offered = g.options.filter((o) => state.optionAvailability?.[o.id] !== "hidden").length;
      if (!g.options.length) continue;
      for (const x of optionGroupProblems(g, offered)) problems.push(`${p.name.en || p.name.ar}, ${x}`);
    }
  }
  for (const x of placementProblems(input)) problems.push(x);
  const draft = buildSnapshot({ ...input, publicationId: "check", publishedAt: new Date(0).toISOString() });
  const { warnings } = resolveOffers(
    Object.fromEntries(Object.entries(draft.products).map(([k, v]) => [k, { ...v, offers: undefined }])),
    promotions,
    input.products,
    input.categories,
  );
  return { problems, warnings };
}

/**
 * Placements that point at a dish the release doesn't carry (PRD section 3). Archived dishes and
 * sections are already left out of the source together with their placements, so this only fires
 * when something is genuinely missing.
 */
export function placementProblems(input: Pick<SnapshotInput, "products" | "categories">): string[] {
  const ids = new Set(input.products.map((p) => p.id));
  return input.categories.flatMap((c) =>
    c.productIds.filter((id) => !ids.has(id)).map((id) => `Section "${c.name.en || c.name.ar}" places a dish that no longer exists (${id}). Remove it from the section, or restore the dish, before publishing.`),
  );
}

/** What the guest sees at one moment: the sections of the menus that are on, and what is offered but not shown now. */
export interface MenuNow {
  categories: MenuSnapshot["categories"];
  /** Active menus, highest priority first (empty when the branch has no scheduled menus). */
  menus: BranchMenu[];
  /** Hidden products plus products whose sections or own hours aren't on now (search says "not available now"). */
  unavailable: MenuSnapshot["unavailable"];
  /** When this view next changes (a menu, an offer or a dish switching on or off), or null. */
  nextChange: Date | null;
  timezone: string;
}

export function menuAt(snap: MenuSnapshot, at: Date): MenuNow {
  const tz = snap.branch.timezone ?? DEFAULT_TIMEZONE;
  const products = Object.values(snap.products);
  const offerSchedules = products.flatMap((p) => (p.offers ?? []).map((o) => o.schedule));
  const all = snap.menus ?? [];
  const next = nextChangeOf([...all.map((m) => m.schedule), ...offerSchedules, ...products.map((p) => p.schedule)], at, tz);
  // Dishes outside their own hours drop out of every section until they are on again.
  const off = new Set(products.filter((p) => !isActive(p.schedule, at, tz)).map((p) => p.id));
  const onNow = (cats: MenuSnapshot["categories"]) =>
    off.size ? cats.map((c) => ({ ...c, productIds: c.productIds.filter((id) => !off.has(id)) })).filter((c) => c.productIds.length) : cats;
  if (!all.length) {
    const offList = products.filter((p) => off.has(p.id)).map((p) => ({ id: p.id, name: p.name }));
    return { categories: onNow(snap.categories), menus: [], unavailable: offList.length ? [...snap.unavailable, ...offList] : snap.unavailable, nextChange: next, timezone: tz };
  }

  let on = all.filter((m) => !m.fallback && isActive(m.schedule, at, tz));
  if (!on.length) on = all.filter((m) => m.fallback && isActive(m.schedule, at, tz));
  if (!on.length) on = all.filter((m) => m.fallback);
  on = [...on].sort((a, b) => b.priority - a.priority);

  const byId = new Map(snap.categories.map((c) => [c.id, c]));
  const seen = new Set<string>();
  let categories: MenuSnapshot["categories"] = [];
  for (const m of on) for (const id of m.categoryIds) {
    const c = byId.get(id);
    if (c && !seen.has(id)) {
      seen.add(id);
      categories.push(c);
    }
  }
  categories = onNow(categories);
  const visible = new Set(categories.flatMap((c) => c.productIds));
  const unavailable = [...snap.unavailable, ...products.filter((p) => !visible.has(p.id)).map((p) => ({ id: p.id, name: p.name }))];
  return { categories, menus: on, unavailable, nextChange: next, timezone: tz };
}

/** Storage keys shared by the publisher (API) and the reader (guest worker). */
export const keys = {
  qr: (token: string) => `qr:${token}`,
  /** The table a table QR code is on ("5", "Terrace 2"), so the guest's Order can show it. Absent for whole-branch codes. */
  qrTable: (token: string) => `qrtable:${token}`,
  live: (branchId: string) => `live:${branchId}`,
  /** Set while the platform has suspended the branch's organization and taken its menus offline. */
  hidden: (branchId: string) => `hidden:${branchId}`,
  snapshot: (branchId: string, publicationId: string) => `snapshots/${branchId}/${publicationId}.json`,
  /** The brand QR's branch list (PickerEntry), only while the brand has the branch picker on. */
  picker: (token: string) => `picker:${token}`,
  /** A multi-brand QR's brand list (PlaceEntry), only while the code is switched on. */
  place: (token: string) => `place:${token}`,
  /** Set ("1") while the branch takes online orders from its menu page (Crumb Delivery); absent means off. */
  ordering: (branchId: string) => `ordering:${branchId}`,
};
