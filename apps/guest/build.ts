import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync } from "node:fs";

const here = fileURLToPath(new URL(".", import.meta.url));

/** The browser script, minified, as a string the worker inlines into every menu page. */
export async function bundleClient(): Promise<string> {
  const out = await build({
    entryPoints: [`${here}src/client.ts`],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2020",
    minify: true,
    write: false,
  });
  return out.outputFiles[0]!.text.replace(/<\/script/gi, "<\\/script");
}

/** The guest worker exactly as it ships to Cloudflare, with the browser script baked in. */
export async function bundleWorker(opts: { minify?: boolean } = {}): Promise<string> {
  const client = await bundleClient();
  const out = await build({
    entryPoints: [`${here}src/index.ts`],
    bundle: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    minify: opts.minify ?? false,
    define: { __CLIENT_JS__: JSON.stringify(client) },
    write: false,
  });
  return out.outputFiles[0]!.text;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync(`${here}dist`, { recursive: true });
  writeFileSync(`${here}dist/worker.js`, await bundleWorker({ minify: true }));
  console.log("Wrote apps/guest/dist/worker.js");
}
