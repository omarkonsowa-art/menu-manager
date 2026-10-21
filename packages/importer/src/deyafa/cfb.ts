/**
 * Minimal reader for the OLE compound file that wraps an old Excel .xls (BIFF8) workbook.
 * It finds one stream and remembers where each of its bytes sits in the file, so a value
 * can later be overwritten in place without rewriting (and risking) the rest of the file.
 */

const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END_OF_CHAIN = 0xfffffffe;
const FREE = 0xffffffff;

export interface CfbStream {
  /** The stream's bytes, copied out of the file. */
  data: Uint8Array;
  /** File offset of each stream byte block: block i covers stream bytes [i*blockSize, (i+1)*blockSize). */
  blocks: number[];
  blockSize: number;
}

export function readCfbStream(file: Uint8Array, name: string): CfbStream {
  if (file.length < 512 || SIGNATURE.some((b, i) => file[i] !== b)) throw new Error("This is not an old-style Excel (.xls) file.");
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const u32 = (o: number) => view.getUint32(o, true);
  const sectorSize = 1 << view.getUint16(0x1e, true);
  const miniSize = 1 << view.getUint16(0x20, true);
  const miniCutoff = u32(0x38);
  const sectorAt = (n: number) => (n + 1) * sectorSize;

  // The FAT sectors are listed in the header (first 109) and then in a chain of DIFAT sectors.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const s = u32(0x4c + i * 4);
    if (s !== FREE) fatSectors.push(s);
  }
  for (let d = u32(0x44), guard = 0; d !== END_OF_CHAIN && d !== FREE && guard < 1e5; guard++) {
    const per = sectorSize / 4 - 1;
    for (let i = 0; i < per; i++) {
      const s = u32(sectorAt(d) + i * 4);
      if (s !== FREE) fatSectors.push(s);
    }
    d = u32(sectorAt(d) + per * 4);
  }
  const fat: number[] = [];
  for (const s of fatSectors) for (let i = 0; i < sectorSize / 4; i++) fat.push(u32(sectorAt(s) + i * 4));

  const chain = (start: number, table: number[]) => {
    const out: number[] = [];
    for (let s = start; s !== END_OF_CHAIN && s !== FREE; s = table[s] ?? END_OF_CHAIN) {
      if (out.length > table.length) throw new Error("The .xls file is damaged (a sector chain loops).");
      out.push(s);
    }
    return out;
  };

  const dirSectors = chain(u32(0x30), fat);
  type Entry = { name: string; type: number; start: number; size: number };
  const entries: Entry[] = [];
  for (const s of dirSectors) {
    for (let o = sectorAt(s); o < sectorAt(s) + sectorSize; o += 128) {
      const len = view.getUint16(o + 0x40, true);
      let n = "";
      for (let i = 0; i + 2 < len; i += 2) n += String.fromCharCode(view.getUint16(o + i, true));
      entries.push({ name: n, type: file[o + 0x42]!, start: u32(o + 0x74), size: u32(o + 0x78) });
    }
  }
  const entry = entries.find((e) => e.type === 2 && e.name.toLowerCase() === name.toLowerCase());
  if (!entry) throw new Error(`The .xls file has no "${name}" stream.`);

  let blocks: number[];
  let blockSize: number;
  if (entry.size >= miniCutoff) {
    blockSize = sectorSize;
    blocks = chain(entry.start, fat).map(sectorAt);
  } else {
    // Small streams live in the mini stream, which is itself stored in the root entry's sectors.
    const root = entries[0]!;
    const rootBlocks = chain(root.start, fat).map(sectorAt);
    const miniFat: number[] = [];
    for (const s of chain(u32(0x3c), fat)) for (let i = 0; i < sectorSize / 4; i++) miniFat.push(u32(sectorAt(s) + i * 4));
    blockSize = miniSize;
    blocks = chain(entry.start, miniFat).map((m) => {
      const at = m * miniSize;
      return rootBlocks[Math.floor(at / sectorSize)]! + (at % sectorSize);
    });
  }
  if (blocks.length * blockSize < entry.size) throw new Error("The .xls file is cut short.");
  const data = new Uint8Array(entry.size);
  for (let i = 0; i < blocks.length; i++) {
    const n = Math.min(blockSize, entry.size - i * blockSize);
    if (n <= 0) break;
    data.set(file.subarray(blocks[i]!, blocks[i]! + n), i * blockSize);
  }
  return { data, blocks, blockSize };
}

/** File offset of a stream byte. */
export function fileOffset(stream: CfbStream, at: number): number {
  return stream.blocks[Math.floor(at / stream.blockSize)]! + (at % stream.blockSize);
}
