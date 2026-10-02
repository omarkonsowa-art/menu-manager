import ExcelJS from "exceljs";
import type { SourceRow } from "./preview";

function text(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    if ("richText" in v) return v.richText.map((t) => t.text).join("");
    if ("result" in v) return text(v.result as ExcelJS.CellValue);
    if ("text" in v) return String(v.text);
  }
  return String(v);
}

function num(v: ExcelJS.CellValue): number | null {
  const s = text(v).trim();
  if (!s) return null;
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/**
 * Read a menu sheet in the Seekh Mashwy layout: a header row containing
 * "Plate English Name", then Category/Plate/Description/Price, then repeating
 * (Addition EN, Addition AR, Price) triplets. The header can be on any row.
 */
export async function readMenuWorkbook(data: ArrayBuffer | Uint8Array): Promise<SourceRow[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as ArrayBuffer);
  const ws = wb.worksheets[0];
  if (!ws) throw new Error("The workbook has no sheets.");

  let headerRow = 0;
  const col: Record<string, number> = {};
  ws.eachRow((row, n) => {
    if (headerRow) return;
    row.eachCell((cell, c) => {
      if (text(cell.value).trim().toLowerCase() === "plate english name") headerRow = n;
    });
    if (headerRow) row.eachCell((cell, c) => (col[text(cell.value).trim().toLowerCase()] ??= c));
  });
  if (!headerRow) throw new Error('Could not find the header row (a cell reading "Plate English Name").');

  const need = ["category english", "category arabic", "plate english name", "plate arabic name", "english description", "arabic description", "price"];
  for (const k of need) if (!col[k]) throw new Error(`Missing column "${k}".`);
  const firstAddition = col["price"]! + 1;

  const rows: SourceRow[] = [];
  for (let n = headerRow + 1; n <= ws.rowCount; n++) {
    const r = ws.getRow(n);
    const get = (k: string) => r.getCell(col[k]!).value;
    const nameEn = text(get("plate english name"));
    const nameAr = text(get("plate arabic name"));
    if (!nameEn.trim() && !nameAr.trim() && !text(get("category english")).trim()) continue;
    const additions: SourceRow["additions"] = [];
    for (let c = firstAddition; c + 2 <= ws.columnCount; c += 3) {
      const en = text(r.getCell(c).value);
      const ar = text(r.getCell(c + 1).value);
      if (en.trim() || ar.trim()) additions.push({ en, ar, price: num(r.getCell(c + 2).value) });
    }
    rows.push({
      rowNumber: n,
      categoryEn: text(get("category english")),
      categoryAr: text(get("category arabic")),
      nameEn,
      nameAr,
      descriptionEn: text(get("english description")),
      descriptionAr: text(get("arabic description")),
      price: num(get("price")),
      additions,
    });
  }
  return rows;
}
