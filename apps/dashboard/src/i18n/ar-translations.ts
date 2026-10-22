import type { Dictionary } from "./phrase";

/** Arabic for the Translations page and the notes that point to it. */
export const TRANSLATIONS: Dictionary = {
  Translations: "الترجمات",
  "Fill in translations": "أكمل الترجمات",
  "Names and descriptions written in only one language. Until they are filled, guests reading the other language see this text instead.":
    "أسماء وأوصاف مكتوبة بلغة واحدة فقط. إلى أن تُكمل، يرى الضيوف الذين يقرؤون باللغة الأخرى هذا النص بدلًا منها.",
  "Every dish, section and choice has its name in both English and Arabic.": "كل صنف وقسم واختيار له اسم بالعربي والإنجليزي.",
  "Nothing matches.": "لا توجد نتائج.",
  "What|text": "العنصر",
  Written: "المكتوب",
  Translation: "الترجمة",
  "Dish name": "اسم الصنف",
  "Choice group": "مجموعة اختيارات",
  "Back to catalog": "رجوع إلى المنيو الأساسي",
  "{filled} saved. {skipped} were already filled by someone else, so theirs was kept. Guests see the rest after each branch publishes.":
    "تم حفظ {filled}. {skipped} أكملها شخص آخر بالفعل، فبقيت ترجمته. يرى الضيوف الباقي بعد نشر كل فرع.",
  "Saved {n} translations. Guests see them after each branch publishes.": {
    one: "تم حفظ ترجمة واحدة. يراها الضيوف بعد نشر كل فرع.",
    two: "تم حفظ ترجمتين. يراهما الضيوف بعد نشر كل فرع.",
    few: "تم حفظ {n} ترجمات. يراها الضيوف بعد نشر كل فرع.",
    other: "تم حفظ {n} ترجمة. يراها الضيوف بعد نشر كل فرع.",
  },
  "Save {n} translations": { one: "حفظ ترجمة واحدة", two: "حفظ ترجمتين", few: "حفظ {n} ترجمات", other: "حفظ {n} ترجمة" },
  "{n} names or descriptions have no Arabic, so guests reading Arabic see the English.": {
    one: "اسم أو وصف واحد بدون عربي، فيراه الضيوف بالإنجليزي.",
    two: "اسمان أو وصفان بدون عربي، فيراهما الضيوف بالإنجليزي.",
    few: "{n} أسماء أو أوصاف بدون عربي، فيراها الضيوف بالإنجليزي.",
    other: "{n} اسمًا أو وصفًا بدون عربي، فيراها الضيوف بالإنجليزي.",
  },
  "{n} names or descriptions have no English, so guests reading English see the Arabic.": {
    one: "اسم أو وصف واحد بدون إنجليزي، فيراه الضيوف بالعربي.",
    two: "اسمان أو وصفان بدون إنجليزي، فيراهما الضيوف بالعربي.",
    few: "{n} أسماء أو أوصاف بدون إنجليزي، فيراها الضيوف بالعربي.",
    other: "{n} اسمًا أو وصفًا بدون إنجليزي، فيراها الضيوف بالعربي.",
  },
  "These texts could use more credits than one request may. Filter the list down, then try again.": "قد تستهلك هذه النصوص رصيدًا أكثر مما يسمح به طلب واحد. قلّل القائمة بالفلتر ثم حاول مرة أخرى.",
  "Only {left} left this month, and these texts could use up to {max}.": "المتبقي هذا الشهر {left} فقط، وقد تستهلك هذه النصوص حتى {max}.",
  "These texts were translated before. Using that result uses no credits.": "تُرجمت هذه النصوص من قبل. استخدام تلك النتيجة لا يستهلك أي رصيد.",
  "Claude writes a suggestion for each one. Nothing is saved until you check them and press Save. Usually up to {likely}, never more than {max}. {left} left this month.":
    "يكتب Claude اقتراحًا لكل نص. لا يُحفظ شيء حتى تراجعها وتضغط حفظ. عادةً حتى {likely}، ولا يزيد أبدًا عن {max}. المتبقي هذا الشهر {left}.",
  "Suggest translations": "اقترح الترجمات",
  "Paid from this month's AI credits. Up to {n} texts at a time.": "يُخصم من رصيد الذكاء الاصطناعي لهذا الشهر. حتى {n} نص في كل مرة.",
  "Suggest the first {n} with AI": "اقترح أول {n} بالذكاء الاصطناعي",
  "AI suggestion: check it": "اقتراح من الذكاء الاصطناعي: راجعه",
  "Suggest {n} translations?": { one: "اقتراح ترجمة واحدة؟", two: "اقتراح ترجمتين؟", few: "اقتراح {n} ترجمات؟", other: "اقتراح {n} ترجمة؟" },
  "Filled in {n} suggestions from an earlier request, no credits used. Check each one, change what's wrong, then save.": {
    one: "تمت إضافة اقتراح واحد من طلب سابق دون استهلاك رصيد. راجعه وعدّل الخطأ ثم احفظ.",
    two: "تمت إضافة اقتراحين من طلب سابق دون استهلاك رصيد. راجع كلًا منهما وعدّل الخطأ ثم احفظ.",
    few: "تمت إضافة {n} اقتراحات من طلب سابق دون استهلاك رصيد. راجع كل واحد وعدّل الخطأ ثم احفظ.",
    other: "تمت إضافة {n} اقتراحًا من طلب سابق دون استهلاك رصيد. راجع كل واحد وعدّل الخطأ ثم احفظ.",
  },
  "Claude suggested {n} translations for {cost}. Check each one, change what's wrong, then save.": {
    one: "اقترح Claude ترجمة واحدة مقابل {cost}. راجعها وعدّل الخطأ ثم احفظ.",
    two: "اقترح Claude ترجمتين مقابل {cost}. راجع كلًا منهما وعدّل الخطأ ثم احفظ.",
    few: "اقترح Claude {n} ترجمات مقابل {cost}. راجع كل واحدة وعدّل الخطأ ثم احفظ.",
    other: "اقترح Claude {n} ترجمة مقابل {cost}. راجع كل واحدة وعدّل الخطأ ثم احفظ.",
  },
  "Suggest {n} with AI": { one: "اقترح نصًا واحدًا بالذكاء الاصطناعي", two: "اقترح نصين بالذكاء الاصطناعي", few: "اقترح {n} نصوص بالذكاء الاصطناعي", other: "اقترح {n} نصًا بالذكاء الاصطناعي" },
};
