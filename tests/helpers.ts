import type { MenuSnapshot } from "@menu/core";
import { keys } from "@menu/core";
import type { MenuStore } from "../apps/api/src/store";

/** KV and R2 in memory, for tests that don't need the guest worker. */
export const memoryStore = (): MenuStore & { liveSnapshot(branchId: string): MenuSnapshot | null; kvKeys(): string[]; r2Keys(): string[] } => {
  const kv = new Map<string, string>();
  const r2 = new Map<string, string>();
  const bin = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  return {
    kv: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v), delete: async (k) => kv.delete(k) },
    r2: {
      put: async (k, v, o) => (typeof v === "string" ? r2.set(k, v) : bin.set(k, { bytes: v.slice(), contentType: o?.httpMetadata?.contentType })),
      get: async (k) => {
        if (r2.has(k)) return { text: async () => r2.get(k)!, arrayBuffer: async () => new TextEncoder().encode(r2.get(k)!).buffer as ArrayBuffer };
        const b = bin.get(k);
        return b ? { text: async () => new TextDecoder().decode(b.bytes), arrayBuffer: async () => b.bytes.slice().buffer as ArrayBuffer, httpMetadata: { contentType: b.contentType } } : null;
      },
      head: async (k) => (r2.has(k) || bin.has(k) ? {} : null),
      delete: async (k) => r2.delete(k) || bin.delete(k),
      list: async ({ prefix }) => ({ objects: [...r2.keys(), ...bin.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })), truncated: false }),
    },
    kvKeys: () => [...kv.keys()],
    r2Keys: () => [...r2.keys(), ...bin.keys()],
    liveSnapshot(branchId) {
      const key = kv.get(keys.live(branchId));
      return key && r2.has(key) ? (JSON.parse(r2.get(key)!) as MenuSnapshot) : null;
    },
  };
};
