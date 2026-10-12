/** An Arabic phrase: plain text, or forms by count (Arabic has zero, one, two, few, many and other). */
export type Phrase = string | ({ other: string } & Partial<Record<"zero" | "one" | "two" | "few" | "many", string>>);
export type Dictionary = Record<string, Phrase>;
