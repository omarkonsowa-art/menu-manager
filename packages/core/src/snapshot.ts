import { resolveBranchProduct } from "./pricing";
import type {
  BranchInfo,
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

  return {
    schema: 1,
    publicationId: input.publicationId,
    publishedAt: input.publishedAt,
    brand: input.brand,
    branch: input.branch,
    categories,
    products,
    unavailable,
  };
}

/** Storage keys shared by the publisher (API) and the reader (guest worker). */
export const keys = {
  qr: (token: string) => `qr:${token}`,
  live: (branchId: string) => `live:${branchId}`,
  snapshot: (branchId: string, publicationId: string) => `snapshots/${branchId}/${publicationId}.json`,
};
