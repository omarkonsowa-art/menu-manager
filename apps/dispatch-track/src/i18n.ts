/**
 * The tracking page's words in Arabic and English (Customer PRD sections 54 and 55). Every phrase
 * needs both (the type checks it). Calm, plain wording; no internal reasons (section 67).
 */
export type Lang = "ar" | "en";

const S = {
  order: { en: "Order #{number}", ar: "طلب رقم {number}" },
  // Status lines (section 9).
  confirmed: { en: "Order confirmed", ar: "تم تأكيد طلبك" },
  preparing: { en: "Your order is being prepared", ar: "جاري تحضير طلبك" },
  ready: { en: "Finishing up your order", ar: "طلبك على وشك الانتهاء" },
  driver_assigned: { en: "Your driver has been assigned", ar: "تم تحديد السائق لطلبك" },
  on_the_way: { en: "Your order is on the way", ar: "طلبك في الطريق إليك" },
  arriving: { en: "Your driver is arriving soon", ar: "السائق على وشك الوصول" },
  arrived: { en: "Your driver has arrived", ar: "وصل السائق" },
  delivered: { en: "Delivered. Enjoy your meal.", ar: "تم التوصيل. بالهنا والشفا." },
  failed: { en: "We couldn't complete your delivery", ar: "لم نتمكن من إتمام التوصيل" },
  failedNext: { en: "Our team is contacting you about the next step.", ar: "سيتواصل معك فريقنا بخصوص الخطوة التالية." },
  cancelled: { en: "This order was cancelled", ar: "تم إلغاء هذا الطلب" },
  // Timeline steps (section 8).
  step_confirmed: { en: "Order confirmed", ar: "تأكيد الطلب" },
  step_preparing: { en: "Preparing", ar: "التحضير" },
  step_driver_assigned: { en: "Driver assigned", ar: "تحديد السائق" },
  step_on_the_way: { en: "On the way", ar: "في الطريق" },
  step_delivered: { en: "Delivered", ar: "تم التوصيل" },
  stepDone: { en: "done", ar: "تم" },
  stepNow: { en: "now", ar: "الآن" },
  stepLater: { en: "not yet", ar: "لم يبدأ" },
  // Arrival (sections 10 and 11).
  eta: { en: "Estimated arrival", ar: "موعد الوصول المتوقع" },
  etaRange: { en: "{from} – {to}", ar: "{from} – {to}" },
  etaMinutes: { en: "In about {from}–{to} min", ar: "خلال {from}–{to} دقيقة تقريبًا" },
  deliveredAt: { en: "Delivered at {time}", ar: "تم التوصيل الساعة {time}" },
  // Notices (sections 14, 32, 35, 36, 38, 68).
  delayed: { en: "Your order is taking a little longer than expected. We're working to get it to you as soon as possible.", ar: "طلبك يستغرق وقتًا أطول قليلًا من المتوقع. نعمل على توصيله إليك في أسرع وقت." },
  driver_trying_to_reach_you: { en: "Your driver is trying to reach you. Your driver may need to leave if we can't reach you.", ar: "السائق يحاول التواصل معك. قد يضطر السائق للمغادرة إذا لم نتمكن من الوصول إليك." },
  driver_cant_find_you: { en: "Your driver is having trouble finding your address.", ar: "السائق يواجه صعوبة في الوصول إلى عنوانك." },
  unexpected_delay: { en: "There has been an unexpected delay with your delivery. Our team is arranging the fastest available solution.", ar: "حدث تأخير غير متوقع في التوصيل. فريقنا يرتب أسرع حل ممكن." },
  other_delivery_first: { en: "Your driver is completing another nearby delivery.", ar: "السائق ينهي توصيلة قريبة أخرى." },
  location_unavailable: { en: "Live location temporarily unavailable.", ar: "الموقع المباشر غير متاح مؤقتًا." },
  confirming_location: { en: "We're confirming your updated delivery location.", ar: "نقوم بتأكيد موقع التوصيل الجديد." },
  share_location: { en: "We need your exact location to help your driver reach you quickly.", ar: "نحتاج موقعك بالضبط لمساعدة السائق على الوصول إليك بسرعة." },
  coming: { en: "We've told your driver you're on your way.", ar: "أبلغنا السائق أنك في الطريق إليه." },
  // What the customer can do (sections 22, 23 and 33).
  imComing: { en: "I'm coming", ar: "أنا جاي" },
  shareLocation: { en: "Share my location", ar: "شارك موقعي" },
  sharing: { en: "Finding your location…", ar: "جاري تحديد موقعك…" },
  locationSaved: { en: "Thanks, your driver will use this location.", ar: "شكرًا، سيستخدم السائق هذا الموقع." },
  locationDenied: { en: "We couldn't get your location. Allow location access, or call the restaurant.", ar: "لم نتمكن من تحديد موقعك. اسمح بالوصول للموقع أو اتصل بالمطعم." },
  fixLocation: { en: "Delivery location", ar: "مكان التوصيل" },
  fixLocationHint: { en: "Standing at the door? Share your location so the driver finds you.", ar: "عند الباب؟ شارك موقعك ليجدك السائق بسهولة." },
  floor: { en: "Floor", ar: "الدور" },
  apartment: { en: "Apartment", ar: "الشقة" },
  landmark: { en: "Gate or landmark", ar: "البوابة أو علامة مميزة" },
  callOnArrival: { en: "Call me when you arrive", ar: "اتصل بي عند الوصول" },
  save: { en: "Save", ar: "حفظ" },
  saved: { en: "Saved", ar: "تم الحفظ" },
  tooLate: { en: "Your order is already on its way. Please call the restaurant.", ar: "طلبك في الطريق بالفعل. يرجى الاتصال بالمطعم." },
  // Delivery PIN (section 28).
  pinTitle: { en: "Delivery PIN", ar: "رمز التوصيل" },
  pinHint: { en: "Give this PIN to your driver when your order arrives.", ar: "أعطِ هذا الرمز للسائق عند وصول طلبك." },
  // After delivery (sections 47 to 51).
  howWasIt: { en: "How was your order?", ar: "كيف كان طلبك؟" },
  great: { en: "Great", ar: "ممتاز" },
  okay: { en: "Okay", ar: "مقبول" },
  not_good: { en: "Not good", ar: "غير جيد" },
  improve: { en: "What could we improve?", ar: "ما الذي يمكننا تحسينه؟" },
  whatHappened: { en: "We're sorry your order wasn't right. Tell us what happened and we'll pass it directly to the team.", ar: "نأسف لأن طلبك لم يكن كما ينبغي. أخبرنا بما حدث وسننقله إلى الفريق مباشرة." },
  commentLabel: { en: "Anything else? (optional)", ar: "هل هناك شيء آخر؟ (اختياري)" },
  send: { en: "Send", ar: "إرسال" },
  thanksGreat: { en: "Glad to hear it. Thank you!", ar: "يسعدنا ذلك. شكرًا لك!" },
  thanksSent: { en: "Thank you. The team will look at this.", ar: "شكرًا لك. سيراجع الفريق ذلك." },
  r_food: { en: "Food", ar: "الأكل" },
  r_delivery: { en: "Delivery", ar: "التوصيل" },
  r_packaging: { en: "Packaging", ar: "التغليف" },
  r_missing_item: { en: "Missing item", ar: "صنف ناقص" },
  r_service: { en: "Service", ar: "الخدمة" },
  r_other: { en: "Other", ar: "أخرى" },
  r_food_quality: { en: "Food quality", ar: "جودة الأكل" },
  r_temperature: { en: "Temperature", ar: "درجة الحرارة" },
  r_wrong_item: { en: "Wrong item", ar: "صنف خاطئ" },
  r_late_delivery: { en: "Late delivery", ar: "تأخير في التوصيل" },
  r_driver: { en: "Driver", ar: "السائق" },
  r_payment: { en: "Payment", ar: "الدفع" },
  // Driver (sections 18 and 19).
  driverIs: { en: "{name} is delivering your order", ar: "{name} يوصّل طلبك" },
  driverAnon: { en: "Your driver is delivering your order", ar: "السائق يوصّل طلبك" },
  motorbike: { en: "Motorcycle", ar: "موتوسيكل" },
  car: { en: "Car", ar: "سيارة" },
  bicycle: { en: "Bicycle", ar: "دراجة" },
  on_foot: { en: "On foot", ar: "سيرًا على الأقدام" },
  away: { en: "About {distance} away", ar: "على بعد {distance} تقريبًا" },
  km: { en: "{n} km", ar: "{n} كم" },
  meters: { en: "{n} m", ar: "{n} متر" },
  callDriver: { en: "Call driver", ar: "اتصل بالسائق" },
  // Payment (sections 40 and 41).
  cashDue: { en: "{amount} due on delivery", ar: "{amount} مطلوب عند الاستلام" },
  haveCash: { en: "Please have payment ready.", ar: "يرجى تجهيز المبلغ." },
  paid: { en: "Paid", ar: "مدفوع" },
  card: { en: "Pay by card on delivery", ar: "الدفع بالبطاقة عند الاستلام" },
  // Details and help (sections 30 and 39).
  details: { en: "Order details", ar: "تفاصيل الطلب" },
  total: { en: "Total", ar: "الإجمالي" },
  help: { en: "Need help?", ar: "تحتاج مساعدة؟" },
  callRestaurant: { en: "Call {name}", ar: "اتصل بـ {name}" },
  whatsapp: { en: "WhatsApp", ar: "واتساب" },
  // Page state (sections 60 and 90).
  updating: { en: "Updating…", ar: "جاري التحديث…" },
  lastUpdate: { en: "Latest update: {n} min ago", ar: "آخر تحديث: منذ {n} دقيقة" },
  expired: { en: "This tracking link has expired.", ar: "انتهت صلاحية رابط التتبع هذا." },
  notFound: { en: "We couldn't find this order. Check the link you were sent.", ar: "لم نجد هذا الطلب. تأكد من الرابط المرسل إليك." },
  offline: { en: "No internet connection. We'll keep trying.", ar: "لا يوجد اتصال بالإنترنت. سنحاول مرة أخرى." },
  failedLoad: { en: "Something went wrong. We'll keep trying.", ar: "حدث خطأ. سنحاول مرة أخرى." },
  poweredBy: { en: "Powered by Crumb", ar: "بواسطة Crumb" },
  switchLang: { en: "العربية", ar: "English" },
} satisfies Record<string, Record<Lang, string>>;

export type Phrase = keyof typeof S;

const KEY = "crumb-track:lang";

/** The saved choice, else the restaurant's default, else the phone's language (section 54). */
export function initialLang(brandDefault?: string): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "en" || saved === "ar") return saved;
  } catch {
    /* storage blocked */
  }
  if (brandDefault === "en" || brandDefault === "ar") return brandDefault;
  return /^en\b/i.test(navigator.language ?? "") ? "en" : "ar";
}

export function hasSavedLang(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

export function applyLang(lang: Lang, save: boolean) {
  if (save) {
    try {
      localStorage.setItem(KEY, lang);
    } catch {
      /* storage blocked: the choice lasts until the page reloads */
    }
  }
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
}

export const translate = (lang: Lang, key: Phrase, vars?: Record<string, string>) => S[key][lang].replace(/\{(\w+)\}/g, (m, k: string) => vars?.[k] ?? m);
