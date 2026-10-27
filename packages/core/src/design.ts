import { simpleProblems, type SimpleColors } from "./colors";
import { isActive, type Schedule } from "./schedule";
import type { Localized } from "./types";
import { LOGO_PATH } from "./media";
import { contactProblems, type ContactLinks, type MenuFooter, type Social } from "./contact";

/**
 * Brand visual design (PRD section 8, permissions plan D8: branding is set per brand).
 *
 * Branding (colors, fonts, type size, shapes, background, logo, banners, social links) is kept
 * apart from the template (layout choices), so switching templates keeps a brand's look and
 * content. The published menu carries the resolved design; `designCss` turns it into the CSS
 * custom properties the guest page reads.
 */

/** Colors of one scheme. Keys are semantic; designCss maps them to the guest page's variable names. */
export interface Palette {
  /** Page background. */
  bg: string;
  /** Cards, search box, chips. */
  surface: string;
  /** Main text. */
  ink: string;
  /** Secondary text. */
  muted: string;
  /** Dividers and borders. */
  line: string;
  /** Accent for links, section notes, focus rings, offer tags. */
  accent: string;
  accentSoft: string;
  onAccent: string;
  /** Strong fill: the main banner, the order button, the bottom bar. */
  highlight: string;
  onHighlight: string;
  /** Deep fill: header band, second banner. */
  deep: string;
  onDeep: string;
  deepMuted: string;
  /** Sold-out text. */
  sold: string;
  /** Placeholder tile when a dish has no photo. */
  tileA: string;
  tileB: string;
  tileGlyph: string;
  /** The order sheet ("guest check") paper and its rules. */
  paper: string;
  rule: string;
}

export const PALETTE_KEYS = ["bg", "surface", "ink", "muted", "line", "accent", "accentSoft", "onAccent", "highlight", "onHighlight", "deep", "onDeep", "deepMuted", "sold", "tileA", "tileB", "tileGlyph", "paper", "rule"] as const satisfies readonly (keyof Palette)[];

/** Guest page CSS variable for each palette key (the names the mockup uses). */
export const CSS_VARS: Record<keyof Palette, string> = {
  bg: "--bg",
  surface: "--surface",
  ink: "--ink",
  muted: "--muted",
  line: "--line",
  accent: "--ember",
  accentSoft: "--ember-soft",
  onAccent: "--on-ember",
  highlight: "--gold-fill",
  onHighlight: "--on-gold-fill",
  deep: "--char",
  onDeep: "--on-char",
  deepMuted: "--char-muted",
  sold: "--sold",
  tileA: "--tile-a",
  tileB: "--tile-b",
  tileGlyph: "--tile-glyph",
  paper: "--paper",
  rule: "--rule",
};

export interface FontInfo {
  id: string;
  family: string;
  /** Full font-family value with fallbacks. */
  stack: string;
  /** Google Fonts css2 family parameter. */
  google: string;
  /** Covers Arabic: offered for Arabic text. */
  arabic: boolean;
  /** Designed for English: offered for English text. */
  latin: boolean;
  role: "display" | "body" | "both";
}

/**
 * Curated fonts (PRD 8). Arabic fonts (arabic: true) cover Arabic and carry Latin letters too; they
 * are offered for Arabic text. English fonts (arabic: false) are offered for English text only, and
 * Arabic text then keeps an Arabic font of its own (see arabicFontId).
 */
