import { readCfbStream, type CfbStream } from "./cfb";

/**
 * Reader for BIFF8 workbooks (Excel 97-2003 .xls), enough for POS menu exports: sheet names,
 * shared strings, and number, text and formula-result cells. Each number cell remembers where
 * its value is stored, so prices can be written back into the original file byte for byte.
 */

export type CellValue = string | number | boolean | null;

/** Where a plain number cell keeps its value inside the workbook stream. */
export interface NumberSlot {
  kind: "rk" | "number";
  /** Stream offset of the 4-byte RK value or the 8-byte double. */
  at: number;
}

export interface BiffSheet {
  name: string;
  /** rows[r][c]; missing cells are undefined. */
  rows: CellValue[][];
  /** slotKey(r, c) -> where that number cell's value is stored. Formula results are not listed. */
  slots: Map<number, NumberSlot>;
}

export interface BiffWorkbook {
  sheets: BiffSheet[];
  stream: CfbStream;
}

const BOF = 0x809, EOF = 0x0a, BOUNDSHEET = 0x85, SST = 0xfc, CONTINUE = 0x3c;
const LABELSST = 0xfd, LABEL = 0x204, NUMBER = 0x203, RK = 0x27e, MULRK = 0xbd, BOOLERR = 0x205, FORMULA = 0x06, STRING = 0x207;

const scratch = new DataView(new ArrayBuffer(8));

/** BIFF8 sheets have at most 256 columns. */
export const slotKey = (row: number, col: number) => row * 256 + col;

export function decodeRk(rk: number): number {
  let v: number;
  if (rk & 2) v = rk >> 2;
  else {
    scratch.setUint32(0, 0, true);
    scratch.setUint32(4, (rk & 0xfffffffc) >>> 0, true);
    v = scratch.getFloat64(0, true);
  }
  return rk & 1 ? v / 100 : v;
}

/** RK encoding of v, or null when v does not fit one (then the cell must be a full NUMBER). */
export function encodeRk(v: number): number | null {
  const fitsInt = (n: number) => Number.isInteger(n) && n >= -(2 ** 29) && n < 2 ** 29;
  if (fitsInt(v)) return ((v << 2) | 2) >>> 0;
  const cents = Math.round(v * 100);
  if (fitsInt(cents) && Math.abs(cents / 100 - v) < 1e-9) return ((cents << 2) | 3) >>> 0;
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, v, true);
  if (dv.getUint32(0, true) === 0 && (dv.getUint32(4, true) & 3) === 0) return dv.getUint32(4, true);
  return null;
}

interface Record {
  type: number;
  start: number;
  len: number;
}

function records(d: Uint8Array): Record[] {
  const out: Record[] = [];
  for (let p = 0; p + 4 <= d.length; ) {
    const type = d[p]! | (d[p + 1]! << 8);
    const len = d[p + 2]! | (d[p + 3]! << 8);
    if (p + 4 + len > d.length) throw new Error("The .xls workbook is cut short.");
    out.push({ type, start: p + 4, len });
    p += 4 + len;
  }
  return out;
}

/** Reads across a record and the CONTINUE records after it, as Excel splits long strings. */
class Segments {
  i = 0;
  p: number;
  constructor(private d: Uint8Array, private segs: { start: number; end: number }[]) {
    this.p = segs[0]!.start;
  }
  private ensure() {
    while (this.p >= this.segs[this.i]!.end) {
      if (this.i + 1 >= this.segs.length) throw new Error("The .xls shared strings are cut short.");
      this.i++;
      this.p = this.segs[this.i]!.start;
    }
  }
  u8() {
    this.ensure();
    return this.d[this.p++]!;
  }
  u16() {
    return this.u8() | (this.u8() << 8);
  }
  u32() {
    return (this.u16() | (this.u16() << 16)) >>> 0;
  }
  skip(n: number) {
    while (n > 0) {
      this.ensure();
      const k = Math.min(n, this.segs[this.i]!.end - this.p);
      this.p += k;
      n -= k;
    }
  }
  /** Characters of a string; a CONTINUE in the middle starts with a fresh one-byte/two-byte flag. */
  chars(cch: number, wide: boolean): string {
    let s = "";
    while (cch > 0) {
      if (this.p >= this.segs[this.i]!.end) {
        this.ensure();
        wide = (this.d[this.p++]! & 1) === 1;
      }
      const room = this.segs[this.i]!.end - this.p;
      const n = Math.min(cch, wide ? room >> 1 : room);
      if (n === 0) throw new Error("The .xls shared strings are malformed.");
      for (let k = 0; k < n; k++) {
        s += String.fromCharCode(wide ? this.d[this.p]! | (this.d[this.p + 1]! << 8) : this.d[this.p]!);
        this.p += wide ? 2 : 1;
      }
      cch -= n;
    }
    return s;
  }
  /** XLUnicodeRichExtendedString (shared strings) or XLUnicodeString (LABEL/STRING). */
  string(rich: boolean): string {
    const cch = this.u16();
    const flags = this.u8();
    const runs = rich && flags & 8 ? this.u16() : 0;
    const ext = rich && flags & 4 ? this.u32() : 0;
    const s = this.chars(cch, (flags & 1) === 1);
    this.skip(runs * 4 + ext);
    return s;
  }
}

