import { loadPlan, STRESS } from "@menu/ops";

/**
 * Load test for the public menu, sized from PRD section 17 (1.5 million visits a year, mealtime peaks)
 * and its stress targets (10 menu starts a second, 1,000 concurrent readers, 200 event ingestions a
 * second). Each simulated guest opens the menu through its QR link, then, if guest analytics is on,
 * posts event batches while reading. Arrivals are open-loop (they don't wait for slow answers), so a
 * slow server shows up as latency and errors rather than as a politely reduced load.
 *
 *   npx tsx scripts/load-test.ts <menu url> [--profile stress|peak|surge] [--seconds 120]
 *
 *   peak    the busiest dinner hour at 100% adoption (about 0.15 visits a second)
 *   surge   peak on a day twice as busy as average (holidays, Ramadan evenings)
 *   stress  the PRD stress targets, far above the forecast, to find headroom
 *
 * Events it sends are marked internal (staff), so a run against a live menu never counts as guests.
 * Only point it at a deployed menu with Omar's go-ahead: it is real traffic.
 */
const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith("--"));
const opt = (name: string, d: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1]! : d;
};
if (!url) {
  console.error("Usage: npx tsx scripts/load-test.ts <menu url> [--profile stress|peak|surge] [--seconds 120]");
  process.exit(2);
}
const profile = opt("profile", "stress");
const seconds = Number(opt("seconds", "120"));
const plan = loadPlan();
const PROFILES = {
  // Readers stay 100 s and post every 5 s: 10/s x 100 s = 1,000 readers, posting 200 batches a second.
  stress: { visitsPerSecond: STRESS.menuStartsPerSecond, readSeconds: 100, postEverySeconds: 5 },
  peak: { visitsPerSecond: plan.peakVisitsPerSecond, readSeconds: 360, postEverySeconds: 120 },
  surge: { visitsPerSecond: plan.surgeVisitsPerSecond, readSeconds: 360, postEverySeconds: 120 },
} as const;
const p = PROFILES[profile as keyof typeof PROFILES];
if (!p) throw new Error(`Unknown profile ${profile}`);

type Kind = "menu" | "collector" | "events";
const lat: Record<Kind, number[]> = { menu: [], collector: [], events: [] };
const errors: Record<Kind, number> = { menu: 0, collector: 0, events: 0 };
const errorSamples: string[] = [];
let inFlightReaders = 0;
let maxReaders = 0;
const origin = new URL(url).origin;

async function timed(kind: Kind, input: string, init?: RequestInit): Promise<Response | null> {
  const t = performance.now();
  try {
    const res = await fetch(input, { ...init, signal: AbortSignal.timeout(15_000) });
    const body = await res.arrayBuffer();
    lat[kind].push(performance.now() - t);
    if (res.status >= 400 && !(kind !== "menu" && res.status === 404)) {
      errors[kind]++;
      if (errorSamples.length < 5) errorSamples.push(`${kind} ${res.status}`);
    }
    return Object.assign(res, { bodyText: new TextDecoder().decode(body) });
  } catch (e) {
    errors[kind]++;
    if (errorSamples.length < 5) errorSamples.push(`${kind} ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

let analyticsOn: boolean | null = null;
const uuid = () => crypto.randomUUID();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function visit(n: number) {
  inFlightReaders++;
  maxReaders = Math.max(maxReaders, inFlightReaders);
  try {
    const res = (await timed("menu", url!, { headers: { "user-agent": "menu-load-test/1 (Android)", "accept-language": "ar" } })) as (Response & { bodyText?: string }) | null;
    const meta = JSON.parse(res?.bodyText?.match(/id="menu-meta">([^<]+)</)?.[1] ?? "null") as { publicationId: string; branchId: string; brandId: string } | null;
    if (analyticsOn !== false) {
      const c = await timed("collector", `${origin}/a/c.js`);
      if (analyticsOn === null) analyticsOn = c?.status === 200;
    }
    const session = `load-${n}-${uuid().slice(0, 8)}`;
    const posts = Math.floor(p.readSeconds / p.postEverySeconds);
    // Readers still hold the menu open with analytics off; they just send nothing.
    for (let i = 0; i < posts; i++) {
      await sleep(p.postEverySeconds * 1000);
      if (!analyticsOn || !meta) continue;
      const events = Array.from({ length: 8 }, () => ({
        event_id: uuid(), name: "item_impression", schema_version: 1, rule_version: 1, occurred_at: Date.now(), page_instance_id: session, session_id: session,
        visitor_id: null, storage_mode: "none", publication_id: meta.publicationId, branch_id: meta.branchId, brand_id: meta.brandId, qr_id: null, locale: "ar",
        internal: true, product_id: "load-test",
      }));
      await timed("events", `${origin}/a/events`, { method: "POST", headers: { "content-type": "application/json", "user-agent": "menu-load-test/1 (Android)" }, body: JSON.stringify({ sent_at: Date.now(), events }) });
    }
  } finally {
    inFlightReaders--;
  }
}

console.log(`Profile ${profile}: ${p.visitsPerSecond} visits/s for ${seconds} s, each reading ${p.readSeconds} s and posting every ${p.postEverySeconds} s.`);
const started = performance.now();
const visits: Promise<void>[] = [];
for (let n = 0; performance.now() - started < seconds * 1000; n++) {
  visits.push(visit(n));
  const due = started + ((n + 1) / p.visitsPerSecond) * 1000;
  await sleep(Math.max(0, due - performance.now()));
}
const elapsed = (performance.now() - started) / 1000;
await Promise.all(visits);

const q = (xs: number[], f: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? Math.round(s[Math.min(s.length - 1, Math.ceil(f * s.length) - 1)]!) : null;
};
console.log(`\n${visits.length} visits in ${Math.round(elapsed)} s (${(visits.length / elapsed).toFixed(2)}/s), at most ${maxReaders} readers at once. Analytics ${analyticsOn ? "on" : "off"}.`);
for (const k of ["menu", "collector", "events"] as Kind[]) {
  if (!lat[k].length && !errors[k]) continue;
  console.log(`${k.padEnd(9)} ${String(lat[k].length).padStart(7)} requests  p50 ${q(lat[k], 0.5)} ms  p95 ${q(lat[k], 0.95)} ms  p99 ${q(lat[k], 0.99)} ms  errors ${errors[k]}`);
}
console.log(`Requests per visit: ${((lat.menu.length + lat.collector.length + lat.events.length) / Math.max(1, visits.length)).toFixed(1)} (compare with the price list's perVisit.workerRequests).`);
if (errorSamples.length) console.log("First errors:", errorSamples.join("; "));
const total = lat.menu.length + lat.collector.length + lat.events.length;
const failed = errors.menu + errors.collector + errors.events;
// Pass: under 0.1% errors (the 99.9% target) and menu p95 under 1 s from the test machine.
process.exit(failed / Math.max(1, total) <= 0.001 && (q(lat.menu, 0.95) ?? 0) <= 1000 ? 0 : 1);
