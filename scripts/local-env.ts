import { Miniflare } from "miniflare";
import { bundleWorker } from "../apps/guest/build";
import type { MenuStore } from "../apps/api/src/store";

/** Bundle the guest worker exactly as it ships to Cloudflare. */
export const bundleGuest = () => bundleWorker();

/**
 * Run the guest worker in workerd (the real Workers runtime) with local KV and R2.
 * persistDir undefined = in memory. The returned store is the same KV/R2 the worker reads,
 * so the API can publish into it the way it would into Cloudflare.
 */
export interface GuestAnalyticsOptions {
  /** Receives the batches the queue consumer forwards (the analytics service's /internal/ingest). */
  ingest: (request: Request) => Response | Promise<Response>;
  token: string;
}

export interface GuestOrderingOptions {
  /** Stands in for the API Worker's service binding (guest online orders). */
  api: (request: Request) => Response | Promise<Response>;
  /** Orders per IP per minute, as the ORDER_LIMIT binding; leave out for no limit. */
  limit?: number;
}

export async function startGuest(opts: { persistDir?: string; port?: number; analytics?: GuestAnalyticsOptions; ordering?: GuestOrderingOptions; vars?: Record<string, string> } = {}) {
  const a = opts.analytics;
  const mf = new Miniflare({
    modules: true,
    script: await bundleGuest(),
    compatibilityDate: "2026-07-01",
    kvNamespaces: ["MENU_KV"],
    r2Buckets: ["SNAPSHOTS"],
    analyticsEngineDatasets: { MENUS_SERVED: { dataset: "menus_served" } },
    ...(a
      ? {
          bindings: { ANALYTICS: "on", INGEST_URL: "http://analytics.local/internal/ingest", INGEST_TOKEN: a.token, ...opts.vars },
          queueProducers: { ANALYTICS_QUEUE: { queueName: "analytics" } },
          queueConsumers: { analytics: { maxBatchSize: 100, maxBatchTimeout: 1 } },
          outboundService: (req: Request) => a.ingest(new Request(req.url, { method: req.method, headers: req.headers, body: req.body, duplex: "half" } as RequestInit)),
        }
      : opts.vars
        ? { bindings: opts.vars }
        : {}),
    ...(opts.ordering
      ? {
          serviceBindings: { API: opts.ordering.api },
          ...(opts.ordering.limit ? { ratelimits: { ORDER_LIMIT: { namespace_id: "1001", simple: { limit: opts.ordering.limit, period: 60 as const } } } } : {}),
        }
      : {}),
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
