/**
 * The two Cloudflare stores the publisher writes and the guest menu reads.
 * In production these are real KV and R2 bindings; locally they come from Miniflare.
 * Only the methods we use are listed, so any compatible implementation works.
 */
export interface KvLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<unknown>;
  delete(key: string): Promise<unknown>;
}

export interface R2Like {
  /** Snapshots are JSON text; dish photos are bytes. */
  put(key: string, value: string | Uint8Array, options?: { httpMetadata?: { contentType?: string; cacheControl?: string } }): Promise<unknown>;
  get(key: string): Promise<{ text(): Promise<string>; arrayBuffer(): Promise<ArrayBuffer>; httpMetadata?: { contentType?: string } } | null>;
  head(key: string): Promise<unknown | null>;
  /** Used by the organization purge to remove published snapshots. Optional: stores without it keep them. */
  delete?(key: string): Promise<unknown>;
  /** Used by the organization purge to find every photo file under a brand, including replaced ones. */
  list?(options: { prefix: string; cursor?: string }): Promise<{ objects: { key: string }[]; truncated: boolean; cursor?: string }>;
}

export interface MenuStore {
  kv: KvLike;
  r2: R2Like;
}
