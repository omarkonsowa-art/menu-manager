import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { getLocales } from "expo-localization";
import { fonts } from "./theme";

export type Lang = "ar" | "en";

const en = {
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
  // dish
  size: "Size",
  choose: "Choose",
  extras: "Extras",
  required: "Required",
  upTo: (n: number) => `Up to ${n}`,
  pickN: (n: number) => `Pick ${n}`,
  pickMore: (n: number, group: string) => `Pick ${n} more: ${group}`,
  optionSoldOut: "One of your picks just sold out",
  addToOrder: "Add to order",
  // order
  viewOrder: "View order",
  yourOrder: "Your order",
  emptyOrder: "Nothing here yet. Pick something loud.",
  backToMenu: "Back to menu",
  subtotal: "Subtotal",
  delivery: "Delivery",
  pickup: "Pickup",
  total: "Total",
  feeAtCheckout: "Delivery fee at checkout",
  checkout: "Checkout",
  // checkout
  howGet: "How do you want it?",
  address: "Where to?",
  useLocation: "Use my location",
  locating: "Finding you…",
  located: "Location pinned",
  locationOff: "Location is off. Type the address instead.",
  street: "Street and area",
  building: "Building",
  floor: "Floor",
  flat: "Flat",
  landmark: "Landmark (optional)",
  you: "Your details",
  name: "Name",
  phone: "Mobile number",
  notes: "Notes for the kitchen (optional)",
  payment: "Payment",
  cash: "Cash on delivery",
  cashPickup: "Cash at the branch",
  free: "Free",
  place: "Place order",
  placing: "Sending…",
  needName: "Write your name",
  needPhone: "Write a mobile number we can call",
  needAddress: "Add the street and building",
  failed: "The order didn't go through. Check your connection and try again.",
  // done
  thanks: "Order in!",
  number: "Order number",
  willCall: "The branch will call you if anything's off.",
  paidCash: (t: string) => `Pay ${t} cash when it arrives.`,
  paidPickup: (t: string) => `Pay ${t} cash when you pick it up.`,
  newOrder: "Back to the menu",
};

const ar: typeof en = {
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
  size: "الحجم",
  choose: "اختار",
  extras: "إضافات",
  required: "مطلوب",
  upTo: (n) => `لحد ${n}`,
  pickN: (n) => `اختار ${n}`,
  pickMore: (n, group) => `اختار ${n} كمان: ${group}`,
  optionSoldOut: "حاجة من اختياراتك لسه خالصة",
  addToOrder: "ضيف للطلب",
  viewOrder: "شوف الطلب",
  yourOrder: "طلبك",
  emptyOrder: "لسه مفيش حاجة. اختار حاجة تفرحك.",
  backToMenu: "ارجع للمنيو",
  subtotal: "المجموع",
  delivery: "توصيل",
  pickup: "استلام من الفرع",
  total: "الإجمالي",
  feeAtCheckout: "مصاريف التوصيل في الخطوة الجاية",
  checkout: "كمل الطلب",
  howGet: "عايزه إزاي؟",
  address: "نوصلك فين؟",
  useLocation: "استخدم مكاني",
  locating: "بندور عليك…",
  located: "تم تحديد مكانك",
  locationOff: "الموقع مقفول. اكتب العنوان بدل كده.",
  street: "الشارع والمنطقة",
  building: "العمارة",
  floor: "الدور",
  flat: "الشقة",
  landmark: "علامة مميزة (اختياري)",
  you: "بياناتك",
  name: "الاسم",
  phone: "رقم الموبايل",
  notes: "ملاحظات للمطبخ (اختياري)",
  payment: "الدفع",
  cash: "كاش عند الاستلام",
  cashPickup: "كاش في الفرع",
  free: "مجاني",
  place: "اطلب",
  placing: "بنبعت…",
  needName: "اكتب اسمك",
  needPhone: "اكتب رقم موبايل نقدر نكلمك عليه",
  needAddress: "اكتب الشارع والعمارة",
  failed: "الطلب موصلش. اتأكد من النت وجرب تاني.",
  thanks: "طلبك وصل!",
  number: "رقم الطلب",
  willCall: "الفرع هيكلمك لو في أي حاجة.",
  paidCash: (t) => `ادفع ${t} كاش لما يوصلك.`,
  paidPickup: (t) => `ادفع ${t} كاش وانت بتستلم.`,
  newOrder: "ارجع للمنيو",
};

const strings = { ar, en };

export type Strings = typeof en;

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
