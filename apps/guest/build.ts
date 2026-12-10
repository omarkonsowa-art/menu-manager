import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const here = fileURLToPath(new URL(".", import.meta.url));

/** The browser script, minified, as a string the worker inlines into every menu page. */
export const bundleClient = () => browserBundle("client");

/** The checkout script: served on its own (/m/checkout.js) and loaded only when a guest taps checkout. */
export const bundleCheckout = () => browserBundle("checkout");

async function browserBundle(name: "client" | "checkout"): Promise<string> {
  const out = await build({
    entryPoints: [`${here}src/${name}.ts`],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2020",
    minify: true,
    // Arabic as UTF-8, not \uXXXX escapes: a third of the bytes on the page (it is served as UTF-8).
    charset: "utf8",
    write: false,
  });
  return out.outputFiles[0]!.text.replace(/<\/script/gi, "<\\/script");
}

/** The guest worker exactly as it ships to Cloudflare, with the browser script baked in. */
export async function bundleWorker(opts: { minify?: boolean } = {}): Promise<string> {
  const [client, checkout] = await Promise.all([bundleClient(), bundleCheckout()]);
  const out = await build({
    entryPoints: [`${here}src/index.ts`],
    bundle: true,
    format: "esm",
    platform: "neutral",
    mainFields: ["module", "main"],
    minify: opts.minify ?? false,
    define: {
      __CLIENT_JS__: JSON.stringify(client),
      __CHECKOUT_JS__: JSON.stringify(checkout),
      __CHECKOUT_V__: JSON.stringify(createHash("sha256").update(checkout).digest("hex").slice(0, 10)),
    },
    write: false,
  });
  return out.outputFiles[0]!.text;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync(`${here}dist`, { recursive: true });
  writeFileSync(`${here}dist/worker.js`, await bundleWorker({ minify: true }));
  console.log("Wrote apps/guest/dist/worker.js");
}
