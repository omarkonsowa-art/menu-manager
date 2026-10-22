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
};
