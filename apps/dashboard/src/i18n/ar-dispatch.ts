import type { Dictionary } from "./phrase";

/**
 * Arabic for the Dispatcher Console (Crumb Dispatch). Drivers are طيارين, as Egyptian restaurant
 * staff call delivery riders; an order's promised delivery time is موعد التوصيل.
 */
export const DISPATCH: Dictionary = {
  Dispatch: "توزيع الطلبات",
  "Delivery orders at {branch} and the drivers who can take them. Updated {time}.": "طلبات التوصيل في {branch} والطيارين المتاحين لها. آخر تحديث {time}.",
  Refresh: "تحديث",
  Live: "مباشر",
  "Not live": "غير مباشر",
  "Changes show here as they happen.": "التغييرات تظهر هنا فور حدوثها.",
  "Reloads every 15 seconds.": "يتم التحديث كل 15 ثانية.",
  Orders: "الطلبات",
  Drivers: "الطيارين",

  // Lanes
  "At risk": "معرّضة للتأخير",
  "Ready, no driver": "جاهزة بدون طيار",
  "In the kitchen": "في المطبخ",
  Assigned: "مع طيار",
  "On the road": "في الطريق",
  "Nothing here.": "لا يوجد شيء هنا.",

  // Delivery time
  "On time": "في الموعد",
  Warning: "تنبيه",
  Critical: "حرج",
  Late: "متأخر",
  "Minutes left to the delivery time": "الدقائق المتبقية على موعد التوصيل",
  "{n} min left": "باقي {n} دقيقة",
  "{n} min over": "متأخر {n} دقيقة",
  "Predicted to arrive late": "متوقع أن يصل متأخرًا",
  "Close to its delivery time": "اقترب موعد التوصيل",
  "Ready food is waiting": "الأكل جاهز ومنتظر",
  "{n} minutes": { one: "دقيقة واحدة", two: "دقيقتان", few: "{n} دقائق", other: "{n} دقيقة" },

  // Order states
  Queued: "في الانتظار",
  Preparing: "يتم التحضير",
  Ready: "جاهز",
  "Handed to driver": "تم تسليمه للطيار",
  Cancelled: "ملغي",
  "Not assigned": "بدون طيار",
  "Driver at the branch": "الطيار في الفرع",
  "Picked up": "استلمه الطيار",
  "At the customer": "عند العميل",
  "Placed {time}": "الطلب {time}",
  "Ready {time}": "جاهز {time}",
  "Arrives about {time}": "يصل حوالي {time}",
  "Collect {amount}": "تحصيل {amount}",
  "Pick order {ref}": "اختيار الطلب {ref}",
  "Start preparing": "بدء التحضير",
  "Mark ready": "أصبح جاهزًا",

  // From the customer's tracking page
  "Floor {v}": "الدور {v}",
  "Apt {v}": "شقة {v}",
  "Call on arrival": "اتصل عند الوصول",
  "Customer is coming": "العميل في الطريق للطيار",
  "The customer moved the drop-off point {distance} away.": "العميل غيّر مكان التسليم لمسافة {distance}.",
  "The customer sent a new drop-off point.": "العميل أرسل مكان تسليم جديد.",
  "Use new point": "اعتماد المكان الجديد",
  "Keep the old one": "الإبقاء على القديم",
  "Delivery PIN needed": "يحتاج رمز التوصيل",
  "Too many wrong PINs": "محاولات رمز خاطئة كثيرة",
  "PIN skipped": "تم تخطي الرمز",
  "Ask for a PIN": "طلب رمز توصيل",
  "Skip PIN": "تخطي الرمز",
  "Why skip the PIN": "سبب تخطي الرمز",
  "{n} m": "{n} متر",
  "{n} km": "{n} كم",

  // Drivers
  Available: "متاح",
  Reserved: "محجوز",
  "At pickup": "في الاستلام",
  "On a run": "في مشوار",
  "On break": "في استراحة",
  "Off shift": "خارج الوردية",
  "No recent location": "لا يوجد موقع حديث",
  "From another branch": "من فرع آخر",
  "No drivers work at this branch yet.": "لا يوجد طيارين في هذا الفرع بعد.",
  "Pick one or two orders, then a driver.": "اختر طلبًا أو طلبين، ثم اختر الطيار.",
  "Pick an order, then a driver.": "اختر طلبًا، ثم اختر الطيار.",
  "{n} orders picked. Choose a driver.": {
    one: "تم اختيار طلب واحد. اختر الطيار.",
    two: "تم اختيار طلبين. اختر الطيار.",
    few: "تم اختيار {n} طلبات. اختر الطيار.",
    other: "تم اختيار {n} طلب. اختر الطيار.",
  },
  "Assign {n} orders": { one: "إسناد الطلب", two: "إسناد الطلبين", few: "إسناد {n} طلبات", other: "إسناد {n} طلب" },
  "Start shift": "بدء الوردية",
  Break: "استراحة",
  "Back from break": "رجع من الاستراحة",
  "End shift": "إنهاء الوردية",

  // Protected drivers
  "Lending {driver} would leave their home branch with fewer drivers than it keeps in reserve.": "إعارة {driver} ستترك فرعه الأساسي بعدد طيارين أقل من الاحتياطي المطلوب.",
  "this driver": "هذا الطيار",
  "Why it's needed": "سبب الحاجة",
  "Assign anyway": "إسناد على أي حال",
  "A dispatch supervisor can override this with a reason.": "يمكن لمشرف التوزيع تجاوز هذا مع ذكر السبب.",
};
