import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decodeRk, encodeRk, readDeyafaMenu, writeDeyafaPrices } from "@menu/importer";

/** Deyafa POS menu exports (.xls): read every sheet, and write prices back without touching anything else. */
const sample = new Uint8Array(readFileSync(fileURLToPath(new URL("./deyafa-sample.xls", import.meta.url))));
// Omar's full export (11 MB, 2,011 items) is not committed; the round trip runs on it when present.
const REAL = "/mnt/project-files/test-data/deyafa-menu-export-oct-2026.xls";

describe("Deyafa menu export", () => {
  it("reads categories, items with all their columns, price lists and branch prices", () => {
    const m = readDeyafaMenu(sample);
    expect(m.categories).toContainEqual({ code: "3334", name: "اختيار الخبز متنوع 1رغيف" });
    expect(m.items).toHaveLength(704);
    const soup = m.items.find((i) => i.code === "201001")!;
    expect(soup).toMatchObject({ categoryCode: "201", name: "شوربه خضار", basePrice: 63, hidden: false, placeholder: false, linkedCategory: "3334" });
    expect(soup.fields).toMatchObject({ printer_id: 1, another_price: 54, export_record: 0 });
    expect(m.items.find((i) => i.code === "201099")!.placeholder).toBe(true);
    expect(m.items.find((i) => i.code === "207002")!.hidden).toBe(true);
    expect(m.items.find((i) => i.code === "207001")!.basePrice).toBe(111.25);
    // Long runs of shared strings are split across CONTINUE records.
    expect(m.items.at(-1)!.name).toBe("صنف تجريبي رقم 699 للاختبار الطويل");
    expect(m.priceLists.map((l) => l.id)).toEqual(["1", "3", "14"]);
    expect(m.prices).toContainEqual({ listId: "1", itemCode: "207002", price: 180.5 });
    expect(m.prices).toContainEqual({ listId: "14", itemCode: "201001", price: 84 });
  });

  it("writes new prices into the original file and changes nothing else", () => {
    const r = writeDeyafaPrices(sample, [
      { listId: "1", itemCode: "201001", price: 80 },
      { listId: "3", itemCode: "207001", price: 133.75 },
      { listId: "base", itemCode: "207002", price: 155 },
      { listId: "14", itemCode: "207001", price: 99 },
    ]);
    expect(r.written).toHaveLength(3);
    expect(r.skipped).toEqual([{ listId: "14", itemCode: "207001", price: 99, reason: "not_in_list" }]);
    expect(r.file.length).toBe(sample.length);
    let changed = 0;
    for (let i = 0; i < sample.length; i++) if (sample[i] !== r.file[i]) changed++;
    expect(changed).toBeLessThanOrEqual(3 * 4);

    const m = readDeyafaMenu(r.file);
    expect(m.prices).toContainEqual({ listId: "1", itemCode: "201001", price: 80 });
    expect(m.prices).toContainEqual({ listId: "3", itemCode: "207001", price: 133.75 });
    expect(m.prices).toContainEqual({ listId: "3", itemCode: "201001", price: 75 });
    expect(m.items.find((i) => i.code === "207002")!.basePrice).toBe(155);
    expect(m.items).toEqual(readDeyafaMenu(sample).items.map((i) => (i.code === "207002" ? { ...i, basePrice: 155, fields: { ...i.fields, menu_price: 155 } } : i)));
  });

  it("encodes prices the way Excel stores small numbers", () => {
    for (const v of [0, 75, 1243, 133.75, 12.5, -3]) expect(decodeRk(encodeRk(v)!)).toBe(v);
    expect(encodeRk(1 / 3)).toBeNull();
  });

  it.runIf(existsSync(REAL))("round-trips Omar's full Deyafa export", () => {
    const file = new Uint8Array(readFileSync(REAL));
    const m = readDeyafaMenu(file);
    expect([m.categories.length, m.items.length, m.priceLists.length, m.prices.length]).toEqual([182, 2011, 37, 26756]);
    expect(m.prices[0]).toEqual({ listId: "1", itemCode: "101001", price: 154 });
    const r = writeDeyafaPrices(file, [{ listId: "1", itemCode: "101001", price: 160 }]);
    expect(r.written).toHaveLength(1);
    const again = readDeyafaMenu(r.file);
    expect(again.prices[0]!.price).toBe(160);
    expect(again.prices.slice(1)).toEqual(m.prices.slice(1));
  });
});
