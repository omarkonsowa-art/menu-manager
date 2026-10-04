import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalDb } from "@menu/db/local";
import { schema, type Db } from "@menu/db";
import { loadTestMenu } from "../scripts/load-test-menu";
import { memoryStore } from "./helpers";
import { createBrand } from "../apps/api/src/brands";

describe("loading a test menu into a staging brand", () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeAll(async () => {
    ({ db, close } = await createLocalDb());
    await db.insert(schema.organizations).values({ id: "org_t", name: "Test org" });
    await createBrand(db, "org_t", { slug: "seekh-mashwy", nameEn: "Seekh Mashwy", nameAr: "سيخ مشوي" }, { actor: "test", actorKind: "system" });
  });
  afterAll(() => close());

  it("imports the sheet, opens a first branch and publishes it", async () => {
    const store = memoryStore();
    const lines: string[] = [];
    const r = await loadTestMenu(db, store, { brandSlug: "seekh-mashwy", file: "tests/seekh-mashwy-test-prices.xlsx", guestBaseUrl: "https://menu.test", log: (s) => lines.push(s) });
    expect(r.branches).toHaveLength(1);
    const snap = store.liveSnapshot(r.branches[0]!);
    expect(snap?.categories.length).toBeGreaterThan(20);
    expect(lines.some((l) => l.startsWith("Published Test branch") && l.includes("https://menu.test/m/"))).toBe(true);

    // Running it again updates in place and keeps the one branch.
    const again = await loadTestMenu(db, store, { brandSlug: "seekh-mashwy", file: "tests/seekh-mashwy-test-prices.xlsx", guestBaseUrl: "https://menu.test", log: () => {} });
    expect(again.branches).toEqual(r.branches);
  });

  it("finds the brand by its English name too", async () => {
    const r = await loadTestMenu(db, memoryStore(), { brandSlug: "seekh mashwy", file: "tests/seekh-mashwy-test-prices.xlsx", guestBaseUrl: "x", log: () => {} });
    expect(r.brandId).toBeTruthy();
  });

  it("refuses a brand that doesn't exist", async () => {
    await expect(loadTestMenu(db, memoryStore(), { brandSlug: "nope", file: "tests/seekh-mashwy-test-prices.xlsx", guestBaseUrl: "x", log: () => {} })).rejects.toThrow(/No brand matches "nope". Brands: "Seekh Mashwy" \(seekh-mashwy\)/);
  });
});
