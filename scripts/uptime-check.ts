import { checkMenus, type UptimeTarget } from "@menu/ops";

/**
 * Synthetic uptime check for the public menus (PRD section 15). Asks the API which QR links to load,
 * loads each like a guest's phone, and reports the results back:
 *
 *   OPS_API=https://<api>/api OPS_TOKEN=... npx tsx scripts/uptime-check.ts
 *
 * Run it every minute from outside the hosting provider, so an outage of the platform is also an
 * outage of the check's target and never of the check itself (the GitHub Actions workflow
 * .github/workflows/uptime.yml does this once its schedule is switched on). If the API can't be
 * reached the check still loads the menus from OPS_TARGETS (a JSON file of {branchId, url}) and
 * prints the results, since the menus must stay up when the API is down.
 */
const api = process.env.OPS_API;
const token = process.env.OPS_TOKEN;
if (!api || !token) {
  console.error("Set OPS_API (e.g. https://api.example.com/api) and OPS_TOKEN.");
  process.exit(2);
}
const auth = { authorization: `Bearer ${token}` };
let targets: UptimeTarget[];
try {
  const res = await fetch(`${api}/ops/uptime/targets`, { headers: auth, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`targets answered ${res.status}`);
  targets = (await res.json()) as UptimeTarget[];
} catch (e) {
  const file = process.env.OPS_TARGETS;
  if (!file) throw e;
  const { readFileSync } = await import("node:fs");
  targets = JSON.parse(readFileSync(file, "utf8")) as UptimeTarget[];
  console.error(`API unreachable (${e instanceof Error ? e.message : e}); using ${file}.`);
}
const results = await checkMenus(targets);
for (const r of results) console.log(`${r.ok ? "up  " : "DOWN"} ${r.status} ${String(r.latencyMs).padStart(5)} ms  ${r.branchId}${r.error ? `  ${r.error}` : ""}`);
const res = await fetch(`${api}/ops/uptime`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ checker: process.env.OPS_CHECKER ?? "script", results }) }).catch((e) => e as Error);
if (res instanceof Error || !res.ok) console.error("Could not store the results:", res instanceof Error ? res.message : res.status);
process.exit(results.every((r) => r.ok) ? 0 : 1);
