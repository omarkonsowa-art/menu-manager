import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { AR } from "./i18n/ar";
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
 * Holds the language and draws the switch between them: the cards, sidebar, top bar and rail swipe
 * sideways and fade, the whole layout mirrors, and the translations swipe in from the other side.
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
      // Arabic swipes left. Items leave that way, the layout mirrors, the translations follow in from
      // the other side and settle.
      const d = next === "en" ? 1 : -1;
      const swipeOut = "cubic-bezier(.5,0,.75,.35)";
      const swipeIn = "cubic-bezier(.16,.84,.3,1)";
      const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
      const onScreen = (els: HTMLElement[]) =>
        els.filter((el) => {
          const r = el.getBoundingClientRect();
          return r.bottom > 0 && r.top < innerHeight && r.width > 0;
        });
      // How far each kind of part travels, and how much each next one in line waits.
      const groups = () => [
        { els: onScreen(all(".sidebar > *, .topbar > *:not(.lang-switch), .auth-card > *:not(.lang-switch)")), dx: 56, stagger: 10 },
        // The background card that holds the page travels too (Omar, 2026-10-12), carrying its cards,
        // which add a short staggered swipe of their own on top. No blur on the card: it is page-sized.
        { els: all(".shell > .page"), dx: Math.round(Math.min(220, innerWidth * 0.14)), stagger: 0, flat: true },
        { els: onScreen(all(".shell > .page > *, .shell > .support-banner")), dx: 40, stagger: 35 },
        { els: all(".rail"), dx: 32, stagger: 0 },
      ];
      const frames = (from: number, to: number, flat?: boolean) => [
        { transform: `translateX(${from}px)`, opacity: from ? 0 : 1, filter: from && !flat ? "blur(3px)" : "blur(0)" },
        { transform: `translateX(${to}px)`, opacity: to ? 0 : 1, filter: to && !flat ? "blur(3px)" : "blur(0)" },
      ];

      document.body.classList.add("switching-lang");
      const outs = groups().flatMap(({ els, dx, stagger, flat }) =>
        els.map((el, k) => el.animate(frames(0, d * dx, flat), { duration: OUT, delay: Math.min(k, 8) * stagger, easing: swipeOut, fill: "forwards" })),
      );
      setTimeout(() => {
        apply(next);
        outs.forEach((a) => a.cancel());
        for (const { els, dx, stagger, flat } of groups())
          els.forEach((el, k) => el.animate(frames(-d * dx, 0, flat), { duration: IN, delay: Math.min(k, 8) * stagger, easing: swipeIn, fill: "backwards" }));
        setTimeout(() => document.body.classList.remove("switching-lang"), IN + 8 * 35);
      }, OUT + 8 * 35);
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
