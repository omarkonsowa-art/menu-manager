import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { AR } from "./i18n/ar";
import { arLine } from "./i18n/lines";
import type { Phrase } from "./i18n/phrase";

/**
 * The dashboard in English or Arabic. Screens write their words in English and wrap them in t();
 * the Arabic lives in i18n/ar (keyed by the English), so a phrase with no Arabic yet simply stays
 * English. tests/dashboard-arabic.test.ts fails when a t("…") phrase has no Arabic.
 */
export type Lang = "en" | "ar";

const KEY = "menu-manager:lang";

function initialLang(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "en" || saved === "ar") return saved;
  } catch {
    /* storage blocked: fall back to the browser */
  }
  return /^ar\b/i.test(navigator.language ?? "") ? "ar" : "en";
}

let current: Lang = initialLang();

/** The language on screen right now. */
export const lang = () => current;

type Vars = Record<string, string | number>;
const fill = (s: string, vars?: Vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s);
/** "Views|saved": the same English word with a different meaning gets its own Arabic; the "|saved" never shows. */
const plain = (en: string) => en.replace(/\|[a-z-]+$/, "");
const rules = new Intl.PluralRules("ar");

/** One phrase in the current language. {name} placeholders are filled from vars. */
export function t(en: string, vars?: Vars): string {
  if (current === "en") return fill(plain(en), vars);
  const ar = AR[en];
  if (ar == null) return fill(plain(en), vars);
  if (typeof ar === "string") return fill(ar, vars);
  const n = Number(vars?.n ?? 0);
  return fill(ar[rules.select(n) as keyof Exclude<Phrase, string>] ?? ar.other, vars);
}

/** A count with its noun: tn(3, "{n} item", "{n} items"). The Arabic entry is keyed by the plural form. */
export function tn(n: number, one: string, many: string, vars?: Vars): string {
  if (current === "en") return fill(n === 1 ? one : many, { ...vars, n });
  return t(many, { ...vars, n });
}

/** A phrase with parts that are elements, e.g. tx("Support view of {org}", { org: <strong>…</strong> }). */
export function tx(en: string, parts: Record<string, ReactNode>): ReactNode {
  const s = t(en);
  return s.split(/(\{\w+\})/).map((bit, i) => {
    const m = /^\{(\w+)\}$/.exec(bit);
    return m && m[1]! in parts ? <span key={i}>{parts[m[1]!]}</span> : bit;
  });
}

/**
 * A message that came from the server or a library, translated when it is one the dashboard knows
 * (a fixed sentence with an Arabic entry), else shown as it came.
 */
export const tr = (message: string) => (current === "ar" && typeof AR[message] === "string" ? (AR[message] as string) : message);

/** A line the server wrote about a change, a problem or a warning ("Lamb Chops: branch price 299 → 310"), in Arabic when it is one the dashboard knows. */
export const trLine = (line: string) => (current === "ar" ? (arLine(line) ?? tr(line)) : line);

/** The name to show for something with English and Arabic names. */
export const nm = (x: { nameEn?: string | null; nameAr?: string | null } | null | undefined) => (current === "ar" ? x?.nameAr || x?.nameEn : x?.nameEn || x?.nameAr) ?? "";

/** Locale for dates and numbers. Arabic month and day names, with Western digits (0–9). */
export const locale = () => (current === "ar" ? "ar-EG-u-nu-latn" : "en-GB");

const setDocument = (l: Lang) => {
  const html = document.documentElement;
  html.lang = l;
  html.dir = l === "ar" ? "rtl" : "ltr";
};
// Before the first paint, so an Arabic dashboard never flashes left-to-right.
setDocument(current);

interface LangState {
  lang: Lang;
  switchLang: (next: Lang) => void;
}
const LangContext = createContext<LangState>({ lang: current, switchLang: () => {} });
export const useLang = () => useContext(LangContext);

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches || !Element.prototype.animate;
const ms = (name: string, fallback: number) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || fallback;

