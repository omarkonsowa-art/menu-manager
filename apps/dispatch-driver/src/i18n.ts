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
  currentRun: { en: "Current run", ar: "التوصيلة الحالية" },
  stopOf: { en: "Stop {n} of {total}", ar: "المحطة {n} من {total}" },
  finishing: { en: "Finishing your run…", ar: "جارٍ إنهاء التوصيلة…" },
  then: { en: "Then", ar: "بعد ذلك" },
  moreRuns: { en: "More runs after this one: {n}", ar: "توصيلات أخرى بعد هذه: {n}" },
  pickupAt: { en: "Pick up at {place}", ar: "الاستلام من {place}" },
  orderRef: { en: "Order #{ref}", ar: "طلب رقم {ref}" },
  cashToCollect: { en: "Cash to collect on this run: {amount}", ar: "النقدية المطلوب تحصيلها في هذه التوصيلة: {amount}" },
  navigate: { en: "Navigate", ar: "الاتجاهات" },
  arrivedPickup: { en: "I'm at the branch", ar: "وصلت الفرع" },
  confirmReceived: { en: "Tick each order you were handed", ar: "حدّد كل طلب استلمته" },
  confirmPickup: { en: "Confirm pickup", ar: "تأكيد الاستلام" },
  confirmSomePickup: { en: "Pick up only the ticked ({n})", ar: "استلام المحدد فقط ({n})" },
  area: { en: "Area", ar: "المنطقة" },
  address: { en: "Address", ar: "العنوان" },
  floor: { en: "Floor", ar: "الدور" },
  apartment: { en: "Apartment", ar: "الشقة" },
  landmark: { en: "Landmark", ar: "علامة مميزة" },
  notes: { en: "Notes", ar: "ملاحظات" },
  callOnArrival: { en: "The customer asked you to call when you arrive", ar: "طلب العميل الاتصال به عند الوصول" },
  collectCash: { en: "Collect cash: {amount}", ar: "حصّل نقدًا: {amount}" },
  prepaid: { en: "Paid already. Collect nothing.", ar: "مدفوع مسبقًا. لا تحصّل شيئًا." },
  callCustomer: { en: "Call customer", ar: "اتصل بالعميل" },
  whatsAppCustomer: { en: "WhatsApp", ar: "واتساب" },
  arrivedCustomer: { en: "I've arrived", ar: "وصلت" },
  collectedCash: { en: "I collected {amount}", ar: "حصّلت {amount}" },
  deliveryPin: { en: "Customer's delivery PIN", ar: "رمز التسليم من العميل" },
  deliveryPinHint: { en: "Ask the customer for the 4 digits on their tracking page", ar: "اطلب من العميل الأرقام الأربعة الظاهرة في صفحة التتبع" },
  delivered: { en: "Delivered", ar: "تم التسليم" },
  wrongDeliveryPin: { en: "That PIN doesn't match. Check it with the customer.", ar: "الرمز غير صحيح. راجعه مع العميل." },
  pinLocked: { en: "Too many wrong PINs. Call dispatch to finish this order.", ar: "محاولات خاطئة كثيرة. اتصل بفريق التوزيع لإنهاء الطلب." },
  runChanged: { en: "Dispatch changed this run. Here's the latest.", ar: "قام فريق التوزيع بتعديل التوصيلة. هذه أحدث نسخة." },
  reportProblem: { en: "Report a problem", ar: "الإبلاغ عن مشكلة" },
  issue_not_ready: { en: "Order not ready", ar: "الطلب غير جاهز" },
  issue_customer_unreachable: { en: "Customer not answering", ar: "العميل لا يرد" },
  issue_wrong_location: { en: "Wrong location", ar: "الموقع غير صحيح" },
  issue_payment_problem: { en: "Payment problem", ar: "مشكلة في الدفع" },
  issue_order_damaged: { en: "Order damaged", ar: "الطلب تالف" },
  issue_vehicle_problem: { en: "Vehicle problem", ar: "مشكلة في المركبة" },
  issue_accident: { en: "Accident or I'm not safe", ar: "حادث أو لست في أمان" },
  issueNote: { en: "Anything to add? (optional)", ar: "إضافة أخرى؟ (اختياري)" },
  sendReport: { en: "Send to dispatch", ar: "إرسال لفريق التوزيع" },
  safetyFirst: { en: "Your safety comes first. If anyone is hurt, call 123 for an ambulance now. The order can wait.", ar: "سلامتك أولًا. إذا كان هناك مصاب اتصل بالإسعاف ١٢٣ الآن. الطلب يمكنه الانتظار." },
  issueSent: { en: "Dispatch has been told", ar: "تم إبلاغ فريق التوزيع" },
  issueSentOrder: { en: "Stay where you are. Dispatch will tell you what to do with this order.", ar: "ابقَ مكانك. سيخبرك فريق التوزيع بما يجب فعله مع هذا الطلب." },
  issueSentDriver: { en: "You won't get new orders until dispatch has dealt with it. Dispatch will contact you.", ar: "لن تصلك طلبات جديدة حتى يتعامل فريق التوزيع مع المشكلة. سيتواصلون معك." },
  ok: { en: "OK", ar: "حسنًا" },
  cashHeld: { en: "Cash on you: {amount}", ar: "النقدية معك: {amount}" },
  handInCash: { en: "Hand in your cash at the branch first. Your manager counts it, then you can end your shift.", ar: "سلّم النقدية في الفرع أولًا. بعد أن يعدّها مديرك يمكنك إنهاء الوردية." },
  runUpdated: { en: "Dispatch updated your run. Check your next stop. Tap to close.", ar: "عدّل فريق التوزيع توصيلتك. راجع محطتك التالية. اضغط للإغلاق." },
  offlineBanner: { en: "Offline. Your steps will sync automatically.", ar: "لا يوجد اتصال. ستُرسل خطواتك تلقائيًا." },
  syncing: { en: "Sending {n} saved steps…", ar: "جارٍ إرسال الخطوات المحفوظة ({n})…" },
  pinNeedsSignal: { en: "Checking the PIN needs internet. Move to where you have signal and try again.", ar: "التحقق من الرمز يحتاج إنترنت. انتقل لمكان فيه إشارة وحاول مرة أخرى." },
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
