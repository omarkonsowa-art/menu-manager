/**
 * Matching POS item names to catalog dishes. POS names are short, typed at the till ("طبق ريش ضاني",
 * "شوربه خضار"), while menu names are written for guests ("ريش ضاني", "شوربة خضار"), so names are
 * compared after folding Arabic spelling variants and dropping filler words.
 */

/** Folds alef/hamza forms, taa marbuta, alef maqsura, diacritics, tatweel and Arabic digits. */
export function normalizeArabic(s: string): string {
  return s
    .replace(/[ً-ْٰـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Words that say how a dish is served rather than what it is. */
const FILLER = new Set(["طبق", "وجبه", "صنف", "مع", "علي", "في", "من"]);
/** Same word, spelled differently at the till. */
const SAME: Record<string, string> = { اسبيشيال: "سبيشيال", اسبشيال: "سبيشيال" };

/** minLength 1 keeps one-letter words, which tell branches like "فرع أ" and "فرع ب" apart. */
export function nameTokens(s: string, minLength = 2): Set<string> {
  const out = new Set<string>();
  for (let w of normalizeArabic(s).replace(/[-–—(),./\\+&]/g, " ").split(" ")) {
    // Leading "and"/"the"/"with the" are part of the word in Arabic.
    w = w.replace(/^(وال|بال|لل|ال|و|ب)(?=\S{3,})/, "");
    w = SAME[w] ?? w;
    if (w.length >= minLength && !FILLER.has(w)) out.add(w);
  }
  return out;
}

/** 0..1: shared words over the longer name's words. */
export function nameScore(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / Math.max(a.size, b.size);
}