export const FONTS: FontInfo[] = [
  { id: "reem-kufi", family: "Reem Kufi", stack: '"Reem Kufi", "IBM Plex Sans Arabic", system-ui, sans-serif', google: "Reem+Kufi:wght@500;600;700", arabic: true, latin: false, role: "display" },
  { id: "el-messiri", family: "El Messiri", stack: '"El Messiri", "IBM Plex Sans Arabic", system-ui, sans-serif', google: "El+Messiri:wght@500;600;700", arabic: true, latin: false, role: "display" },
  { id: "aref-ruqaa", family: "Aref Ruqaa", stack: '"Aref Ruqaa", "Amiri", serif', google: "Aref+Ruqaa:wght@400;700", arabic: true, latin: false, role: "display" },
  { id: "amiri", family: "Amiri", stack: '"Amiri", serif', google: "Amiri:wght@400;700", arabic: true, latin: false, role: "both" },
  { id: "ibm-plex-sans-arabic", family: "IBM Plex Sans Arabic", stack: '"IBM Plex Sans Arabic", system-ui, -apple-system, "Segoe UI", sans-serif', google: "IBM+Plex+Sans+Arabic:wght@400;500;600;700", arabic: true, latin: false, role: "both" },
  { id: "noto-kufi-arabic", family: "Noto Kufi Arabic", stack: '"Noto Kufi Arabic", system-ui, sans-serif', google: "Noto+Kufi+Arabic:wght@400;500;600;700", arabic: true, latin: false, role: "both" },
  { id: "cairo", family: "Cairo", stack: '"Cairo", system-ui, sans-serif', google: "Cairo:wght@400;500;600;700", arabic: true, latin: false, role: "both" },
  { id: "tajawal", family: "Tajawal", stack: '"Tajawal", system-ui, sans-serif', google: "Tajawal:wght@400;500;700", arabic: true, latin: false, role: "both" },
  { id: "readex-pro", family: "Readex Pro", stack: '"Readex Pro", system-ui, sans-serif', google: "Readex+Pro:wght@400;500;600;700", arabic: true, latin: false, role: "both" },
  // English fonts
  { id: "playfair-display", family: "Playfair Display", stack: '"Playfair Display", Georgia, "Times New Roman", serif', google: "Playfair+Display:wght@500;600;700", arabic: false, latin: true, role: "display" },
  { id: "dm-serif-display", family: "DM Serif Display", stack: '"DM Serif Display", Georgia, "Times New Roman", serif', google: "DM+Serif+Display", arabic: false, latin: true, role: "display" },
  { id: "cormorant-garamond", family: "Cormorant Garamond", stack: '"Cormorant Garamond", Georgia, "Times New Roman", serif', google: "Cormorant+Garamond:wght@500;600;700", arabic: false, latin: true, role: "display" },
  { id: "fraunces", family: "Fraunces", stack: '"Fraunces", Georgia, "Times New Roman", serif', google: "Fraunces:wght@500;600;700", arabic: false, latin: true, role: "display" },
  { id: "abril-fatface", family: "Abril Fatface", stack: '"Abril Fatface", Georgia, "Times New Roman", serif', google: "Abril+Fatface", arabic: false, latin: true, role: "display" },
  { id: "bebas-neue", family: "Bebas Neue", stack: '"Bebas Neue", system-ui, -apple-system, "Segoe UI", sans-serif', google: "Bebas+Neue", arabic: false, latin: true, role: "display" },
  { id: "oswald", family: "Oswald", stack: '"Oswald", system-ui, -apple-system, "Segoe UI", sans-serif', google: "Oswald:wght@500;600;700", arabic: false, latin: true, role: "display" },
  { id: "josefin-sans", family: "Josefin Sans", stack: '"Josefin Sans", system-ui, -apple-system, "Segoe UI", sans-serif', google: "Josefin+Sans:wght@400;500;600;700", arabic: false, latin: true, role: "display" },
  { id: "lora", family: "Lora", stack: '"Lora", Georgia, "Times New Roman", serif', google: "Lora:wght@400;500;600;700", arabic: false, latin: true, role: "both" },
  { id: "libre-baskerville", family: "Libre Baskerville", stack: '"Libre Baskerville", Georgia, "Times New Roman", serif', google: "Libre+Baskerville:wght@400;700", arabic: false, latin: true, role: "both" },
  { id: "source-serif-4", family: "Source Serif 4", stack: '"Source Serif 4", Georgia, "Times New Roman", serif', google: "Source+Serif+4:wght@400;500;600;700", arabic: false, latin: true, role: "both" },
  { id: "inter", family: "Inter", stack: '"Inter", system-ui, -apple-system, "Segoe UI", sans-serif', google: "Inter:wght@400;500;600;700", arabic: false, latin: true, role: "both" },
  { id: "dm-sans", family: "DM Sans", stack: '"DM Sans", system-ui, -apple-system, "Segoe UI", sans-serif', google: "DM+Sans:wght@400;500;600;700", arabic: false, latin: true, role: "both" },
  { id: "poppins", family: "Poppins", stack: '"Poppins", system-ui, -apple-system, "Segoe UI", sans-serif', google: "Poppins:wght@400;500;600;700", arabic: false, latin: true, role: "both" },
  { id: "montserrat", family: "Montserrat", stack: '"Montserrat", system-ui, -apple-system, "Segoe UI", sans-serif', google: "Montserrat:wght@400;500;600;700", arabic: false, latin: true, role: "both" },
  { id: "lato", family: "Lato", stack: '"Lato", system-ui, -apple-system, "Segoe UI", sans-serif', google: "Lato:wght@400;700", arabic: false, latin: true, role: "both" },
  { id: "work-sans", family: "Work Sans", stack: '"Work Sans", system-ui, -apple-system, "Segoe UI", sans-serif', google: "Work+Sans:wght@400;500;600;700", arabic: false, latin: true, role: "both" },
  { id: "nunito-sans", family: "Nunito Sans", stack: '"Nunito Sans", system-ui, -apple-system, "Segoe UI", sans-serif', google: "Nunito+Sans:wght@400;600;700", arabic: false, latin: true, role: "both" },
];

export const fontById = (id: string) => FONTS.find((f) => f.id === id) ?? null;

/** Branding settings added after the first designs; older designs don't have them, which means the default. */
export const OPTIONAL_BRANDING = ["features", "menuLanguage", "note", "simple", "headingScale", "lineHeight", "density", "components", "logo", "links", "footer"] as const;

const LINE_HEIGHTS = { tight: "1.4", normal: "1.5", relaxed: "1.65" };
const DENSITY = { compact: { dish: "10px", section: "14px" }, balanced: { dish: "14px", section: "22px" }, spacious: { dish: "18px", section: "32px" } };

