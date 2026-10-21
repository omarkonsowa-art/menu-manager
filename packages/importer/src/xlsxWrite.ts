import ExcelJS from "exceljs";

/** The columns readMenuWorkbook looks for, in order. Additions follow Price as (English, Arabic, Price) triplets. */
export const MENU_SHEET_COLUMNS = ["Category English", "Category Arabic", "Plate English Name", "Plate Arabic Name", "English Description", "Arabic Description", "Price"];

export interface MenuSheetRow {
  categoryEn: string;
  categoryAr: string;
  nameEn: string;
  nameAr: string;
  descriptionEn: string;
  descriptionAr: string;
  /** In pounds, as people type them; null leaves the cell empty. */
  price: number | null;
  additions: { en: string; ar: string; price: number | null }[];
}

/** Addition triplets a blank template offers; an export widens this to fit the dish with the most options. */
const TEMPLATE_ADDITIONS = 6;

const INSTRUCTIONS: [string, string][] = [
  ["One dish per row on the Menu sheet. Keep the header row as it is.", "صنف واحد في كل صف في ورقة Menu. اترك صف العناوين كما هو."],
  ["Category: the menu section, in English and Arabic. A dish listed in two sections gets two rows.", "Category: قسم المنيو بالإنجليزية والعربية. الصنف الموجود في قسمين يُكتب في صفين."],
  ["Price: the dish price in pounds, for example 85 or 85.50. Leave it empty when every size has its own price.", "Price: سعر الصنف بالجنيه، مثل 85 أو 85.50. اتركه فارغًا إذا كان لكل حجم سعره."],
  ["Additions: sizes, choices and extras, one per column group (English, Arabic, Price).", "Additions: الأحجام والاختيارات والإضافات، كل واحدة في مجموعة أعمدة (إنجليزي، عربي، سعر)."],
  ["Sizes (Small, Large, 1/4 kg, 6 pieces...) carry the full price. Names starting with \"Extra\" are paid extras; anything else is a choice.", "الأحجام (صغير، كبير، ربع كيلو، 6 قطع...) سعرها هو السعر الكامل. الأسماء التي تبدأ بـ \"Extra\" إضافات مدفوعة، وأي شيء آخر اختيار."],
  ["Upload the file on the Import page and review it before accepting. Nothing changes until you accept.", "ارفع الملف في صفحة الاستيراد وراجعه قبل القبول. لا يتغير شيء حتى تقبل."],
];

/**
 * Writes a menu workbook in the layout readMenuWorkbook reads, so a downloaded sheet can be edited
 * and imported back. With no rows it is the blank template people fill in by hand.
 */
export async function writeMenuWorkbook(rows: MenuSheetRow[]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Menu", { views: [{ state: "frozen", ySplit: 1 }] });
  const slots = Math.max(TEMPLATE_ADDITIONS, ...rows.map((r) => r.additions.length));
  const header = [...MENU_SHEET_COLUMNS];
  for (let i = 1; i <= slots; i++) header.push(`Addition ${i} English`, `Addition ${i} Arabic`, `Addition ${i} Price`);
  ws.addRow(header).font = { bold: true };
  ws.columns.forEach((c, i) => (c.width = i < 2 ? 22 : i < 4 ? 30 : i < 6 ? 40 : i === 6 ? 10 : (i - 7) % 3 === 2 ? 10 : 20));
  for (const r of rows) {
    const cells: (string | number | null)[] = [r.categoryEn, r.categoryAr, r.nameEn, r.nameAr, r.descriptionEn, r.descriptionAr, r.price];
    for (const a of r.additions) cells.push(a.en, a.ar, a.price);
    ws.addRow(cells);
  }

  const help = wb.addWorksheet("Instructions");
  help.columns = [{ width: 90 }, { width: 90 }];
  help.addRow(["How to fill in the Menu sheet", "طريقة ملء ورقة Menu"]).font = { bold: true };
  for (const line of INSTRUCTIONS) help.addRow(line).alignment = { wrapText: true, vertical: "top" };
  help.getColumn(2).alignment = { readingOrder: "rtl", wrapText: true, vertical: "top" };

  return new Uint8Array(await wb.xlsx.writeBuffer());
}