export function readBiffWorkbook(file: Uint8Array): BiffWorkbook {
  const stream = readCfbStream(file, "Workbook");
  const d = stream.data;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const recs = records(d);
  const at = new Map(recs.map((r, i) => [r.start - 4, i]));
  const following = (i: number) => {
    const segs = [{ start: recs[i]!.start, end: recs[i]!.start + recs[i]!.len }];
    for (let j = i + 1; recs[j]?.type === CONTINUE; j++) segs.push({ start: recs[j]!.start, end: recs[j]!.start + recs[j]!.len });
    return segs;
  };

  const sst: string[] = [];
  const bound: { name: string; pos: number }[] = [];
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i]!;
    if (r.type === EOF) break;
    if (r.type === BOUNDSHEET) {
      const pos = dv.getUint32(r.start, true);
      const cch = d[r.start + 6]!;
      const wide = (d[r.start + 7]! & 1) === 1;
      let name = "";
      for (let k = 0; k < cch; k++) name += String.fromCharCode(wide ? dv.getUint16(r.start + 8 + k * 2, true) : d[r.start + 8 + k]!);
      bound.push({ name, pos });
    } else if (r.type === SST) {
      const seg = new Segments(d, following(i));
      seg.skip(4);
      const unique = seg.u32();
      for (let k = 0; k < unique; k++) sst.push(seg.string(true));
    }
  }

  const sheets: BiffSheet[] = bound.map(({ name, pos }) => {
    const rows: CellValue[][] = [];
    const slots = new Map<number, NumberSlot>();
    const set = (r: number, c: number, v: CellValue) => ((rows[r] ??= [])[c] = v);
    let i = at.get(pos);
    if (i === undefined || recs[i]!.type !== BOF) throw new Error(`The .xls sheet "${name}" could not be found.`);
    let pendingString: { r: number; c: number } | null = null;
    for (i++; i < recs.length; i++) {
      const { type, start: s } = recs[i]!;
      if (type === EOF) break;
      if (type === BOF) {
        // An embedded chart or similar: skip to its EOF.
        while (i < recs.length && recs[i]!.type !== EOF) i++;
        continue;
      }
      if (type !== LABELSST && type !== LABEL && type !== NUMBER && type !== RK && type !== MULRK && type !== BOOLERR && type !== FORMULA && type !== STRING) continue;
      const row = dv.getUint16(s, true);
      const col = dv.getUint16(s + 2, true);
      switch (type) {
        case LABELSST:
          set(row, col, sst[dv.getUint32(s + 6, true)] ?? "");
          break;
        case LABEL:
          set(row, col, readLabel(d, [{ start: s + 6, end: s + recs[i]!.len }, ...following(i).slice(1)]));
          break;
        case NUMBER:
          set(row, col, dv.getFloat64(s + 6, true));
          slots.set(slotKey(row, col), { kind: "number", at: s + 6 });
          break;
        case RK:
          set(row, col, decodeRk(dv.getUint32(s + 6, true)));
          slots.set(slotKey(row, col), { kind: "rk", at: s + 6 });
          break;
        case MULRK: {
          const r = row;
          const first = col;
          const n = (recs[i]!.len - 6) / 6;
          for (let k = 0; k < n; k++) {
            const o = s + 4 + k * 6 + 2;
            set(r, first + k, decodeRk(dv.getUint32(o, true)));
            slots.set(slotKey(r, first + k), { kind: "rk", at: o });
          }
          break;
        }
        case BOOLERR:
          set(row, col, d[s + 7] === 0 ? d[s + 6] === 1 : null);
          break;
        case FORMULA: {
          const r = row, c = col;
          if (dv.getUint16(s + 12, true) !== 0xffff) set(r, c, dv.getFloat64(s + 6, true));
          else if (d[s + 6] === 0) pendingString = { r, c };
          else if (d[s + 6] === 1) set(r, c, d[s + 8] === 1);
          else set(r, c, d[s + 6] === 3 ? "" : null);
          break;
        }
        case STRING:
          if (pendingString) set(pendingString.r, pendingString.c, readLabel(d, following(i)));
          pendingString = null;
          break;
      }
    }
    return { name, rows, slots };
  });
  return { sheets, stream };
}

function readLabel(d: Uint8Array, segs: { start: number; end: number }[]): string {
  return new Segments(d, segs).string(false);
}
