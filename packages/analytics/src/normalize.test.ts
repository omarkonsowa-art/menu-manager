import { describe, expect, it } from "vitest";
import { isUnrelated, normalizeQuery, sanitizeQuery } from "./normalize";

describe("search normalisation", () => {
  it("groups Arabic spellings that differ only in diacritics, alef or taa marbuta", () => {
    expect(normalizeQuery("كُبّة")).toBe(normalizeQuery("كبه"));
    expect(normalizeQuery("أرز")).toBe(normalizeQuery("ارز"));
    expect(normalizeQuery("  Beef   KOFTA ")).toBe("beef kofta");
    expect(normalizeQuery("٢ قطعة")).toBe("2 قطعه");
  });

  it("redacts what looks like a phone number or email", () => {
    expect(sanitizeQuery("01001234567")).toBe("[redacted]");
    expect(sanitizeQuery("a@b.com")).toBe("[redacted]");
    expect(sanitizeQuery("kofta")).toBe("kofta");
  });

  it("starts a new episode only for an unrelated query", () => {
    expect(isUnrelated("ko", "kofta")).toBe(false);
    expect(isUnrelated("kofta", "rice")).toBe(true);
  });
});
