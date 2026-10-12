import type { Dictionary } from "./phrase";

/** Menu Design, Publish tab: design history. */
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
};
