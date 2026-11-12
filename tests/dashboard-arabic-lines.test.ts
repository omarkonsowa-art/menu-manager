import { describe, expect, it } from "vitest";
import { arLine } from "../apps/dashboard/src/i18n/lines";

/**
 * The lines the server writes in English (changes, catalog history, publish problems and offer
 * warnings) read in Arabic in the Arabic dashboard. One sample of each kind the server writes.
 */
const SAMPLES = [
  "These dishes were edited after the import, so it can't be undone without losing that work: Lamb Chops.",
  "These sections were changed after the import, so it can't be undone without losing that work: Grills, Sides.",
  "A later import changed this catalog. Undo that one first.",
  "Lamb Chops: added to the menu at 270",
  "Lamb Chops: removed from the menu",
  "Lamb Chops: master price 270 → 299.50",
  "Lamb Chops, Large: master price 300 → 320",
  "Lamb Chops: branch price master (270) → 310",
  "Lamb Chops, Large: branch price 320 → master",
  "Lamb Chops: name, description, image or options changed",
  "Lamb Chops: badges or dietary tags changed",
  "Lamb Chops: hours set or changed",
  "Lamb Chops: hours removed, now always on",
  "Lamb Chops: available → sold out",
  "Lamb Chops, Large: sold out → hidden",
  "Lamb Chops: Summer offer price none → 250",
  "Branch prices set for the first publication",
  "Master prices published to this branch for the first time",
  "Section renamed: Grills → Charcoal grills",
  "Section Grills: dishes or order changed",
  "Sections added, removed or reordered",
  "Brand details changed",
  "Branch details changed",
  "Menu Breakfast added as the fallback",
  "Menu Breakfast added",
  "Menu Breakfast: schedule, priority or sections changed",
  "Menu Breakfast removed",
  "Promotion Summer added: 10% off, priority 1",
  "Promotion Summer changed: 50 off, priority 2",
  "Promotion Summer changed: fixed price 199, priority 0",
  "Promotion Summer may make dishes free",
  "Promotion Summer ended",
  "Design set: template classic",
  "Layout changed: template classic → grid",
  "Layout changed",
  "Colors changed",
  "Fonts changed: Inter / Inter (Arabic Cairo / Cairo), size ×1.1",
  "Fonts changed: Inter / Inter, size ×1",
  "Heading size or line height changed",
  "Menu density: compact",
  "Dish, section bar or sold-out styles changed",
  "Shapes, shadows or background changed",
  "Logo changed",
  "Dark logo removed",
  "Icon changed",
  "Logo size or position changed",
  "Section covers changed",
  "Social links changed",
  "Order or look of the contact links changed",
  "Menu footer changed",
  "Guest features: search off, My Order on, language switch off",
  "Kept the design published since on Test Branch B.",
  "Its end time passed before it could go live.",
  "Cancelled before it started.",
  "Banner added: Ramadan nights",
  "Banner changed: Ramadan nights",
  "Banner removed: Ramadan nights",
  // Catalog history
  "262 dishes in 16 sections",
  "Lamb Chops: added",
  "Renamed: Lamb Chops → Lamb chops",
  "Lamb Chops: price 270 → 280",
  "Lamb Chops: option prices changed",
  "Lamb Chops: description, photo or options changed",
  "Section added: Desserts",
  "Sections reordered",
  // Problems and warnings
  'The branch timezone "Mars/Base" isn\'t a known timezone',
  "This branch has scheduled menus but no fallback menu. Mark one menu as the fallback so guests always see something.",
  'Menu "Breakfast": The end must be after the start',
  'Dish "Lamb Chops": Window 10:00–10:00 is empty. Use 00:00–24:00 for the whole day',
  'Promotion "Summer": A percentage must be more than 0 and at most 100',
  "Lamb Chops, Sizes: the minimum (3) is more than the maximum (2)",
  "Lamb Chops, Extras: guests must choose 2, but only 1 option is offered",
  '"Summer" and "Ramadan" have the same priority, can run at the same time and change the same prices. Give one a higher priority.',
  'Section "Grills" places a dish that no longer exists (p_123). Remove it from the section, or restore the dish, before publishing.',
  "Lamb Chops: the offer price isn't below the current price, so it isn't shown",
  "Summer: no dish on this branch's menu gets a lower price from it",
];

describe("server lines in the Arabic dashboard", () => {
  it("translates every kind of line", () => {
    expect(SAMPLES.filter((s) => arLine(s) == null)).toEqual([]);
  });

  it("leaves no English words around the names", () => {
    const leftover = SAMPLES.map((s) => [s, arLine(s)!.replace(/\u2068[^\u2069]*\u2069/g, "")] as const).filter(([, ar]) => /[A-Za-z]{3,}/.test(ar.replace(/2026-10-\d\dT\d\d:\d\d/g, "")));
    expect(leftover).toEqual([]);
  });

  it("keeps names and turns arrows for right-to-left", () => {
    expect(arLine("Lamb Chops: branch price master (270) → 310")).toBe("\u2068Lamb Chops\u2069: سعر الفرع: سعر المنيو الأساسي (\u2068270\u2069) ← \u2068310\u2069");
    expect(arLine("Promotion Summer added: 10% off, priority 1")).toBe("أُضيف عرض \u2068Summer\u2069: خصم \u206810\u2069%، الأولوية 1");
  });

  it("leaves lines it doesn't know alone", () => expect(arLine("Something new the server says")).toBeNull());
});