/** Everything about a brand's look that is not layout. Kept when switching templates. */
export interface Branding {
  light: Palette;
  /** Dark colors; null means the menu is always light. */
  dark: Palette | null;
  /** light, dark, or follow the phone's setting (needs dark colors). */
  colorScheme: "light" | "dark" | "auto";
  /** English (and default) fonts; displayAr and bodyAr, when set, are used for Arabic text instead. */
  fonts: { display: string; body: string; displayAr?: string | null; bodyAr?: string | null };
  /** Multiplies every type size, 0.9–1.2. */
  typeScale: number;
  /** Section and dish-sheet headings relative to the text size, 0.85–1.3. Missing: 1. */
  headingScale?: number;
  /** Body line height. Missing: normal. */
  lineHeight?: "tight" | "normal" | "relaxed";
  /** Spacing between dishes and sections. Missing: balanced. */
  density?: "compact" | "balanced" | "spacious";
  /** Corner radius of cards and banners, 0–28 px. */
  radius: number;
  buttonShape: "pill" | "rounded" | "square";
  shadow: "none" | "soft" | "deep";
  /** The page surface: plain, warm paper (faint speckle), subtle grain, or a custom image. */
  background: { kind: "plain" } | { kind: "paper" } | { kind: "grain" } | { kind: "image"; imageUrl: string };
  /** The main logo, drawn on the header band in light colors (and in dark ones too without a dark version). */
  logoUrl: string | null;
  /** The other brand assets and how the logo sits in the header. Missing: the main logo, as before. */
  logo?: LogoSettings | null;
  /** Section cover images by section id. */
  sectionCovers: Record<string, string>;
  social: Social;
  /** Order, visibility, labels and style of the contact and social links. Missing: all filled links, icons with text. */
  links?: ContactLinks | null;
  /** Tax, service and allergen lines at the end of the menu (the custom message is `note`). */
  footer?: MenuFooter | null;
  /** Curated component styles (photos, section bar, prices, sold out). Missing: the default look. */
  components?: Components | null;
  /** Guest features the merchant can switch off (PRD 6): search and the Order list. Missing means on. */
  features?: GuestFeatures;
  /** The one language guests get while the language switch is off. Missing: the phone's own language. */
  menuLanguage?: "ar" | "en" | null;
  /** A short line at the end of every branch menu, such as "Prices include VAT. 12% service charge." Missing: none. */
  note?: Localized;
  /** Simple color mode: the accent and choices light and dark were derived from. Null or missing: colors were set one by one (advanced). */
  simple?: SimpleColors | null;
}

/**
 * Curated styles for menu components. Every field is optional and missing means today's look, so
 * older designs and existing guest pages don't change.
 */
export interface Components {
  /** Dish photos in list rows: a small tile beside the text, or a large photo above it. Missing: thumb. */
  photo?: "thumb" | "large";
  /** Photo shape. Missing: the layout's own (square tiles, 4:3 grid cards). */
  ratio?: "square" | "4:3" | "wide";
  /** Fill the photo's frame (cropping) or show the whole photo. Missing: cover. */
  fit?: "cover" | "contain";
  /** What a dish without a photo shows: the section's drawn glyph, or a plain tile. Missing: glyph. */
  placeholder?: "glyph" | "plain";
  /** Section bar: chips with a filled current section, or tabs with an underline. Missing: chips. */
  nav?: "chips" | "tabs";
  /** Whether search and the section bar stay at the top while scrolling. Missing: true. */
  sticky?: boolean;
  /** Price under the dish name, or on the name's line at the end. Missing: below. */
  price?: "below" | "beside";
  /** Sold-out dishes: muted, a label only, a label over the photo, or the price crossed out. Missing: muted. */
  soldOut?: "muted" | "label" | "overlay" | "crossed";
}

export const COMPONENT_CHOICES = {
  photo: ["thumb", "large"],
  ratio: ["square", "4:3", "wide"],
  fit: ["cover", "contain"],
  placeholder: ["glyph", "plain"],
  nav: ["chips", "tabs"],
  price: ["below", "beside"],
  soldOut: ["muted", "label", "overlay", "crossed"],
} as const;

/** Brand assets beyond the main logo, and how the logo sits in the header. Every field is optional. */
export interface LogoSettings {
  /** A version of the logo for dark colors, shown whenever the menu is dark. */
  darkUrl?: string | null;
  /** A square brand mark: the browser tab icon and the home screen icon. */
  iconUrl?: string | null;
  /** Where the logo sits in the header. Missing: left. */
  align?: "left" | "center" | "right";
  /** How tall the logo draws, in px; a narrow phone can make a wide logo smaller. Missing: 52. */
  height?: number;
  /** Clear space around the logo, in px. Missing: none. */
  padding?: number;
  /** Text size of the branch name under the header, in px. Missing: 11.5. */
  branchSize?: number;
  /** The branch name in bold. Missing: the header's own weight. */
  branchBold?: boolean;
}

export const LOGO_HEIGHT = { min: 32, max: 128, default: 52 } as const;
export const LOGO_PADDING = { max: 16 } as const;
export const BRANCH_NAME_SIZE = { min: 10, max: 28 } as const;
const LOGO_ALIGN = { left: "flex-start", center: "center", right: "flex-end" } as const;

/** Classes on the guest page's <html> for the components that differ from the default look. */
export function componentClasses(c: Components | null | undefined): string[] {
  if (!c) return [];
  const out: string[] = [];
  if (c.photo === "large") out.push("c-photo-large");
  if (c.ratio) out.push(`c-ratio-${c.ratio === "4:3" ? "43" : c.ratio}`);
  if (c.fit === "contain") out.push("c-fit-contain");
  if (c.placeholder === "plain") out.push("c-ph-plain");
  if (c.nav === "tabs") out.push("c-nav-tabs");
  if (c.sticky === false) out.push("c-unstick");
  if (c.price === "beside") out.push("c-price-beside");
  if (c.soldOut && c.soldOut !== "muted") out.push(`c-sold-${c.soldOut}`);
  return out;
}

