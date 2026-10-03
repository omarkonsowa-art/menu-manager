import type { MenuSnapshot } from "@menu/core";
import { keys } from "@menu/core";
import type { MenuStore } from "../apps/api/src/store";

/** KV and R2 in memory, for tests that don't need the guest worker. */
export const memoryStore = (): MenuStore & { liveSnapshot(branchId: string): MenuSnapshot | null; kvKeys(): string[]; r2Keys(): string[] } => {
  const kv = new Map<string, string>();
  const r2 = new Map<string, string>();
  return {
    kv: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => kv.set(k, v), delete: async (k) => kv.delete(k) },
    r2: { put: async (k, v) => r2.set(k, v), get: async (k) => (r2.has(k) ? { text: async () => r2.get(k)! } : null), delete: async (k) => r2.delete(k) },
    kvKeys: () => [...kv.keys()],
    r2Keys: () => [...r2.keys()],
    liveSnapshot(branchId) {
      const key = kv.get(keys.live(branchId));
      return key && r2.has(key) ? (JSON.parse(r2.get(key)!) as MenuSnapshot) : null;
    },
  };
};
