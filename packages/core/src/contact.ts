import type { BranchContact, Localized } from "./types";

/**
 * Contact and social links on the guest menu, and the menu footer. Staff type a handle, a number or
 * a bare address; normalizeSocial turns it into what the link needs, so nobody has to know URL
 * formats. The brand's links show on every branch; a branch's own phone and WhatsApp win.
 */
export const SOCIAL_KEYS = ["instagram", "facebook", "tiktok", "whatsapp", "phone", "website"] as const;
export type SocialKey = (typeof SOCIAL_KEYS)[number];
export type Social = Partial<Record<SocialKey, string>>;

/** How the links show. Missing: every filled link, in SOCIAL_KEYS order, as icons with text. */
export interface ContactLinks {
  order?: SocialKey[];
  /** Filled links kept off the menu for now. */
  hidden?: SocialKey[];
  /** Text to show instead of the default ("Instagram", the phone number…). */
  labels?: Partial<Record<SocialKey, Partial<Localized>>>;
  /** Icons only, or icons with text (the default). */
  style?: "icons" | "text";
}

/**
 * Lines from the first Menu Footer, kept so older designs still show them. The footer is now one
 * text, the brand's `note`; footerText joins these in front of it, and the editor saves the result as the note.
 */
export interface MenuFooter {
  tax?: Localized;
  service?: Localized;
  allergens?: Localized;
}
export const FOOTER_KEYS = ["tax", "service", "allergens"] as const;

/** The menu footer as one text in each language: the older fixed lines, then the note. */
export function footerText(b: { footer?: MenuFooter | null; note?: Localized } | undefined): Localized {
  const join = (l: keyof Localized) => [...FOOTER_KEYS.map((k) => b?.footer?.[k]?.[l]), b?.note?.[l]].map((x) => x?.trim()).filter(Boolean).join(" ");
  return { en: join("en"), ar: join("ar") };
}
export const LABEL_MAX = 40;
export const FOOTER_MAX = 300;

/** Arabic-Indic and Persian digits as 0–9, so a number typed on an Arabic keyboard still dials. */
const westernDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));

const PROFILE: Partial<Record<SocialKey, (handle: string) => string>> = {
  instagram: (h) => `https://www.instagram.com/${h}`,
  facebook: (h) => `https://www.facebook.com/${h}`,
  tiktok: (h) => `https://www.tiktok.com/@${h}`,
};

/**
 * What staff typed, as the stored value: a phone or WhatsApp number (Egyptian mobiles get +20 for
 * WhatsApp, which needs the country code), a profile link from a handle or a link without https,
 * or a website with https added. Anything unrecognised comes back trimmed for validation to judge.
 */
export function normalizeSocial(key: SocialKey, input: string): string {
  const v = westernDigits(input.trim());
  if (!v) return "";
  if (key === "phone" || key === "whatsapp") {
    const n = v.replace(/[^\d+]/g, "").replace(/^00/, "+");
    if (key === "whatsapp" && /^01\d{9}$/.test(n)) return `+20${n.slice(1)}`;
    return n;
  }
  if (/^http:\/\//i.test(v)) return v.replace(/^http:/i, "https:");
  if (/^https:\/\//i.test(v)) return v;
  const profile = PROFILE[key];
  if (profile && /^@?[A-Za-z0-9._-]{1,60}$/.test(v)) return profile(v.replace(/^@/, ""));
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(v)) return `https://${v}`;
  return v;
}

/** Where a link goes: a phone call, a WhatsApp chat, or the page itself. */
export function socialHref(key: SocialKey, value: string): string {
  const digits = value.replace(/[^\d+]/g, "");
  if (key === "phone") return `tel:${digits}`;
  if (key === "whatsapp") return `https://wa.me/${digits.replace("+", "")}`;
  return value;
}

export interface ShownLink {
  key: SocialKey;
  href: string;
  /** The staff label in this language, or null for the default text. */
  label: string | null;
  value: string;
}

/** The links a branch's menu shows, in order: filled, not hidden, with the branch's own phone and WhatsApp first choice. */
export function shownLinks(social: Social | undefined, links: ContactLinks | null | undefined, branch: BranchContact | undefined, lang: keyof Localized): ShownLink[] {
  const values: Social = { ...social, ...(branch?.phone ? { phone: branch.phone } : {}), ...(branch?.whatsapp ? { whatsapp: branch.whatsapp } : {}) };
  const order = [...(links?.order ?? []), ...SOCIAL_KEYS.filter((k) => !links?.order?.includes(k))];
  return order
    .filter((k) => values[k] && !links?.hidden?.includes(k))
    .map((k) => ({ key: k, value: values[k]!, href: socialHref(k, values[k]!), label: links?.labels?.[k]?.[lang]?.trim() || null }));
}

export function contactProblems(links: unknown, footer: unknown): string[] {
  const problems: string[] = [];
  const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
  const keyList = (x: unknown, name: string) => {
    if (x === undefined) return;
    if (!Array.isArray(x) || x.some((k) => !(SOCIAL_KEYS as readonly unknown[]).includes(k)) || new Set(x).size !== x.length) problems.push(`links.${name} must list each of ${SOCIAL_KEYS.join(", ")} at most once`);
  };
  if (links !== undefined && links !== null) {
    if (!isObj(links)) problems.push("links must be an object");
    else {
      for (const k of Object.keys(links)) if (!["order", "hidden", "labels", "style"].includes(k)) problems.push(`Unknown links setting "${k}"`);
      keyList(links.order, "order");
      keyList(links.hidden, "hidden");
      if (links.style !== undefined && links.style !== "icons" && links.style !== "text") problems.push("links.style must be icons or text");
      if (links.labels !== undefined) {
        if (!isObj(links.labels)) problems.push("links.labels must be an object");
        else
          for (const [k, l] of Object.entries(links.labels)) {
            if (!(SOCIAL_KEYS as readonly string[]).includes(k)) problems.push(`Unknown link "${k}"`);
            else if (!isObj(l) || Object.entries(l).some(([lang, s]) => !["en", "ar"].includes(lang) || typeof s !== "string" || s.length > LABEL_MAX)) problems.push(`links.labels.${k} must be { en, ar } of ${LABEL_MAX} characters or fewer`);
          }
      }
    }
  }
  if (footer !== undefined && footer !== null) {
    if (!isObj(footer)) problems.push("footer must be an object");
    else
      for (const [k, l] of Object.entries(footer)) {
        if (!(FOOTER_KEYS as readonly string[]).includes(k)) problems.push(`Unknown footer line "${k}"`);
        else if (!isObj(l) || typeof l.en !== "string" || typeof l.ar !== "string" || l.en.length > FOOTER_MAX || l.ar.length > FOOTER_MAX) problems.push(`footer.${k} must be { en, ar } of ${FOOTER_MAX} characters or fewer`);
      }
  }
  return problems;
}
