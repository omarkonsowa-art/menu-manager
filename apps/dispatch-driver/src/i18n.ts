/**
 * The driver app's words in Arabic and English. Every phrase needs both (the type checks it), so
 * nothing shows half-translated. Arabic is the default unless the phone is set to another language.
 */
export type Lang = "ar" | "en";

const S = {
  appName: { en: "Crumb Driver", ar: "كرمب للسائقين" },
  phone: { en: "Phone number", ar: "رقم الموبايل" },
  pin: { en: "PIN", ar: "الرقم السري" },
  pinHint: { en: "The 6-digit PIN your manager gave you", ar: "الرقم السري المكوّن من ٦ أرقام من مديرك" },
  signIn: { en: "Sign in", ar: "تسجيل الدخول" },
  signOut: { en: "Sign out", ar: "تسجيل الخروج" },
  wrongPin: { en: "Wrong phone number or PIN", ar: "رقم الموبايل أو الرقم السري غير صحيح" },
  locked: { en: "Too many wrong PINs. Wait 15 minutes, or ask your manager for a new PIN.", ar: "محاولات خاطئة كثيرة. انتظر ١٥ دقيقة أو اطلب رقمًا سريًا جديدًا من مديرك." },
  inactive: { en: "Your driver account isn't active. Ask your manager.", ar: "حساب السائق غير مفعّل. تواصل مع مديرك." },
  offline: { en: "No internet connection. Try again.", ar: "لا يوجد اتصال بالإنترنت. حاول مرة أخرى." },
  failed: { en: "Something went wrong. Try again.", ar: "حدث خطأ. حاول مرة أخرى." },
  hello: { en: "Hello, {name}", ar: "أهلًا، {name}" },
  offShift: { en: "You're off shift", ar: "أنت خارج الوردية" },
  chooseBranch: { en: "Branch", ar: "الفرع" },
  startShift: { en: "Start shift", ar: "ابدأ الوردية" },
  available: { en: "You're available", ar: "أنت متاح" },
  waiting: { en: "Waiting for your next delivery", ar: "في انتظار التوصيلة القادمة" },
  onBreak: { en: "You're on a break", ar: "أنت في استراحة" },
  breakNote: { en: "You won't get new deliveries until you're back", ar: "لن تصلك توصيلات جديدة حتى تعود" },
  since: { en: "On shift since {time}", ar: "في الوردية منذ {time}" },
  takeBreak: { en: "Take a break", ar: "خذ استراحة" },
  endBreak: { en: "Back to work", ar: "العودة للعمل" },
  endShift: { en: "End shift", ar: "إنهاء الوردية" },
  confirmEnd: { en: "End your shift now?", ar: "إنهاء الوردية الآن؟" },
  confirmEndYes: { en: "Yes, end shift", ar: "نعم، أنهِ الوردية" },
  cancel: { en: "Cancel", ar: "إلغاء" },
  stillOnRun: { en: "You still have a delivery run. Finish it before ending your shift.", ar: "لديك توصيلة لم تنتهِ بعد. أكملها قبل إنهاء الوردية." },
  wrongBranch: { en: "You aren't approved for this branch. Ask your manager.", ar: "أنت غير مسجّل في هذا الفرع. تواصل مع مديرك." },
  gpsStarting: { en: "Finding your location…", ar: "جارٍ تحديد موقعك…" },
  gpsSharing: { en: "Sharing your location with dispatch", ar: "موقعك ظاهر لفريق التوزيع" },
  gpsWeak: { en: "Weak GPS signal", ar: "إشارة الموقع ضعيفة" },
  gpsUnavailable: { en: "Can't find your location. Check that location is on.", ar: "تعذّر تحديد موقعك. تأكد أن خدمة الموقع مفعّلة." },
  gpsPaused: { en: "Location sharing is paused during your break", ar: "مشاركة الموقع متوقفة أثناء الاستراحة" },
  gpsNeeded: { en: "Location access required", ar: "مطلوب السماح بالوصول للموقع" },
  gpsWhy: { en: "Crumb Dispatch needs your location while you're on shift so dispatch can assign and track deliveries. It stops when your shift ends.", ar: "يحتاج كرمب لموقعك أثناء الوردية حتى يتمكن فريق التوزيع من إسناد التوصيلات ومتابعتها. تتوقف المشاركة عند انتهاء الوردية." },
  gpsHowTo: { en: "Allow location for this site in your browser settings, then come back.", ar: "اسمح بالوصول للموقع لهذا الموقع من إعدادات المتصفح ثم ارجع." },
  switchLang: { en: "العربية", ar: "English" },
} satisfies Record<string, Record<Lang, string>>;

export type Phrase = keyof typeof S;

const KEY = "crumb-driver:lang";

export function initialLang(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "en" || saved === "ar") return saved;
  } catch {
    /* storage blocked: fall back to the phone's language */
  }
  return /^en\b/i.test(navigator.language ?? "") ? "en" : "ar";
}

export function saveLang(lang: Lang) {
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    /* storage blocked: the choice lasts until the page reloads */
  }
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
}

export const translate = (lang: Lang, key: Phrase, vars?: Record<string, string>) => S[key][lang].replace(/\{(\w+)\}/g, (m, k: string) => vars?.[k] ?? m);