/**
 * Holds the language and draws the switch between them: the whole page swipes sideways and fades,
 * the layout mirrors, and the translated page swipes in from the other side.
 * Everything inside re-renders, keeping what people were typing.
 */
export function LangProvider({ children }: { children: (lang: Lang) => ReactNode }) {
  const [value, setValue] = useState<Lang>(current);
  useEffect(() => setDocument(value), [value]);

  const apply = useCallback((next: Lang) => {
    current = next;
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* private mode: the choice lasts this visit */
    }
    flushSync(() => setValue(next));
    setDocument(next);
  }, []);

  const switchLang = useCallback(
    (next: Lang) => {
      if (next === current || document.body.classList.contains("switching-lang")) return;
      if (reduced()) return apply(next);

      const OUT = ms("--switch-out-ms", 420);
      const IN = ms("--switch-in-ms", 680);
      // One side swipe for everything (Omar, 2026-10-12): Arabic to English swipes right, English to
      // Arabic swipes left. The page leaves that way, the layout mirrors, the translated page
      // follows in from the other side and settles.
      const d = next === "en" ? 1 : -1;
      const swipeOut = "cubic-bezier(.5,0,.75,.35)";
      const swipeIn = "cubic-bezier(.16,.84,.3,1)";
      // The whole page moves as one sheet (Omar, 2026-10-12: "as if the whole page is getting swiped"):
      // sidebar, top bar and the background card with everything on it.
      const pages = () => [...document.querySelectorAll<HTMLElement>(".shell, .auth-card")];
      const dx = Math.round(Math.min(480, innerWidth * 0.3));
      const frames = (from: number, to: number) => [
        { transform: `translateX(${from}px)`, opacity: from ? 0 : 1 },
        { transform: `translateX(${to}px)`, opacity: to ? 0 : 1 },
      ];

      document.body.classList.add("switching-lang");
      const outs = pages().map((el) => el.animate(frames(0, d * dx), { duration: OUT, easing: swipeOut, fill: "forwards" }));
      setTimeout(() => {
        apply(next);
        outs.forEach((a) => a.cancel());
        for (const el of pages()) el.animate(frames(-d * dx, 0), { duration: IN, easing: swipeIn, fill: "backwards" });
        setTimeout(() => document.body.classList.remove("switching-lang"), IN);
      }, OUT);
    },
    [apply],
  );

  return <LangContext.Provider value={{ lang: value, switchLang }}>{children(value)}</LangContext.Provider>;
}

/** The EN / عربي switch: two options in a pill, the selected one under a sliding thumb. */
export function LangSwitch({ className = "" }: { className?: string }) {
  const { lang: l, switchLang } = useLang();
  return (
    <div className={`lang-switch ${className}`} role="group" aria-label={t("Language")} data-lang={l} dir="ltr">
      <span className="lang-thumb" aria-hidden />
      <button type="button" lang="en" aria-pressed={l === "en"} onClick={() => switchLang("en")}>
        EN
      </button>
      <button type="button" lang="ar" aria-pressed={l === "ar"} onClick={() => switchLang("ar")}>
        عربي
      </button>
    </div>
  );
}

/** The name to show big when something has both: Arabic first in the Arabic dashboard. */
export const mainName = (en: string | null | undefined, ar: string | null | undefined) => (current === "ar" ? ar || en : en || ar) ?? "";

/**
 * The small second line under a name: the Arabic under the English, or in the Arabic dashboard the
 * English under the Arabic. `missing` shows in the English dashboard when there is no Arabic name.
 */
export function OtherName({ en, ar, className, missing }: { en?: string | null; ar?: string | null; className: string; missing?: ReactNode }) {
  if (current === "ar")
    return en && ar ? (
      <span className={className} dir="ltr" lang="en">
        {en}
      </span>
    ) : null;
  if (!ar) return missing ? <span className={className}>{missing}</span> : null;
  return (
    <span className={className} dir="rtl" lang="ar">
      {ar}
    </span>
  );
}
