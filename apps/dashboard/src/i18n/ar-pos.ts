import type { Dictionary } from "./phrase";

/** Arabic for importing from and exporting to a POS (Deyafa), on the Import page. */
export const POS: Dictionary = {
  "Menu file (.xlsx, a Deyafa .xls, PDF, or a photo)": "ملف المنيو (‎.xlsx، أو ملف ‎.xls من ضيافة، أو PDF، أو صورة)",
  "Spreadsheet (.xlsx, or a Deyafa .xls)": "شيت إكسل (‎.xlsx، أو ملف ‎.xls من ضيافة)",
  "Deyafa imported: {created} new dishes, {linked} dishes and options linked, {prices} master price changes, {branch} branch prices, {channel} Talabat and Breadfast prices, {groups} choices added. Changes are in the draft.":
    "تم الاستيراد من ضيافة: إضافة {created} صنف جديد، وربط {linked} صنف واختيار، و{prices} تغيير في السعر الأساسي، و{branch} سعر خاص بالفروع، و{channel} سعر لطلبات وبريد فاست، وإضافة {groups} مجموعة اختيارات. التغييرات في المسودة.",
  "Deyafa menu file": "ملف منيو ضيافة",
  "Prices in this file replace the dish prices: each dish gets the price most branches charge, and branches that charge differently get their own branch price. Talabat and Breadfast prices are kept for exporting back to Deyafa; guests always see the dine-in price.":
    "الأسعار في هذا الملف تحل محل أسعار الأصناف: كل صنف يأخذ السعر الذي تبيع به أغلب الفروع، والفروع التي تبيع بسعر مختلف يكون لها سعر خاص بالفرع. أسعار طلبات وبريد فاست تُحفظ لتصديرها إلى ضيافة مرة أخرى؛ الضيوف يرون دائمًا سعر الصالة.",
  "Price lists": "قوائم الأسعار",
  "Say which branch and channel each Deyafa price list is for. Lists for other brands' branches are used when importing for that brand.":
    "حدد الفرع والقناة لكل قائمة أسعار في ضيافة. القوائم الخاصة بفروع براندات أخرى تُستخدم عند الاستيراد لذلك البراند.",
  "Deyafa price list": "قائمة أسعار ضيافة",
  "{n} other price lists (other brands, or not used)": {
    one: "قائمة أسعار أخرى واحدة (براندات أخرى، أو غير مستخدمة)",
    two: "قائمتا أسعار أخريان (براندات أخرى، أو غير مستخدمة)",
    few: "{n} قوائم أسعار أخرى (براندات أخرى، أو غير مستخدمة)",
    other: "{n} قائمة أسعار أخرى (براندات أخرى، أو غير مستخدمة)",
  },
  Channel: "القناة",
  "Not used": "غير مستخدمة",
  "Dine-in (guest menu)": "الصالة (منيو الضيوف)",
  Talabat: "طلبات",
  Breadfast: "بريد فاست",
  Careem: "كريم",
  Mrsool: "مرسول",
  "POS items for this brand": "صنف في نظام الكاشير لهذا البراند",
  matched: "مطابق",
  "to check": "للمراجعة",
  "not on our menu": "غير موجود في المنيو",
  "No price list is assigned to this brand's branches yet, so no prices will change.": "لم تُحدد أي قائمة أسعار لفروع هذا البراند بعد، لذلك لن تتغير أي أسعار.",
  "Check {n} similar names": {
    one: "راجع اسمًا واحدًا متشابهًا",
    two: "راجع اسمين متشابهين",
    few: "راجع {n} أسماء متشابهة",
    other: "راجع {n} اسمًا متشابهًا",
  },
  "These look like the same dish with a different spelling. Untick any that aren't.": "تبدو هذه نفس الأصناف بكتابة مختلفة. ألغِ التحديد عن أي صنف ليس كذلك.",
  "{n} POS items aren't on our menu yet": {
    one: "صنف واحد في نظام الكاشير غير موجود في المنيو بعد",
    two: "صنفان في نظام الكاشير غير موجودين في المنيو بعد",
    few: "{n} أصناف في نظام الكاشير غير موجودة في المنيو بعد",
    other: "{n} صنفًا في نظام الكاشير غير موجود في المنيو بعد",
  },
  "New dishes are added with their section, names, prices and choices, and switched on at the branches that sell them. If one is a dish we have under another name, pick it instead; pick \"Not on our menu\" to leave it out.":
    "تُضاف الأصناف الجديدة بقسمها وأسمائها وأسعارها واختياراتها، وتُفعَّل في الفروع التي تبيعها. إذا كان أحدها صنفًا موجودًا عندنا باسم آخر، اختره بدلًا من ذلك؛ واختر \"غير موجود في المنيو\" لاستبعاده.",
  "Add as a new dish": "إضافة كصنف جديد",
  "new dishes": "أصناف جديدة",
  new: "جديد",
  "Not on our menu": "غير موجود في المنيو",
  "Closest names": "أقرب الأسماء",
  "All dishes": "كل الأصناف",
  Dish: "الصنف",
  "Choices to add": "اختيارات للإضافة",
  "The POS offers these choices with dishes that have none here yet. Their names are in Arabic only; add English names in the catalog.":
    "نظام الكاشير يعرض هذه الاختيارات مع أصناف ليس لها اختيارات هنا بعد. أسماؤها بالعربية فقط؛ أضف الأسماء الإنجليزية في المنيو الأساسي.",
  "{n} items matched by name or by their POS code": {
    one: "صنف واحد مطابق بالاسم أو بكوده في نظام الكاشير",
    two: "صنفان مطابقان بالاسم أو بكودهما في نظام الكاشير",
    few: "{n} أصناف مطابقة بالاسم أو بكودها في نظام الكاشير",
    other: "{n} صنفًا مطابقًا بالاسم أو بكوده في نظام الكاشير",
  },
  "{n} of our dishes aren't in the file": {
    one: "صنف واحد من أصنافنا غير موجود في الملف",
    two: "صنفان من أصنافنا غير موجودين في الملف",
    few: "{n} أصناف من أصنافنا غير موجودة في الملف",
    other: "{n} صنفًا من أصنافنا غير موجود في الملف",
  },
  "Their prices stay as they are.": "تبقى أسعارها كما هي.",
  "Someone who can edit the catalog, master prices and branch prices must accept this import.": "يجب أن يقبل هذا الاستيراد شخص يمكنه تعديل المنيو الأساسي والأسعار الأساسية وأسعار الفروع.",
  "Export to Deyafa": "التصدير إلى ضيافة",
  "Downloads the last Deyafa file you imported with the current dish, branch, Talabat and Breadfast prices written in. Everything else in the file stays exactly as Deyafa made it, so it can be loaded straight back into the POS. Prices are taken from the catalog, including changes not published yet.":
    "ينزّل آخر ملف ضيافة قمت باستيراده بعد كتابة أسعار الأصناف والفروع وطلبات وبريد فاست الحالية فيه. كل شيء آخر في الملف يبقى كما صنعته ضيافة تمامًا، فيمكن تحميله مباشرة في نظام الكاشير. الأسعار مأخوذة من المنيو الأساسي، بما فيها التغييرات التي لم تُنشر بعد.",
  "Download Deyafa file": "تنزيل ملف ضيافة",
  "Delivery prices": "أسعار التوصيل",
  "Talabat, Breadfast and other delivery app prices for each branch. Guests never see them: they go to Deyafa with the export on the Export page.":
    "أسعار طلبات وبريد فاست وتطبيقات التوصيل الأخرى لكل فرع. الضيوف لا يرونها أبدًا: تذهب إلى ضيافة مع التصدير من صفحة التصدير.",
  "This brand has no branches yet.": "لا توجد فروع لهذا البراند بعد.",
  "the delivery prices": "أسعار التوصيل",
  "No dishes on this branch's menu yet.": "لا توجد أصناف في منيو هذا الفرع بعد.",
  "Dine-in": "الصالة",
  "Prices must be amounts like 85 or 85.50.": "يجب أن تكون الأسعار مبالغ مثل 85 أو 85.50.",
  "Saved {n} delivery prices.": {
    one: "تم حفظ سعر توصيل واحد.",
    two: "تم حفظ سعرَي توصيل.",
    few: "تم حفظ {n} أسعار توصيل.",
    other: "تم حفظ {n} سعر توصيل.",
  },
  "Import from": "الاستيراد من",
  "Excel sheet (.xlsx)": "ملف إكسل (.xlsx)",
  "Deyafa POS (.xls)": "نظام ضيافة (.xls)",
  "PDF or photos of the printed menu": "ملف PDF أو صور المنيو المطبوع",
  "PDF or photos (not switched on yet)": "ملف PDF أو صور (غير مفعّل بعد)",
  "Foodics POS (.csv)": "نظام فودكس (.csv)",
  "Foodics exports the menu as several files. Add the ones you have; only the products file is needed.":
    "فودكس يصدّر المنيو في عدة ملفات. أضف ما لديك منها؛ ملف الأصناف وحده هو المطلوب.",
  Products: "الأصناف",
  Categories: "الأقسام",
  Modifiers: "الإضافات",
  "Modifier options": "اختيارات الإضافات",
  "Product modifiers": "إضافات الأصناف",
  "Required: it holds the prices.": "مطلوب: فيه الأسعار.",
  "Gives the sections their names.": "يعطي الأقسام أسماءها.",
  "The choice groups.": "مجموعات الاختيارات.",
  "The choices and their prices.": "الاختيارات وأسعارها.",
  "Which choices each dish offers, and how many to pick.": "الاختيارات التي يقدمها كل صنف، وكم يختار الضيف منها.",
  'The products price is every branch\'s price, and products ending in "- Breadfast" are the Breadfast price of the same dish. Choices Foodics repeats ("1st Sandwich", "2nd Sandwich"…) are offered for merging. You\'ll review everything before anything changes.':
    "سعر الأصناف هو سعر كل الفروع، والأصناف التي تنتهي بـ \"- Breadfast\" هي سعر بريد فاست لنفس الصنف. الاختيارات التي يكررها فودكس (\"1st Sandwich\"، \"2nd Sandwich\"…) تُعرض عليك لدمجها. ستراجع كل شيء قبل أن يتغير أي شيء.",
  "Repeated choices": "اختيارات مكررة",
  "The POS repeats these choices under several names. Merged, each dish offers them once and guests pick as many as all the copies together. Exporting writes the merged price to every copy.":
    "نظام الكاشير يكرر هذه الاختيارات بأكثر من اسم. بعد الدمج يعرضها كل صنف مرة واحدة ويختار الضيف منها بعدد كل النسخ معًا. التصدير يكتب السعر بعد الدمج في كل نسخة.",
  "Some copies have different prices. Pick the price each choice keeps:": "بعض النسخ بأسعار مختلفة. اختر السعر الذي يبقى لكل اختيار:",
  "Foodics offers these choices with dishes that have none here yet. They come with their English and Arabic names, prices and how many to pick.":
    "فودكس يعرض هذه الاختيارات مع أصناف ليس لها اختيارات هنا بعد. تأتي بأسمائها بالعربية والإنجليزية وأسعارها وعدد ما يُختار منها.",
  "Merge {n} copies into one: {name}": {
    one: "دمج نسخة واحدة في واحد: {name}",
    two: "دمج النسختين في واحد: {name}",
    few: "دمج {n} نسخ في واحد: {name}",
    other: "دمج {n} نسخة في واحد: {name}",
  },
  "{n} choices each": {
    one: "اختيار واحد في كل نسخة",
    two: "اختياران في كل نسخة",
    few: "{n} اختيارات في كل نسخة",
    other: "{n} اختيارًا في كل نسخة",
  },
  "{n} copies": {
    one: "نسخة واحدة",
    two: "نسختان",
    few: "{n} نسخ",
    other: "{n} نسخة",
  },
  "pick {n}": {
    one: "يختار واحدًا",
    two: "يختار اثنين",
    few: "يختار {n}",
    other: "يختار {n}",
  },
  "Downloads the last Foodics files you imported with the current prices written in: dish and Breadfast prices in the products file, choice prices in the modifier options file (merged choices write their price to every copy). Everything else stays exactly as Foodics made it, so the files can be imported straight back into Foodics. Prices are taken from the catalog, including changes not published yet.":
    "ينزّل آخر ملفات فودكس قمت باستيرادها بعد كتابة الأسعار الحالية فيها: أسعار الأصناف وبريد فاست في ملف الأصناف، وأسعار الاختيارات في ملف اختيارات الإضافات (الاختيارات المدمجة تكتب سعرها في كل نسخة). باقي الملفات يبقى كما صنعه فودكس تمامًا، فيمكن استيرادها في فودكس مباشرة. الأسعار مأخوذة من المنيو الأساسي، بما فيها التغييرات التي لم تُنشر بعد.",
  "Download products file": "تنزيل ملف الأصناف",
  "Download modifier options file": "تنزيل ملف اختيارات الإضافات",
  "Foodics imported: {created} new dishes, {linked} dishes and options linked, {prices} master price changes, {branch} branch prices, {channel} Talabat and Breadfast prices, {groups} choices added. Changes are in the draft.":
    "تم الاستيراد من فودكس: إضافة {created} صنف جديد، وربط {linked} صنف واختيار، و{prices} تغيير في السعر الأساسي، و{branch} سعر خاص بالفروع، و{channel} سعر لطلبات وبريد فاست، وإضافة {groups} مجموعة اختيارات. التغييرات في المسودة.",
  "Foodics products file": "ملف أصناف فودكس",
  "Foodics price": "سعر فودكس",
  "The price in this file becomes the dish price at every branch, and branch prices that were the same are cleared. Breadfast prices are kept for exporting back to Foodics; guests always see the dine-in price.":
    "السعر في هذا الملف يصبح سعر الصنف في كل الفروع، وتُحذف أسعار الفروع التي كانت بنفس القيمة. أسعار بريد فاست تُحفظ لتصديرها إلى فودكس مرة أخرى؛ الضيوف يرون دائمًا سعر الصالة.",
  'Foodics exports one price for all branches, and products ending in "- Breadfast" as the Breadfast price of the same dish.':
    "فودكس يصدّر سعرًا واحدًا لكل الفروع، والأصناف التي تنتهي بـ \"- Breadfast\" كسعر بريد فاست لنفس الصنف.",
  "Excel sheet": "ملف إكسل",
  "Deyafa menu export": "ملف المنيو المصدَّر من ضيافة",
  "PDF or photo": "ملف PDF أو صورة",
  "Notes for Claude (optional)": "ملاحظات لـ Claude (اختياري)",
  "For example: prices are in EGP, the second column is the family size, ignore the drinks page.": "مثال: الأسعار بالجنيه المصري، العمود الثاني هو الحجم العائلي، تجاهل صفحة المشروبات.",
  "Download the blank template": "تنزيل النموذج الفارغ",
  "The menu export from Deyafa, as it comes. You'll match its price lists to your branches, then review the dishes before anything changes.":
    "ملف المنيو المصدَّر من ضيافة كما هو. ستربط قوائم أسعاره بفروعك، ثم تراجع الأصناف قبل أن يتغير أي شيء.",
  Export: "تصدير",
  "Export to": "التصدير إلى",
  "Download the menu of {brand} as a file. Prices come from the catalog, including changes not published yet.":
    "نزّل منيو {brand} كملف. الأسعار مأخوذة من المنيو الأساسي، بما فيها التغييرات التي لم تُنشر بعد.",
  "Every dish of the master catalog with its sections, descriptions, master price and options, in the same columns as the import template. Edit it and import it back on the Import page.":
    "كل أصناف المنيو الأساسي بأقسامها ووصفها وسعرها الأساسي واختياراتها، بنفس أعمدة نموذج الاستيراد. عدّله ثم استورده مرة أخرى من صفحة الاستيراد.",
  "Download Excel sheet": "تنزيل ملف الإكسل",
};
