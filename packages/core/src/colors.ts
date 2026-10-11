import type { Palette } from "./design";

/** WCAG contrast ratio between two hex colors (the same formula as design.ts's contrast). */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = hex2rgb(hex).map((v) => v / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
const contrast = contrastRatio;

/**
 * Simple color mode: a brand accent and two choices, from which every light and dark color is
 * derived. The base is warm paper (light) and charcoal stock (dark); neutral and cool shift the
 * surfaces and text, never the accent. The accent stays the same in light and dark so it reads as
 * the brand's print color.
 */
export interface SimpleColors {
  accent: string;
  character: "warm" | "neutral" | "cool";
  contrast: "soft" | "standard" | "strong";
}

export const DEFAULT_SIMPLE: SimpleColors = { accent: "#D2643A", character: "warm", contrast: "standard" };

const WARM_LIGHT = {
  bg: "#F3EEE6", surface: "#FBF8F2", elevated: "#FFFDF9", ink: "#211C18", muted: "#6A6057", faint: "#91867B",
  line: "#D8CFC3", lineStrong: "#BFB3A5", accentSoft: "#F3DDD2", deep: "#211C18", onDeep: "#F4EEE6", deepMuted: "#B5AAA0",
  tileA: "#E6DDD0", tileB: "#EFE8DD",
};
const WARM_DARK = {
  bg: "#191613", surface: "#211D19", elevated: "#2A241F", ink: "#F4EEE6", muted: "#B5AAA0", faint: "#83796F",
  line: "#342D27", lineStrong: "#443A32", accentSoft: "#3A2118", deep: "#0E0C0A", onDeep: "#F4EEE6", deepMuted: "#83796F",
  tileA: "#2A241F", tileB: "#302923",
};

const hex2rgb = (h: string) => {
  let x = h.slice(1);
  if (x.length === 3) x = [...x].map((c) => c + c).join("");
  return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16)) as [number, number, number];
};
const rgb2hex = (r: number, g: number, b: number) => "#" + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("").toUpperCase();

function toHsl(h: string): [number, number, number] {
  const [r, g, b] = hex2rgb(h).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const hue = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hue * 60, s, l];
}
function fromHsl(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return rgb2hex(f(0) * 255, f(8) * 255, f(4) * 255);
}

/** a mixed toward b by t (0–1). */
export const mix = (a: string, b: string, t: number) => {
  const [x, y] = [hex2rgb(a), hex2rgb(b)];
  return rgb2hex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t);
};

/** Shift a warm color to neutral (almost no hue) or cool (blue-grey), keeping its lightness. */
const shift = (c: string, character: SimpleColors["character"]) => {
  if (character === "warm") return c;
  const [, s, l] = toHsl(c);
  return character === "neutral" ? fromHsl(30, s * 0.15, l) : fromHsl(215, Math.min(0.22, s * 0.7), l);
};

/** White or near-black, whichever reads better on the color. */
const textOn = (c: string, light: string, dark: string) => (contrast(light, c) >= contrast(dark, c) ? light : dark);

function derive(base: typeof WARM_LIGHT, simple: SimpleColors, dark: boolean): Palette {
  const b = Object.fromEntries(Object.entries(base).map(([k, v]) => [k, shift(v, simple.character)])) as typeof WARM_LIGHT;
  // Contrast comes from text and dividers, not from the accent.
  const t = simple.contrast === "soft" ? -0.18 : simple.contrast === "strong" ? 0.35 : 0;
  const muted = t < 0 ? mix(b.muted, b.bg, -t) : mix(b.muted, b.ink, t);
  const line = t < 0 ? mix(b.line, b.bg, -t * 1.5) : t > 0 ? b.lineStrong : b.line;
  const accent = simple.accent.toUpperCase();
  const accentSoft = dark ? mix(b.surface, accent, 0.22) : mix(b.elevated, accent, 0.2);
  const onAccent = textOn(accent, "#FFFDF9", "#211C18");
  return {
    bg: b.bg,
    surface: b.surface,
    ink: b.ink,
    muted,
    line,
    accent,
    accentSoft,
    onAccent,
    highlight: accent,
    onHighlight: onAccent,
    deep: b.deep,
    onDeep: b.onDeep,
    deepMuted: b.deepMuted,
    sold: b.faint,
    tileA: b.tileA,
    tileB: b.tileB,
    tileGlyph: dark ? accent : mix(accent, b.ink, 0.15),
    paper: b.elevated,
    rule: b.line,
  };
}

/** Light and dark palettes for simple mode. */
export const derivePalettes = (simple: SimpleColors): { light: Palette; dark: Palette } => ({
  light: derive(WARM_LIGHT, simple, false),
  dark: derive(WARM_DARK, simple, true),
});

export const simpleProblems = (s: unknown): string[] => {
  if (s === undefined || s === null) return [];
  const o = s as Partial<SimpleColors>;
  const out: string[] = [];
  if (typeof s !== "object") return ["simple must be { accent, character, contrast }"];
  if (typeof o.accent !== "string" || !/^#[0-9a-fA-F]{6}$/.test(o.accent)) out.push("simple.accent must be a color like #D2643A");
  if (!["warm", "neutral", "cool"].includes(String(o.character))) out.push("simple.character must be warm, neutral or cool");
  if (!["soft", "standard", "strong"].includes(String(o.contrast))) out.push("simple.contrast must be soft, standard or strong");
  return out;
};

/** One readability check: a text color on its background, against the WCAG AA target for its size. */
export interface ContrastCheck {
  label: string;
  ratio: number;
  target: number;
  level: "pass" | "warn" | "fail";
}

/**
 * The pairs guests actually read. Accent text (offer prices, links) is bold, so it aims for the
 * large-text target of 3; everything else for 4.5. Below 3 is a fail.
 */
export function contrastChecks(p: Palette): ContrastCheck[] {
  const pairs: [string, string, string, number][] = [
    ["Main text on the page", p.ink, p.bg, 4.5],
    ["Main text on cards", p.ink, p.surface, 4.5],
    ["Secondary text on cards", p.muted, p.surface, 4.5],
    ["Accent text (offers, links) on cards", p.accent, p.surface, 3],
    ["Text on the accent", p.onAccent, p.accent, 4.5],
    ["Banner and Order button text", p.onHighlight, p.highlight, 4.5],
    ["Header text", p.onDeep, p.deep, 4.5],
    ["Sold-out text on cards", p.sold, p.surface, 3],
  ];
  return pairs.map(([label, fg, bg, target]) => {
    const ratio = Math.round(contrast(fg, bg) * 10) / 10;
    return { label, ratio, target, level: ratio >= target ? "pass" : ratio >= 3 ? "warn" : "fail" };
  });
}
