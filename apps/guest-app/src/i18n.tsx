import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { getLocales } from "expo-localization";
import { fonts } from "./theme";

export type Lang = "ar" | "en";

const strings = {
  ar: {
    tagline: "تزعلك الدنيا يرضيك واحد مبروم",
    orderIn: "اطلب دلوقتي",
    loading: "بنجهز المنيو…",
    retry: "جرب تاني",
    offline: "مش قادرين نوصل للمنيو. اتأكد من النت وجرب تاني.",
    noBranches: "الطلب أونلاين مش متاح دلوقتي.",
    chooseBranch: "اختار الفرع",
    soldOut: "خلص",
    from: "من",
    language: "English",
  },
  en: {
    tagline: "Life gets you down, a Mabroom picks you up",
    orderIn: "Order in",
    loading: "Getting the menu ready…",
    retry: "Try again",
    offline: "We can't reach the menu. Check your connection and try again.",
    noBranches: "Online ordering isn't available right now.",
    chooseBranch: "Choose your branch",
    soldOut: "Sold out",
    from: "from",
    language: "عربي",
  },
} as const;

export type Strings = { [K in keyof (typeof strings)["en"]]: string };

interface I18n {
  lang: Lang;
  t: Strings;
  rtl: boolean;
  font: (typeof fonts)[Lang];
  setLang: (l: Lang) => void;
}

const Ctx = createContext<I18n | null>(null);

/** Arabic unless the phone is set to English. Layout direction is set per screen (style direction), so switching needs no reload. */
export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Lang>(() => (getLocales()[0]?.languageCode === "en" ? "en" : "ar"));
  const value = useMemo<I18n>(() => ({ lang, t: strings[lang], rtl: lang === "ar", font: fonts[lang], setLang }), [lang]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const v = useContext(Ctx);
  if (!v) throw new Error("useI18n outside I18nProvider");
  return v;
}
