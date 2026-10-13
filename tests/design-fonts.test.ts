import { describe, expect, it } from "vitest";
import { arabicFontId, designCss, designProblems, fontsUrl, FONTS, TEMPLATES, type BrandDesign } from "@menu/core";

/** English fonts for English text, Arabic fonts for Arabic text, and Arabic never left without one. */
const design = (fonts: BrandDesign["branding"]["fonts"]): BrandDesign => {
  const tpl = TEMPLATES[0]!;
  return { version: 1, template: tpl.key, layout: tpl.layout, branding: { ...structuredClone(tpl.branding), fonts }, banners: [] };
};

describe("design fonts", () => {
  it("offers English fonts apart from the Arabic ones", () => {
    const english = FONTS.filter((f) => f.latin);
    expect(english.length).toBeGreaterThanOrEqual(12);
    expect(english.every((f) => !f.arabic)).toBe(true);
    expect(english.some((f) => f.role !== "body") && english.some((f) => f.role !== "display")).toBe(true);
  });

  it("keeps Arabic text in an Arabic font when the English font has no Arabic", () => {
    const d = design({ display: "playfair-display", body: "inter" });
    expect(designProblems(d).problems).toEqual([]);
    expect(arabicFontId(d.branding.fonts, "body")).toBe("ibm-plex-sans-arabic");
    expect(fontsUrl(d)).toContain("family=IBM+Plex+Sans+Arabic");
    expect(designCss(d)).toContain(':root:lang(ar){--font-display:"IBM Plex Sans Arabic"');
    const own = design({ display: "playfair-display", body: "inter", displayAr: "reem-kufi", bodyAr: "cairo" });
    expect(fontsUrl(own)).toContain("family=Reem+Kufi");
    expect(fontsUrl(own)).not.toContain("IBM+Plex");
    // An Arabic font linked to English stays one font, with no Arabic override.
    expect(designCss(design({ display: "reem-kufi", body: "cairo" }))).not.toContain(":lang(ar)");
  });

  it("refuses an English-only font for Arabic text", () => {
    expect(designProblems(design({ display: "inter", body: "inter", displayAr: "inter" })).problems.join()).toMatch(/displayAr must be an Arabic font/);
  });
});