export interface GuestFeatures {
  search?: boolean;
  order?: boolean;
  /** The heart on each dish and the Favorites chip. */
  favorites?: boolean;
  /** The "Show only" vegetarian, vegan… chips (they show only when dishes carry those tags). */
  diets?: boolean;
  /** The EN / عربي switch in the header. Off, guests get menuLanguage, or the language their phone asks for. */
  language?: boolean;
}
export const GUEST_FEATURES = ["search", "order", "favorites", "diets", "language"] as const;
/** The class on the guest page's <html> when a feature is off. */
export const FEATURE_OFF_CLASS: Record<(typeof GUEST_FEATURES)[number], string> = { search: "no-search", order: "no-order", favorites: "no-favs", diets: "no-diets", language: "no-lang" };

/** Whether a guest feature is on for a published design. Every feature is on unless switched off. */
export const featureOn = (design: Pick<BrandDesign, "branding"> | undefined, k: keyof GuestFeatures) => design?.branding.features?.[k] !== false;
/** The language every guest gets: set only while the language switch is off and one was picked. */
export const fixedLanguage = (design: Pick<BrandDesign, "branding"> | undefined): "ar" | "en" | null =>
  !featureOn(design, "language") && (design?.branding.menuLanguage === "ar" || design?.branding.menuLanguage === "en") ? design.branding.menuLanguage : null;

/** Layout choices: what a template sets. */
export interface Layout {
  /** How dishes look: a row with a photo tile (list), a two-column grid, or text only (compact). */
  card: "list" | "grid" | "compact";
  /** How sections look: plain headings, cards, or headings over a cover image. */
  sections: "plain" | "cards" | "covers";
  /** Header: brand name set in the display font, the logo, or the logo over the name. */
  header: "wordmark" | "logo" | "both";
  /** Top banner: a carousel of all banners on now, one static banner, or none. */
  banner: "carousel" | "static" | "none";
}

export interface Template {
  key: string;
  name: Localized;
  description: string;
  layout: Layout;
  /** Branding a brand starts with when it first picks this template. */
  branding: Branding;
}

/** A promotional banner (one slide). Brand-wide, or only on some branches. */
export interface Banner {
  id: string;
  kicker: Localized;
  headline: Localized;
  meta: Localized;
  /** Large text on the banner, e.g. "-20%". */
  badge: string;
  imageUrl: string | null;
  /** Which fill it uses: highlight (gold), deep (charcoal) or warm (tile color). */
  style: "highlight" | "deep" | "warm";
  /** Tapping it opens this section, or shows this promotion's dishes. */
  categoryId: string | null;
  promotionId: string | null;
  schedule: Schedule | null;
  /** Empty: every branch. */
  branchIds: string[];
  sort: number;
}

/** What a branch publishes: template layout, branding and the banners for that branch. */
export interface BrandDesign {
  version: 1;
  template: string;
  layout: Layout;
  branding: Branding;
  banners: Omit<Banner, "branchIds">[];
}

/* ---------- the seeded template: the guest menu mockup ---------- */

const EMBER_LIGHT: Palette = {
  bg: "#F4F3F1", surface: "#FFFFFF", ink: "#1F1B18", muted: "#6E665F", line: "#E3DFDA",
  accent: "#9A7419", accentSoft: "#F5ECD4", onAccent: "#FFFFFF", highlight: "#C9A042", onHighlight: "#231F1C",
  deep: "#231F1C", onDeep: "#F5EEE6", deepMuted: "#B9AEA3", sold: "#8A837C",
  tileA: "#3A302A", tileB: "#5B4536", tileGlyph: "#F2C9A8", paper: "#FFFDF7", rule: "#E9E2D4",
};
const EMBER_DARK: Palette = {
  bg: "#151311", surface: "#1F1C19", ink: "#F2EDE7", muted: "#A79E95", line: "#322D29",
  accent: "#D9B25A", accentSoft: "#352B19", onAccent: "#1A1408", highlight: "#D9B25A", onHighlight: "#1A1408",
  deep: "#0D0C0B", onDeep: "#F5EEE6", deepMuted: "#A0958A", sold: "#8D857D",
  tileA: "#2A2320", tileB: "#45352B", tileGlyph: "#F0B48A", paper: "#26221E", rule: "#3A342E",
};

/** Warm paper and charcoal stock: simple colors with the #D2643A accent, written out so the guest page doesn't carry the color math (tests check they match derivePalettes). */
export const PAPER_LIGHT: Palette = { bg: "#F3EEE6", surface: "#FBF8F2", ink: "#211C18", muted: "#6A6057", line: "#D8CFC3", accent: "#D2643A", accentSoft: "#F6DED3", onAccent: "#211C18", highlight: "#D2643A", onHighlight: "#211C18", deep: "#211C18", onDeep: "#F4EEE6", deepMuted: "#B5AAA0", sold: "#91867B", tileA: "#E6DDD0", tileB: "#EFE8DD", tileGlyph: "#B75935", paper: "#FFFDF9", rule: "#D8CFC3" };
export const PAPER_DARK: Palette = { bg: "#191613", surface: "#211D19", ink: "#F4EEE6", muted: "#B5AAA0", line: "#342D27", accent: "#D2643A", accentSoft: "#482D20", onAccent: "#211C18", highlight: "#D2643A", onHighlight: "#211C18", deep: "#0E0C0A", onDeep: "#F4EEE6", deepMuted: "#83796F", sold: "#83796F", tileA: "#2A241F", tileB: "#302923", tileGlyph: "#D2643A", paper: "#2A241F", rule: "#342D27" };

