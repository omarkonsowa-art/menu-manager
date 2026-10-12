import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { AR } from "../apps/dashboard/src/i18n/ar";

/**
 * The dashboard in Arabic: every phrase a screen wraps in t(), tn() or tx() has an Arabic entry, and
 * every entry keeps the {placeholders} of its English, so no Arabic screen shows English by accident.
 */
const src = fileURLToPath(new URL("../apps/dashboard/src", import.meta.url));
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === "i18n" ? [] : files(join(dir, e.name))) : /\.tsx?$/.test(e.name) && e.name !== "i18n.tsx" ? [join(dir, e.name)] : []));

const STR = String.raw`"((?:[^"\\]|\\.)*)"`;
const unescape = (s: string) => JSON.parse(`"${s}"`) as string;
function phrases(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(new RegExp(String.raw`\b(?:t|tx)\(\s*${STR}`, "g"))) out.push(unescape(m[1]!));
  // tn(n, "one", "many"): the Arabic is keyed by the plural.
  for (const m of code.matchAll(new RegExp(String.raw`\btn\([^,]+,\s*${STR}\s*,\s*${STR}`, "g"))) out.push(unescape(m[2]!));
  return out;
}
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("dashboard Arabic", () => {
  const used = new Map<string, string>();
  for (const f of files(src)) for (const p of phrases(readFileSync(f, "utf8"))) used.set(p, f.slice(src.length + 1));

  it("finds the phrases", () => expect(used.size).toBeGreaterThan(50));

  it("has Arabic for every phrase on screen", () => {
    const missing = [...used].filter(([p]) => AR[p] == null).map(([p, f]) => `${f}: ${p}`);
    expect(missing).toEqual([]);
  });

  it("keeps each phrase's placeholders", () => {
    const wrong = Object.entries(AR).flatMap(([en, ar]) =>
      // Counted forms may spell the number out ("زيارتان"), so only the general form must keep every placeholder.
      (typeof ar === "string" ? [ar] : [ar.other]).filter((v) => placeholders(v.replace(/\{n\}/g, "")).join() !== placeholders(en.replace(/\{n\}/g, "")).join()).map((v) => `${en} → ${v}`),
    );
    expect(wrong).toEqual([]);
  });
});
