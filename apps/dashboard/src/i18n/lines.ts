/**
 * Arabic for the lines the server writes in English: what changed since the live menu
 * (apps/api/src/approvals/changes.ts), catalog history (apps/api/src/routes/history.ts) and the
 * problems and warnings that stop or flag a publish (packages/core). Names inside a line stay as
 * they were written; only the words around them change. A line with no pattern here stays English.
 */

/** Keeps a name, number or price in its own direction, so "A → B" can't flip inside Arabic. */
const iso = (s: string) => `⁨${s}⁩`;

const AVAIL: Record<string, string> = { available: "متاح", "sold out": "نفد", hidden: "مخفي" };
const DENSITY: Record<string, string> = { compact: "مضغوط", balanced: "متوازن", spacious: "واسع" };

/** A price as the server writes it: 270, 270.50, "no price", "none", "master" or "master (270)". */
function price(p: string): string {
  if (p === "no price") return "بدون سعر";
  if (p === "none") return "لا يوجد";
  if (p === "master") return "سعر المنيو الأساسي";
  const m = /^master \((.+)\)$/.exec(p);
  if (m) return `سعر المنيو الأساسي (${price(m[1]!)})`;
  return iso(p);
}
const change = (a: string, b: string, f: (x: string) => string = price) => `${f(a)} ← ${f(b)}`;
const promo = (label: string) => {
  let m = /^(.+)% off$/.exec(label);
  if (m) return `خصم ${iso(m[1]!)}%`;
  if ((m = /^fixed price (.+)$/.exec(label))) return `سعر ثابت ${price(m[1]!)}`;
  if ((m = /^(.+) off$/.exec(label))) return `خصم ${price(m[1]!)}`;
  return label;
};

type Rule = [RegExp, (...m: string[]) => string];

