import { Miniflare } from "miniflare";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { MenuStore } from "../apps/api/src/store";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Bundle the guest worker exactly as it ships to Cloudflare. */
export async function bundleGuest(): Promise<string> {
  const out = await build({
    entryPoints: [`${root}apps/guest/src/index.ts`],
    bundle: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    write: false,
  });
  return out.outputFiles[0]!.text;
}

/**
 * Run the guest worker in workerd (the real Workers runtime) with local KV and R2.
 * persistDir undefined = in memory. The returned store is the same KV/R2 the worker reads,
 * so the API can publish into it the way it would into Cloudflare.
 */
export async function startGuest(opts: { persistDir?: string; port?: number } = {}) {
  const mf = new Miniflare({
    modules: true,
    script: await bundleGuest(),
    compatibilityDate: "2026-07-01",
    kvNamespaces: ["MENU_KV"],
    r2Buckets: ["SNAPSHOTS"],
    analyticsEngineDatasets: { MENUS_SERVED: { dataset: "menus_served" } },
    ...(opts.persistDir ? { kvPersist: `${opts.persistDir}/kv`, r2Persist: `${opts.persistDir}/r2` } : {}),
    ...(opts.port !== undefined ? { port: opts.port } : {}),
  });
  const url = await mf.ready;
  const store: MenuStore = {
    kv: (await mf.getKVNamespace("MENU_KV")) as unknown as MenuStore["kv"],
    r2: (await mf.getR2Bucket("SNAPSHOTS")) as unknown as MenuStore["r2"],
  };
  return { mf, url: url.toString().replace(/\/$/, ""), store };
}
