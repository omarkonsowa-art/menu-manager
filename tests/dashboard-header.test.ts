import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * The dashboard top bar at tablet and small-laptop widths (audit retest P2 #8). Checked in Chromium at
 * 700-1700px when this was written; these keep the two causes from coming back:
 * - an `overflow: hidden` on the brand/branch bar cut off the branch picker's panel on tablets;
 * - names that couldn't shrink ran under the unpublished-changes pill, which then took the clicks.
 */
const css = readFileSync(new URL("../apps/dashboard/src/styles.css", import.meta.url), "utf8");
const shell = readFileSync(new URL("../apps/dashboard/src/Shell.tsx", import.meta.url), "utf8");
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));

describe("dashboard top bar", () => {
  it("never clips the brand and branch pickers' panels", () => {
    const clipping = rules.filter((r) => /\.scopebar(?![\w-])(?!\s*\.)/.test(r.selector) && /overflow\s*:\s*(hidden|clip)/.test(r.body));
    expect(clipping.map((r) => r.selector)).toEqual([]);
  });

  it("shortens long brand and branch names with an ellipsis", () => {
    expect(shell.match(/className="scope-name"/g)?.length).toBe(2);
    const name = rules.find((r) => r.selector.includes(".scope-btn .scope-name"));
    expect(name?.body).toMatch(/text-overflow:\s*ellipsis/);
    expect(rules.some((r) => r.selector.includes(".scopebar .popover") && /min-width:\s*0/.test(r.body))).toBe(true);
  });
});