// Wrapped as pure so bundles that never use templates (the guest page script) leave them out.
export const TEMPLATES: Template[] = /* @__PURE__ */ (() => [
  {
    key: "charcoal-gold",
    name: { en: "Charcoal & gold", ar: "فحمي وذهبي" },
    description: "The guest menu mockup: dark header band, gold banner carousel, dish rows with photo tiles, a guest-check order sheet. Reem Kufi with IBM Plex Sans Arabic.",
    layout: { card: "list", sections: "plain", header: "wordmark", banner: "carousel" },
    branding: {
      light: EMBER_LIGHT,
      dark: EMBER_DARK,
      colorScheme: "auto",
      fonts: { display: "reem-kufi", body: "ibm-plex-sans-arabic" },
      typeScale: 1,
      radius: 14,
      buttonShape: "pill",
      shadow: "deep",
      background: { kind: "plain" },
      logoUrl: null,
      sectionCovers: {},
      social: {},
    },
  },
  {
    key: "classic-cards",
    name: { en: "Classic cards", ar: "بطاقات كلاسيكية" },
    description: "Warm pages with each dish on its own card and a single static banner. Good for brands with photos of every dish.",
    layout: { card: "grid", sections: "cards", header: "logo", banner: "static" },
    branding: {
      light: { ...EMBER_LIGHT, bg: "#FDF8F3", accent: "#9A3412", accentSoft: "#FCE7DA", highlight: "#9A3412", onHighlight: "#FFFFFF", deep: "#1C1917", tileA: "#E7D8CB", tileB: "#F3E9E0", tileGlyph: "#9A3412" },
      dark: { ...EMBER_DARK, accent: "#E8875A", accentSoft: "#3A2117", onAccent: "#1A0E08", highlight: "#B5471E", onHighlight: "#FFFFFF", tileA: "#3A2A22", tileB: "#4A362B", tileGlyph: "#F0A07A" },
      colorScheme: "auto",
      fonts: { display: "el-messiri", body: "cairo" },
      typeScale: 1,
      radius: 10,
      buttonShape: "rounded",
      shadow: "soft",
      background: { kind: "plain" },
      logoUrl: null,
      sectionCovers: {},
      social: {},
    },
  },
  {
    key: "warm-paper",
    name: { en: "Warm paper", ar: "ورق دافئ" },
    description: "Quiet rows on warm paper, charcoal stock in dark mode, one static banner and a single print-orange accent. Amiri headings with IBM Plex Sans Arabic.",
    layout: { card: "list", sections: "plain", header: "wordmark", banner: "static" },
    branding: {
      light: PAPER_LIGHT,
      dark: PAPER_DARK,
      colorScheme: "auto",
      fonts: { display: "amiri", body: "ibm-plex-sans-arabic" },
      typeScale: 1,
      radius: 6,
      buttonShape: "rounded",
      shadow: "none",
      background: { kind: "paper" },
      logoUrl: null,
      sectionCovers: {},
      social: {},
      simple: { accent: "#D2643A", character: "warm", contrast: "standard" },
    },
  },
])();

export const DEFAULT_TEMPLATE: Template = /* @__PURE__ */ (() => TEMPLATES[0]!)();
export const templateByKey = (key: string) => TEMPLATES.find((t) => t.key === key) ?? null;

/** The design a brand edits: template key, layout (from the template, adjustable) and branding. */
export interface DesignDraft {
  template: string;
  layout: Layout;
  branding: Branding;
}

export const defaultDesign = (template: Template = DEFAULT_TEMPLATE): DesignDraft => ({ template: template.key, layout: { ...template.layout }, branding: structuredClone(template.branding) });

/** Switch template: new layout, same branding (unless asked to take the template's branding too). */
export const switchTemplate = (d: DesignDraft, t: Template, adoptBranding = false): DesignDraft => ({ template: t.key, layout: { ...t.layout }, branding: adoptBranding ? structuredClone(t.branding) : d.branding });

