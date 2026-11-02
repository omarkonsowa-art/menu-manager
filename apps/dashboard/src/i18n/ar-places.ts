import type { Dictionary } from "./phrase";

/** Arabic for the Multi-brand QR codes page, and the server messages it can show. */
export const PLACES: Dictionary = {
  "Multi-brand QR codes": "أكواد QR لأكثر من براند",
  "Multi-brand code": "كود لأكثر من براند",
  "For a location where several of your brands share the space: one code opens a page where guests choose a brand by its logo, then that brand's menu for the branch there. Branch and table codes keep opening their own menu.":
    "لمكان فيه أكثر من براند من البراندات بتاعتك: كود واحد يفتح صفحة يختار منها الضيف البراند من اللوجو، وبعدها يفتح منيو فرع البراند ده في المكان. أكواد الفروع والترابيزات تفضل تفتح المنيو بتاعها زي ما هي.",
  "New multi-brand code": "كود جديد لأكثر من براند",
  "Edit multi-brand code": "تعديل الكود متعدد البراندات",
  "No multi-brand codes yet. They are optional: make one only for a location with more than one of your brands.":
    "مفيش أكواد متعددة البراندات لسه. هي اختيارية: اعمل كود بس لمكان فيه أكثر من براند من البراندات بتاعتك.",
  "Code made. Print it for that location; guests see each brand once its branch menu is published.": "تم عمل الكود. اطبعه للمكان ده؛ الضيوف هيشوفوا كل براند أول ما منيو فرعه يتنشر.",
  "Saved. The printed code stays the same.": "تم الحفظ. الكود المطبوع زي ما هو.",
  "Choose a branch for at least two brands.": "اختار فرع لبراندين على الأقل.",
  "For example, the location's name": "مثلاً اسم المكان",
  "For each brand at this location, choose its branch here. Leave out brands that aren't there.": "لكل براند موجود في المكان ده، اختار فرعه هنا. سيب البراندات اللي مش موجودة.",
  "Not at this location": "مش موجود في المكان ده",
  "Make code": "اعمل الكود",
  "menu not published yet": "المنيو لسه ما اتنشرش",
  "its branch QR code is switched off": "كود الفرع متقفل",
  "Guests don't see these yet: {list}.": "الضيوف لسه مش شايفين: {list}.",
  "Scanning this code says the menu isn't found until one of them is published.": "لما حد يعمل سكان للكود هيظهرله إن المنيو مش موجود لحد ما واحد منهم يتنشر.",
  "With only one brand to show, scanning opens its menu directly instead of the brand choice.": "بما إن فيه براند واحد بس ظاهر، السكان هيفتح المنيو بتاعه على طول من غير اختيار البراند.",
  "The others show as usual.": "الباقيين ظاهرين عادي.",
  // Server messages.
  "branchIds must list 2 to 12 branches": "لازم تختار من 2 لـ 12 فرع",
  "Pick one branch per brand": "اختار فرع واحد لكل براند",
  "Multi-brand QR code not found": "الكود متعدد البراندات مش موجود",
  "Nothing to change: send label, branchIds or active": "مفيش حاجة تتغير",
};
