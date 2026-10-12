import type { Dictionary } from "./phrase";

/** Menu Design, Publish tab: branch status, the publish confirmation and design history. */
export const DESIGN_HISTORY: Dictionary = {
  "Design history": "سجل التصميمات",
  "Every published design is kept as a version. Restoring one makes it your draft; guests keep the live design until you publish.":
    "كل تصميم يتنشر بيتحفظ كإصدار. لما تسترجع إصدار بيبقى هو المسودة، والضيوف يفضلوا شايفين التصميم المنشور لحد ما تنشر.",
  "No design has been published yet.": "لم يُنشر أي تصميم بعد.",
  "and {n} more changes": { one: "وتغيير آخر", two: "وتغييران آخران", few: "و{n} تغييرات أخرى", other: "و{n} تغييرًا آخر" },
  "Restore v{version} as the draft?": "استرجاع الإصدار {version} كمسودة؟",
  "Your draft becomes design v{version}. Guests keep seeing the live design until you publish. You can undo this.":
    "المسودة هتبقى تصميم الإصدار {version}. الضيوف يفضلوا شايفين التصميم المنشور لحد ما تنشر. تقدر تتراجع عن ده.",
  "Restore as draft": "استرجاع كمسودة",
  "Previewing published design v{version}. Nothing is applied.": "معاينة التصميم المنشور الإصدار {version}. لم يُطبَّق أي شيء.",
  "Last published": "آخر نشر",
  "Earlier design": "تصميم سابق",
  "Menu not published yet": "المنيو لم يُنشر بعد",
  "New changes to publish": "تغييرات جديدة للنشر",
  "Latest v{version}": "الأحدث: الإصدار {version}",
  "{n} of {total} branches selected": { zero: "لم يُختر أي فرع من {total}", one: "تم اختيار فرع واحد من {total}", two: "تم اختيار فرعين من {total}", few: "تم اختيار {n} فروع من {total}", other: "تم اختيار {n} فرعًا من {total}" },
  Version: "الإصدار",
  "(live now, nothing new to publish)": "(منشور الآن، لا جديد للنشر)",
  "(live now: v{version})": "(المنشور الآن: الإصدار {version})",
  "(the first published design)": "(أول تصميم يُنشر)",
  "Publish to": "النشر في",
  "No menu items, prices or availability changes will be published.": "لن يُنشر أي تغيير في الأصناف أو الأسعار أو التوفر.",
};