/* ---------- validation ---------- */

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const HTTPS = /^https:\/\/[^\s"'<>()]+$/;

/** Relative luminance contrast ratio between two hex colors (WCAG). */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    let h = hex.slice(1);
    if (h.length === 3) h = [...h].map((c) => c + c).join("");
    const [r, g, bl] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

/**
 * Problems block saving; warnings (low contrast) are shown but allowed. Image URLs must be https
 * and can't carry quotes or brackets, so they can't break out of CSS or HTML.
 */
export function designProblems(d: DesignDraft): { problems: string[]; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];
  if (!templateByKey(d.template)) problems.push(`Unknown template "${d.template}"`);
  const l = d.layout;
  if (!["list", "grid", "compact"].includes(l?.card)) problems.push("layout.card must be list, grid or compact");
  if (!["plain", "cards", "covers"].includes(l?.sections)) problems.push("layout.sections must be plain, cards or covers");
  if (!["wordmark", "logo", "both"].includes(l?.header)) problems.push("layout.header must be wordmark, logo or both");
  if (!["carousel", "static", "none"].includes(l?.banner)) problems.push("layout.banner must be carousel, static or none");
  const b = d.branding;
  const checkPalette = (p: Palette | null | undefined, name: string) => {
    if (!p) return;
    for (const k of PALETTE_KEYS) if (typeof p[k] !== "string" || !HEX.test(p[k])) problems.push(`${name}.${k} must be a hex color like #1F1B18`);
    if (problems.length) return;
    if (contrast(p.ink, p.bg) < 4.5) warnings.push(`${name}: main text on the background is hard to read (contrast ${contrast(p.ink, p.bg).toFixed(1)}, aim for 4.5)`);
    if (contrast(p.ink, p.surface) < 4.5) warnings.push(`${name}: text on cards is hard to read (contrast ${contrast(p.ink, p.surface).toFixed(1)})`);
    if (contrast(p.onHighlight, p.highlight) < 4.5) warnings.push(`${name}: banner text is hard to read (contrast ${contrast(p.onHighlight, p.highlight).toFixed(1)})`);
    if (contrast(p.onDeep, p.deep) < 4.5) warnings.push(`${name}: header text is hard to read (contrast ${contrast(p.onDeep, p.deep).toFixed(1)})`);
  };
  if (!b) return { problems: [...problems, "branding is missing"], warnings };
  checkPalette(b.light, "light");
  if (!b.light) problems.push("branding.light is required");
  checkPalette(b.dark, "dark");
  if (!["light", "dark", "auto"].includes(b.colorScheme)) problems.push("colorScheme must be light, dark or auto");
  if (b.colorScheme !== "light" && !b.dark) problems.push("Dark or automatic color scheme needs dark colors");
  for (const role of ["display", "body"] as const) if (!fontById(b.fonts?.[role])) problems.push(`fonts.${role} must be one of ${FONTS.map((f) => f.id).join(", ")}`);
  for (const role of ["displayAr", "bodyAr"] as const) {
    const id = b.fonts?.[role];
    if (id !== undefined && id !== null && !fontById(id)?.arabic) problems.push(`fonts.${role} must be an Arabic font: ${FONTS.filter((f) => f.arabic).map((f) => f.id).join(", ")}`);
  }
  if (b.headingScale !== undefined && !(typeof b.headingScale === "number" && b.headingScale >= 0.85 && b.headingScale <= 1.3)) problems.push("headingScale must be between 0.85 and 1.3");
  if (b.lineHeight !== undefined && !(b.lineHeight in LINE_HEIGHTS)) problems.push("lineHeight must be tight, normal or relaxed");
  if (b.density !== undefined && !(b.density in DENSITY)) problems.push("density must be compact, balanced or spacious");
  if (!(typeof b.typeScale === "number" && b.typeScale >= 0.9 && b.typeScale <= 1.2)) problems.push("typeScale must be between 0.9 and 1.2");
  if (!(Number.isInteger(b.radius) && b.radius >= 0 && b.radius <= 28)) problems.push("radius must be a whole number from 0 to 28");
  if (!["pill", "rounded", "square"].includes(b.buttonShape)) problems.push("buttonShape must be pill, rounded or square");
  if (!["none", "soft", "deep"].includes(b.shadow)) problems.push("shadow must be none, soft or deep");
  const bg = b.background;
  if (!bg || !["plain", "paper", "grain", "image"].includes(bg.kind) || (bg.kind === "image" && !HTTPS.test(bg.imageUrl) && !LOGO_PATH.test(bg.imageUrl))) problems.push("background must be plain, paper, grain, or an image with an https imageUrl or an uploaded image");
  if (b.logoUrl !== null && !HTTPS.test(String(b.logoUrl)) && !LOGO_PATH.test(String(b.logoUrl))) problems.push("logoUrl must be an https URL, an uploaded logo, or null");
  const asset = (u: unknown) => u === undefined || u === null || HTTPS.test(String(u)) || LOGO_PATH.test(String(u));
  const lg = b.logo;
  if (lg !== undefined && lg !== null && (typeof lg !== "object" || Array.isArray(lg))) problems.push("logo must be an object");
  else if (lg) {
    for (const k of Object.keys(lg)) if (!["darkUrl", "iconUrl", "align", "height", "padding", "branchSize", "branchBold"].includes(k)) problems.push(`Unknown logo setting "${k}"`);
    if (!asset(lg.darkUrl)) problems.push("logo.darkUrl must be an https URL, an uploaded image, or null");
    if (!asset(lg.iconUrl)) problems.push("logo.iconUrl must be an https URL, an uploaded image, or null");
    if (lg.align !== undefined && !(lg.align in LOGO_ALIGN)) problems.push("logo.align must be left, center or right");
    if (lg.height !== undefined && !(Number.isInteger(lg.height) && lg.height >= LOGO_HEIGHT.min && lg.height <= LOGO_HEIGHT.max)) problems.push(`logo.height must be a whole number from ${LOGO_HEIGHT.min} to ${LOGO_HEIGHT.max}`);
    if (lg.branchBold !== undefined && typeof lg.branchBold !== "boolean") problems.push("logo.branchBold must be true or false");
    if (lg.branchSize !== undefined && !(Number.isInteger(lg.branchSize) && lg.branchSize >= BRANCH_NAME_SIZE.min && lg.branchSize <= BRANCH_NAME_SIZE.max)) problems.push(`logo.branchSize must be a whole number from ${BRANCH_NAME_SIZE.min} to ${BRANCH_NAME_SIZE.max}`);
    if (lg.padding !== undefined && !(Number.isInteger(lg.padding) && lg.padding >= 0 && lg.padding <= LOGO_PADDING.max)) problems.push(`logo.padding must be a whole number from 0 to ${LOGO_PADDING.max}`);
  }
  if (lg?.darkUrl && !b.logoUrl) warnings.push("The dark logo shows only with a main logo; add the main logo too");
  if (l?.header !== "wordmark" && !b.logoUrl) warnings.push("The logo header has no logo yet; the brand name shows instead");
  for (const [id, url] of Object.entries(b.sectionCovers ?? {})) if (!HTTPS.test(url)) problems.push(`Section cover for ${id} must be an https URL`);
  for (const [k, v] of Object.entries(b.social ?? {})) {
    if (!["instagram", "facebook", "tiktok", "whatsapp", "phone", "website"].includes(k)) problems.push(`Unknown social link "${k}"`);
    else if (typeof v !== "string" || v.length > 200 || /[\s"'<>]/.test(v.trim()) || ((k === "website" || k === "instagram" || k === "facebook" || k === "tiktok") && !HTTPS.test(v))) problems.push(`social.${k} must be ${k === "phone" || k === "whatsapp" ? "a phone number" : "an https link"}`);
  }
  if (b.note !== undefined && (typeof b.note !== "object" || b.note === null || typeof b.note.en !== "string" || typeof b.note.ar !== "string")) problems.push("note must be { en, ar }");
  else if (b.note && (b.note.en.length > 300 || b.note.ar.length > 300)) problems.push("The menu note must be 300 characters or fewer");
  problems.push(...contactProblems(b.links, b.footer));
  problems.push(...simpleProblems(b.simple));
  const c = b.components;
  if (c !== undefined && c !== null && (typeof c !== "object" || Array.isArray(c))) problems.push("components must be an object");
  else for (const [k, v] of Object.entries(c ?? {})) {
    if (k === "sticky") { if (typeof v !== "boolean") problems.push("components.sticky must be true or false"); }
    else if (!(k in COMPONENT_CHOICES)) problems.push(`Unknown component setting "${k}"`);
    else if (!(COMPONENT_CHOICES[k as keyof typeof COMPONENT_CHOICES] as readonly string[]).includes(v as string)) problems.push(`components.${k} must be one of ${COMPONENT_CHOICES[k as keyof typeof COMPONENT_CHOICES].join(", ")}`);
  }
  if (b.menuLanguage !== undefined && b.menuLanguage !== null && b.menuLanguage !== "ar" && b.menuLanguage !== "en") problems.push("menuLanguage must be ar, en or null");
  const f = b.features;
  if (f !== undefined && (typeof f !== "object" || f === null || Array.isArray(f))) problems.push(`features must be { ${GUEST_FEATURES.join(", ")} }`);
  else for (const [k, v] of Object.entries(f ?? {})) {
    if (!(GUEST_FEATURES as readonly string[]).includes(k)) problems.push(`Unknown guest feature "${k}"`);
    else if (typeof v !== "boolean") problems.push(`features.${k} must be true or false`);
  }
  return { problems, warnings };
}

/** A phone or WhatsApp number as guests dial it: digits with an optional leading +, spaces and dashes allowed. */
export const PHONE = /^\+?[0-9][0-9 -]{4,22}[0-9]$/;

export function bannerProblems(b: Pick<Banner, "headline" | "imageUrl" | "style" | "badge">): string[] {
  const out: string[] = [];
  if (!b.headline?.en && !b.headline?.ar) out.push("A banner needs a headline");
  if (b.imageUrl !== null && !HTTPS.test(String(b.imageUrl)) && !LOGO_PATH.test(String(b.imageUrl))) out.push("imageUrl must be an https URL, an uploaded image, or null");
  if (!["highlight", "deep", "warm"].includes(b.style)) out.push("style must be highlight, deep or warm");
  if (typeof b.badge !== "string" || b.badge.length > 12) out.push("badge must be at most 12 characters");
  return out;
}

/* ---------- output for the guest page ---------- */

const SHADOWS = { none: "none", soft: "0 4px 14px rgba(31, 27, 24, .08)", deep: "0 10px 30px rgba(31, 27, 24, .14)" };
const DARK_SHADOWS = { none: "none", soft: "0 4px 14px rgba(0, 0, 0, .35)", deep: "0 10px 30px rgba(0, 0, 0, .5)" };
const BUTTON_RADIUS = { pill: "999px", rounded: "10px", square: "2px" };

/** Fractal noise as a small SVG tile: dark specks on light pages, light specks on dark ones. */
const noise = (rgb: string, alpha: number) =>
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 ${rgb} 0 0 0 0 ${rgb} 0 0 0 0 ${rgb} 0 0 0 ${alpha} 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E") 0 0/140px`;
/**
 * The page surface under the colors, kept faint on purpose (no parchment, folds or heavy texture):
 * warm paper is two offset speckles, grain is fine noise; dark mode gets light specks (charcoal
 * stock). A function, not a table, so the guest script doesn't carry it.
 */
export function texture(kind: "paper" | "grain", scheme: "light" | "dark"): string {
  if (kind === "grain") return scheme === "dark" ? noise("1", 0.05) : noise("0", 0.07);
  const [rgb, a, b] = scheme === "dark" ? ["255 245 230", ".045", ".03"] : ["70 50 30", ".06", ".04"];
  return `radial-gradient(rgb(${rgb}/${a}) .7px,transparent .9px) 0 0/5px 5px,radial-gradient(rgb(${rgb}/${b}) .7px,transparent .9px) 2px 3px/7px 7px`;
}

/** CSS custom properties for one scheme, as name → value. */
export function designTokens(design: Pick<BrandDesign, "branding">, scheme: "light" | "dark" = "light"): Record<string, string> {
  const b = design.branding;
  const p = scheme === "dark" && b.dark ? b.dark : b.light;
  const out: Record<string, string> = {};
  for (const k of PALETTE_KEYS) out[CSS_VARS[k]] = p[k];
  out["--font-display"] = fontById(b.fonts.display)?.stack ?? FONTS[0]!.stack;
  out["--font-body"] = fontById(b.fonts.body)?.stack ?? FONTS[4]!.stack;
  out["--type-scale"] = String(b.typeScale);
  if (b.headingScale !== undefined && b.headingScale !== 1) out["--heading-scale"] = String(b.headingScale);
  if (b.lineHeight && b.lineHeight !== "normal") out["--line-height"] = LINE_HEIGHTS[b.lineHeight];
  if (b.density && b.density !== "balanced") {
    out["--dish-pad"] = DENSITY[b.density].dish;
    out["--section-gap"] = DENSITY[b.density].section;
  }
  out["--radius"] = `${b.radius}px`;
  out["--button-radius"] = BUTTON_RADIUS[b.buttonShape];
  out["--shadow"] = (scheme === "dark" ? DARK_SHADOWS : SHADOWS)[b.shadow];
  out["--page-image"] = b.background.kind === "image" ? `url("${b.background.imageUrl}")` : "none";
  if (b.background.kind === "paper" || b.background.kind === "grain") out["--texture"] = texture(b.background.kind, scheme === "dark" && b.dark ? "dark" : "light");
  const lg = b.logo;
  if (lg?.align && lg.align !== "left") out["--logo-align"] = LOGO_ALIGN[lg.align];
  if (lg?.height !== undefined && lg.height !== LOGO_HEIGHT.default) out["--logo-height"] = `${lg.height}px`;
  if (lg?.padding) out["--logo-pad"] = `${lg.padding}px`;
  if (lg?.branchSize) out["--branch-size"] = `${lg.branchSize}px`;
  if (lg?.branchBold) out["--branch-weight"] = "700";
  // With a dark version, each scheme says which of the two logos shows (both are on the page).
  if (lg?.darkUrl && b.logoUrl) {
    const dark = scheme === "dark" && !!b.dark;
    out["--logo-light"] = dark ? "none" : "block";
    out["--logo-dark"] = dark ? "block" : "none";
  }
  if (scheme === "dark") out["color-scheme"] = "dark";
  return out;
}

/** Google Fonts stylesheet URL for the design's two fonts. */
export function fontsUrl(design: Pick<BrandDesign, "branding">): string {
  const f = design.branding.fonts;
  const ids = [...new Set([f.display, f.body, arabicFontId(f, "display"), arabicFontId(f, "body")])];
  return `https://fonts.googleapis.com/css2?${ids.map((id) => `family=${fontById(id)?.google ?? FONTS[4]!.google}`).join("&")}&display=swap`;
}

const block = (sel: string, vars: Record<string, string>) => `${sel}{${Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(";")}}`;

/**
 * The whole theme as CSS, ready to put in a <style> element. Light colors on :root; dark colors
 * when the phone asks for dark (auto) or always (dark), and on [data-theme="dark"] either way.
 * Values are validated hex colors, known font stacks and checked https URLs, so this is safe to inline.
 */
export function designCss(design: Pick<BrandDesign, "branding">): string {
  return schemeCss(design) + arabicFontsCss(design);
}

function schemeCss(design: Pick<BrandDesign, "branding">): string {
  const b = design.branding;
  const light = designTokens(design, "light");
  if (!b.dark) return block(":root", light);
  const dark = designTokens(design, "dark");
  if (b.colorScheme === "dark") return `${block(":root", dark)}${block(':root[data-theme="light"]', light)}`;
  if (b.colorScheme === "light") return `${block(":root", light)}${block(':root[data-theme="dark"]', dark)}`;
  return `${block(":root", light)}@media (prefers-color-scheme: dark){${block(':root:not([data-theme="light"])', dark)}}${block(':root[data-theme="dark"]', dark)}`;
}

/**
 * The font Arabic text uses for a role: its own Arabic pick, else the English font when that one
 * covers Arabic, else IBM Plex Sans Arabic, so Arabic never falls back to the phone's own font.
 */
export function arabicFontId(f: Branding["fonts"], role: "display" | "body"): string {
  const own = role === "display" ? f.displayAr : f.bodyAr;
  if (own && fontById(own)?.arabic) return own;
  return fontById(f[role])?.arabic ? f[role] : "ibm-plex-sans-arabic";
}

/** Arabic fonts of their own, applied while the page is in Arabic (the page switches lang on <html>). Last, so it wins over the scheme blocks. */
export function arabicFontsCss(design: Pick<BrandDesign, "branding">): string {
  const f = design.branding.fonts;
  const vars: Record<string, string> = {};
  const display = arabicFontId(f, "display"), body = arabicFontId(f, "body");
  if (display !== f.display) vars["--font-display"] = fontById(display)!.stack;
  if (body !== f.body) vars["--font-body"] = fontById(body)!.stack;
  return Object.keys(vars).length ? block(":root:lang(ar)", vars) : "";
}

/** Banners showing at a moment (schedule on), in order; one for a static banner, none when banners are off. */
export function bannersAt(design: BrandDesign, at: Date, tz: string): BrandDesign["banners"] {
  if (design.layout.banner === "none") return [];
  const on = design.banners.filter((b) => isActive(b.schedule, at, tz)).sort((a, b) => a.sort - b.sort);
  return design.layout.banner === "static" ? on.slice(0, 1) : on;
}

/** The design a branch publishes: the brand's draft plus the banners meant for that branch. */
export function resolveDesign(draft: DesignDraft, banners: Banner[], branchId: string): BrandDesign {
  return {
    version: 1,
    template: draft.template,
    layout: draft.layout,
    branding: draft.branding,
    banners: banners
      .filter((b) => !b.branchIds.length || b.branchIds.includes(branchId))
      .sort((a, b) => a.sort - b.sort || a.id.localeCompare(b.id))
      .map(({ branchIds: _, ...b }) => b),
  };
}
