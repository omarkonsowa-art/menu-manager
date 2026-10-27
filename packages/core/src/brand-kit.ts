import { fontById } from "./design";

/**
 * A brand's kit: its colour palettes and fonts, kept in one place so Menu Design (and later the
 * other Crumb modules) pick from them instead of retyping hex codes and font names. Logos live in
 * the brand media library's Logos folder. Nothing here reaches guests on its own: a menu shows a
 * colour or font only once a design uses it and is published.
 */
export interface BrandKit {
  palettes: KitPalette[];
  /** The brand's typefaces, from the curated FONTS list. Null: not chosen. */
  fonts: KitFonts;
}

export interface KitPalette {
  id: string;
  name: string;
  colors: KitColor[];
}

export interface KitColor {
  name: string;
  /** "#RRGGBB". */
  hex: string;
}

export interface KitFonts {
  display: string | null;
  body: string | null;
  displayAr: string | null;
  bodyAr: string | null;
}

export const KIT_LIMITS = { palettes: 8, colors: 16, name: 60 } as const;
export const KIT_FONT_ROLES = ["display", "body", "displayAr", "bodyAr"] as const;

export const emptyBrandKit = (): BrandKit => ({
  palettes: [],
  fonts: { display: null, body: null, displayAr: null, bodyAr: null },
});

const HEX = /^#[0-9a-fA-F]{6}$/;
const PALETTE_ID = /^[A-Za-z0-9_-]{1,40}$/;

/**
 * Read a kit sent by the dashboard: the kit with names trimmed and hex codes upper-cased, or the
 * problems found. The Arabic roles take only fonts that cover Arabic.
 */
export function readBrandKit(v: unknown): { kit: BrandKit; problems: [] } | { kit: null; problems: string[] } {
  const problems: string[] = [];
  const o = (v && typeof v === "object" ? v : {}) as Partial<Record<keyof BrandKit, unknown>>;
  const palettes: KitPalette[] = [];
  if (!Array.isArray(o.palettes)) problems.push("palettes must be a list");
  else {
    if (o.palettes.length > KIT_LIMITS.palettes) problems.push(`A brand kit holds up to ${KIT_LIMITS.palettes} palettes`);
    const ids = new Set<string>();
    for (const raw of o.palettes.slice(0, KIT_LIMITS.palettes)) {
      const p = (raw ?? {}) as Partial<Record<keyof KitPalette, unknown>>;
      const id = typeof p.id === "string" && PALETTE_ID.test(p.id) ? p.id : null;
      const name = typeof p.name === "string" ? p.name.trim().slice(0, KIT_LIMITS.name) : "";
      if (!id || ids.has(id)) problems.push("Each palette needs its own id");
      if (!name) problems.push("Every palette needs a name");
      if (!Array.isArray(p.colors)) {
        problems.push("A palette's colors must be a list");
        continue;
      }
      if (p.colors.length > KIT_LIMITS.colors) problems.push(`A palette holds up to ${KIT_LIMITS.colors} colors`);
      const colors: KitColor[] = [];
      for (const c of p.colors.slice(0, KIT_LIMITS.colors) as Partial<Record<keyof KitColor, unknown>>[]) {
        const hex = typeof c?.hex === "string" && HEX.test(c.hex) ? c.hex.toUpperCase() : null;
        if (!hex) problems.push('Colors must look like "#D2643A"');
        else
          colors.push({
            name: typeof c.name === "string" ? c.name.trim().slice(0, KIT_LIMITS.name) : "",
            hex,
          });
      }
      if (id) ids.add(id);
      palettes.push({ id: id ?? "", name, colors });
    }
  }
  const f = (o.fonts && typeof o.fonts === "object" ? o.fonts : {}) as Partial<Record<keyof KitFonts, unknown>>;
  const fonts = emptyBrandKit().fonts;
  for (const role of KIT_FONT_ROLES) {
    const id = f[role];
    if (id === undefined || id === null || id === "") continue;
    const font = typeof id === "string" ? fontById(id) : null;
    const arabicRole = role.endsWith("Ar");
    if (!font) problems.push(`Unknown font "${String(id)}"`);
    // Arabic fonts carry Latin letters too, and a menu may use one for English, so only the Arabic roles are checked.
    else if (arabicRole && !font.arabic) problems.push(`${font.family} has no Arabic letters`);
    else fonts[role] = font.id;
  }
  return problems.length ? { kit: null, problems: [...new Set(problems)] } : { kit: { palettes, fonts }, problems: [] };
}

/** Every colour in the kit, palette by palette, for colour pickers to offer. Repeated hex codes show once. */
export function kitSwatches(kit: BrandKit | null | undefined): (KitColor & { palette: string })[] {
  const seen = new Set<string>();
  return (kit?.palettes ?? []).flatMap((p) => p.colors.filter((c) => !seen.has(c.hex) && seen.add(c.hex)).map((c) => ({ ...c, palette: p.name })));
}