/** What follows "Dish: " or "Dish, Option: " in a line about one dish. */
const REST: Rule[] = [
  [/^added to the menu at (.+)$/, (p) => `أُضيف إلى المنيو بسعر ${price(p)}`],
  [/^removed from the menu$/, () => "حُذف من المنيو"],
  [/^added$/, () => "أُضيف"],
  [/^master price (.+) → (.+)$/, (a, b) => `السعر الأساسي ${change(a, b)}`],
  [/^branch price (.+) → (.+)$/, (a, b) => `سعر الفرع: ${change(a, b)}`],
  [/^price (.+) → (.+)$/, (a, b) => `السعر ${change(a, b)}`],
  [/^option prices changed$/, () => "تغيّرت أسعار الاختيارات"],
  [/^name, description, image or options changed$/, () => "تغيّر الاسم أو الوصف أو الصورة أو الاختيارات"],
  [/^description, photo or options changed$/, () => "تغيّر الوصف أو الصورة أو الاختيارات"],
  [/^badges or dietary tags changed$/, () => "تغيّرت الشارات أو العلامات الغذائية"],
  [/^hours set or changed$/, () => "تم تحديد المواعيد أو تغييرها"],
  [/^hours removed, now always on$/, () => "أُزيلت المواعيد، متاح طوال الوقت الآن"],
  [/^(available|sold out|hidden) → (available|sold out|hidden)$/, (a, b) => change(a, b, (x) => AVAIL[x]!)],
  [/^(.+) offer price (.+) → (.+)$/, (o, a, b) => `سعر عرض ${iso(o)} ${change(a, b)}`],
  // Offer warnings
  [/^the offer price isn't below the current price, so it isn't shown$/, () => "سعر العرض ليس أقل من السعر الحالي، فلن يظهر"],
  [/^the offer would make it free, which this promotion doesn't allow$/, () => "العرض سيجعله مجانيًا، وهذا العرض لا يسمح بذلك"],
  [/^no dish on this branch's menu gets a lower price from it$/, () => "لا يوجد صنف في منيو هذا الفرع يحصل منه على سعر أقل"],
  // Option groups
  [/^minimum and maximum must be whole numbers, 0 or more$/, () => "الحد الأدنى والأقصى يجب أن يكونا عددين صحيحين، 0 أو أكثر"],
  [/^the maximum must be at least 1$/, () => "الحد الأقصى يجب أن يكون 1 على الأقل"],
  [/^the minimum \((\d+)\) is more than the maximum \((\d+)\)$/, (a, b) => `الحد الأدنى (${a}) أكبر من الحد الأقصى (${b})`],
  [/^guests must choose (\d+), but only (\d+) options? (?:is|are) offered$/, (a, b) => `على الضيف اختيار ${a}، لكن المتاح ${b} فقط`],
  // Schedules
  [/^Start "(.*)" must look like 2026-10-01T09:00$/, (v) => `البداية "${iso(v)}" يجب أن تكون بالشكل 2026-10-01T09:00`],
  [/^End "(.*)" must look like 2026-10-31T23:00$/, (v) => `النهاية "${iso(v)}" يجب أن تكون بالشكل 2026-10-31T23:00`],
  [/^The end must be after the start$/, () => "يجب أن تكون النهاية بعد البداية"],
  [/^Each weekly window needs days from 0 \(Sunday\) to 6 \(Saturday\)$/, () => "كل فترة أسبوعية تحتاج أيامًا من 0 (الأحد) إلى 6 (السبت)"],
  [/^Start time "(.*)" must look like 08:00$/, (v) => `وقت البداية "${iso(v)}" يجب أن يكون بالشكل 08:00`],
  [/^End time "(.*)" must look like 12:00$/, (v) => `وقت النهاية "${iso(v)}" يجب أن يكون بالشكل 12:00`],
  [/^Window (.+)–(.+) is empty\. Use 00:00–24:00 for the whole day$/, (a, b) => `الفترة ${iso(`${a}–${b}`)} فارغة. استخدم ${iso("00:00–24:00")} لليوم كله`],
  // Promotions
  [/^Priority must be a whole number$/, () => "الأولوية يجب أن تكون عددًا صحيحًا"],
  [/^A percentage must be more than 0 and at most 100$/, () => "النسبة يجب أن تكون أكبر من 0 وحتى 100"],
  [/^The amount must be a whole number of piastres$/, () => "المبلغ يجب أن يكون عددًا صحيحًا من القروش"],
  [/^The amount off must be more than 0$/, () => "مبلغ الخصم يجب أن يكون أكبر من 0"],
];

/** Whole lines. */
const LINES: Rule[] = [
  // Problems about one named thing (first, so "Menu "X": …" never reads as a menu change)
  [/^Menu "(.+?)": (.+)$/, (a, rest) => `منيو "${iso(a)}": ${restOf(rest) ?? rest}`],
  [/^Dish "(.+?)": (.+)$/, (a, rest) => `صنف "${iso(a)}": ${restOf(rest) ?? rest}`],
  [/^Promotion "(.+?)": (.+)$/, (a, rest) => `عرض "${iso(a)}": ${restOf(rest) ?? rest}`],
  [/^Branch prices set for the first publication$/, () => "تم تحديد أسعار الفرع لأول نشر"],
  [/^Master prices published to this branch for the first time$/, () => "نُشرت أسعار المنيو الأساسي في هذا الفرع لأول مرة"],
  [/^(\d+) dishes in (\d+) sections$/, (a, b) => `${a} صنف في ${b} قسم`],
  [/^Renamed: (.+) → (.+)$/, (a, b) => `إعادة تسمية: ${change(a, b, iso)}`],
  [/^Section renamed: (.+) → (.+)$/, (a, b) => `إعادة تسمية قسم: ${change(a, b, iso)}`],
  [/^Section added: (.+)$/, (a) => `قسم جديد: ${iso(a)}`],
  [/^Section (.+): dishes or order changed$/, (a) => `قسم ${iso(a)}: تغيّرت الأصناف أو ترتيبها`],
  [/^Sections added, removed or reordered$/, () => "أقسام أُضيفت أو حُذفت أو أُعيد ترتيبها"],
  [/^Sections reordered$/, () => "أُعيد ترتيب الأقسام"],
  [/^Brand details changed$/, () => "تغيّرت بيانات البراند"],
  [/^Branch details changed$/, () => "تغيّرت بيانات الفرع"],
  [/^Menu (.+) added as the fallback$/, (a) => `أُضيف منيو ${iso(a)} كمنيو احتياطي`],
  [/^Menu (.+) added$/, (a) => `أُضيف منيو ${iso(a)}`],
  [/^Menu (.+): schedule, priority or sections changed$/, (a) => `منيو ${iso(a)}: تغيّرت المواعيد أو الأولوية أو الأقسام`],
  [/^Menu (.+) removed$/, (a) => `حُذف منيو ${iso(a)}`],
  [/^Promotion (.+) (changed|added): (.+), priority (-?\d+)$/, (a, how, label, n) => `${how === "added" ? "أُضيف" : "تغيّر"} عرض ${iso(a)}: ${promo(label)}، الأولوية ${n}`],
  [/^Promotion (.+) may make dishes free$/, (a) => `عرض ${iso(a)} قد يجعل أصنافًا مجانية`],
  [/^Promotion (.+) ended$/, (a) => `انتهى عرض ${iso(a)}`],
  // Design
  [/^Design set: template (.+)$/, (a) => `تم تحديد التصميم: قالب ${iso(a)}`],
  [/^Layout changed: template (.+) → (.+)$/, (a, b) => `تغيّر التخطيط: القالب ${change(a, b, iso)}`],
  [/^Layout changed$/, () => "تغيّر التخطيط"],
  [/^Colors changed$/, () => "تغيّرت الألوان"],
  [/^Fonts changed: (.+?)(?: \(Arabic (.+)\))?, size ×(.+)$/, (en, ar, size) => `تغيّرت الخطوط: ${iso(en)}${ar ? ` (العربية ${iso(ar)})` : ""}، الحجم ×${size}`],
  [/^Heading size or line height changed$/, () => "تغيّر حجم العناوين أو المسافة بين السطور"],
  [/^Menu density: (\w+)$/, (a) => `كثافة المنيو: ${DENSITY[a] ?? a}`],
  [/^Dish, section bar or sold-out styles changed$/, () => "تغيّرت أنماط الأصناف أو شريط الأقسام أو «نفد»"],
  [/^Shapes, shadows or background changed$/, () => "تغيّرت الأشكال أو الظلال أو الخلفية"],
  [/^Logo changed$/, () => "تغيّر الشعار"],
  [/^Logo removed$/, () => "أُزيل الشعار"],
  [/^Dark logo changed$/, () => "تغيّر الشعار الداكن"],
  [/^Dark logo removed$/, () => "أُزيل الشعار الداكن"],
  [/^Icon changed$/, () => "تغيّرت الأيقونة"],
  [/^Icon removed$/, () => "أُزيلت الأيقونة"],
  [/^Logo size or position changed$/, () => "تغيّر حجم الشعار أو مكانه"],
  [/^Branch name size changed$/, () => "تغيّر حجم اسم الفرع"],
  [/^Section covers changed$/, () => "تغيّرت أغلفة الأقسام"],
  [/^Social links changed$/, () => "تغيّرت روابط التواصل الاجتماعي"],
  [/^Order or look of the contact links changed$/, () => "تغيّر ترتيب روابط التواصل أو شكلها"],
  [/^Menu footer changed$/, () => "تغيّر تذييل المنيو"],
  [/^Menu language set to Arabic$/, () => "لغة المنيو أصبحت العربية"],
  [/^Menu language set to English$/, () => "لغة المنيو أصبحت الإنجليزية"],
  [/^Menu language follows the phone$/, () => "لغة المنيو تتبع لغة الموبايل"],
  // Scheduled designs
  [/^Kept the design published since on (.+)\.$/, (b) => `احتفظ بالتصميم المنشور بعدها: ${b.split(", ").map(iso).join("، ")}.`],
  [/^Its end time passed before it could go live\.$/, () => "عدّى وقت النهاية قبل ما يبدأ."],
  [/^Cancelled before it started\.$/, () => "اتلغى قبل ما يبدأ."],
  [/^Guest features: (.+)$/, (a) => `مزايا الضيوف: ${a.split(", ").map((f) => f.replace(/^(.+) (on|off)$/, (_, name: string, on: string) => `${FEATURES[name] ?? name} ${on === "on" ? "مفعّل" : "متوقف"}`)).join("، ")}`],
  [/^Banner added: (.+)$/, (a) => `أُضيف بانر: ${iso(a)}`],
  [/^Banner changed: (.+)$/, (a) => `تغيّر بانر: ${iso(a)}`],
  [/^Banner removed: (.+)$/, (a) => `حُذف بانر: ${iso(a)}`],
  // Problems that stop a publish
  [/^The branch timezone "(.+)" isn't a known timezone$/, (a) => `المنطقة الزمنية للفرع "${iso(a)}" غير معروفة`],
  [
    /^This branch has scheduled menus but no fallback menu\. Mark one menu as the fallback so guests always see something\.$/,
    () => "هذا الفرع له منيوهات مجدولة بدون منيو احتياطي. اجعل أحد المنيوهات احتياطيًا حتى يرى الضيوف شيئًا دائمًا.",
  ],
  [
    /^"(.+)" and "(.+)" have the same priority, can run at the same time and change the same prices\. Give one a higher priority\.$/,
    (a, b) => `"${iso(a)}" و"${iso(b)}" لهما نفس الأولوية، ويمكن أن يعملا في نفس الوقت ويغيّرا نفس الأسعار. اجعل أولوية أحدهما أعلى.`,
  ],
  // Undoing an import
  [
    /^These dishes were edited after the import, so it can't be undone without losing that work: (.+)\.$/,
    (a) => `عُدّلت هذه الأصناف بعد الاستيراد، فلا يمكن التراجع عنه دون ضياع هذا التعديل: ${iso(a)}.`,
  ],
  [
    /^These sections were changed after the import, so it can't be undone without losing that work: (.+)\.$/,
    (a) => `تغيّرت هذه الأقسام بعد الاستيراد، فلا يمكن التراجع عنه دون ضياع هذا التعديل: ${iso(a)}.`,
  ],
  [/^A later import changed this catalog\. Undo that one first\.$/, () => "استيراد لاحق غيّر هذا المنيو. تراجع عنه أولًا."],
  [/^This import was already undone$/, () => "تم التراجع عن هذا الاستيراد بالفعل"],
  [
    /^Section "(.+)" places a dish that no longer exists \((.+)\)\. Remove it from the section, or restore the dish, before publishing\.$/,
    (a, id) => `قسم "${iso(a)}" يحتوي على صنف لم يعد موجودًا (${iso(id)}). احذفه من القسم أو استعد الصنف قبل النشر.`,
  ],
];

const run = (rules: Rule[], s: string) => {
  for (const [re, f] of rules) {
    const m = re.exec(s);
    if (m) return f(...m.slice(1));
  }
  return null;
};

/** The Arabic for what follows a dish name ("branch price 299 → 310"), or null. */
export const restOf = (rest: string) => run(REST, rest);

/** The Arabic for a whole server line, or null when it has no pattern here. */
export function arLine(text: string): string | null {
  const whole = run(LINES, text) ?? run(REST, text);
  if (whole != null) return whole;
  // "Dish: what changed", "Dish, Option: what changed", or "Dish, Sizes: problem": try each ": ".
  for (let at = text.indexOf(": "); at > 0; at = text.indexOf(": ", at + 2)) {
    const rest = restOf(text.slice(at + 2));
    if (rest != null) return `${iso(text.slice(0, at))}: ${rest}`;
  }
  return null;
}

const FEATURES: Record<string, string> = { search: "البحث", "My Order": "طلبي", favorites: "المفضلة", "diet filters": "فلاتر النظام الغذائي", "language switch": "تبديل اللغة" };
