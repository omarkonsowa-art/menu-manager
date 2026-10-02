import qrcode from "qrcode-generator";

/**
 * QR codes for printing: SVG, PNG and a PDF sheet, with no native dependencies so the same code
 * runs in Node and in a Cloudflare Worker. Error correction is Q (25%), which survives a scratched
 * or slightly dirty table card. Every code holds only the branch's short link (`/m/<token>`), so
 * menus, prices, branch names and addresses can all change without reprinting.
 */

/** Dark modules, row by row. */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, "Q");
  qr.addData(text, "Byte");
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

/** Quiet zone around the code, in modules (the standard asks for 4). */
const QUIET = 4;

const escapeXml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** Runs of dark modules as one SVG path, so the file stays small and prints crisply at any size. */
export function qrSvg(text: string, opts: { caption?: string; size?: number } = {}): string {
  const m = qrMatrix(text);
  const n = m.length + QUIET * 2;
  const captionH = opts.caption ? 5 : 0;
  let d = "";
  m.forEach((row, r) => {
    let c = 0;
    while (c < row.length) {
      if (!row[c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < row.length && row[c]) c++;
      d += `M${start + QUIET} ${r + QUIET}h${c - start}v1h-${c - start}z`;
    }
  });
  const size = opts.size ?? 512;
  const caption = opts.caption
    ? `<text x="${n / 2}" y="${n + 2.6}" font-family="system-ui, 'IBM Plex Sans Arabic', sans-serif" font-size="2.6" text-anchor="middle" fill="#000">${escapeXml(opts.caption)}</text>`
    : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n + captionH}" width="${size}" height="${Math.round((size * (n + captionH)) / n)}" shape-rendering="crispEdges">` +
    `<rect width="${n}" height="${n + captionH}" fill="#fff"/><path d="${d}" fill="#000"/>${caption}</svg>`
  );
}

/* ---------- PNG ---------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  const typed = new TextEncoder().encode(type);
  out.set(typed, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

async function deflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Black and white PNG, `scale` pixels per module (8 gives about 300 px for a short link). */
export async function qrPng(text: string, scale = 8): Promise<Uint8Array> {
  const m = qrMatrix(text);
  const n = m.length + QUIET * 2;
  const px = n * scale;
  // One byte per pixel (grayscale), each row starting with filter type 0.
  const raw = new Uint8Array(px * (px + 1)).fill(255);
  for (let y = 0; y < px; y++) {
    raw[y * (px + 1)] = 0;
    const r = Math.floor(y / scale) - QUIET;
    if (r < 0 || r >= m.length) continue;
    for (let x = 0; x < px; x++) {
      const c = Math.floor(x / scale) - QUIET;
      if (c >= 0 && c < m.length && m[r]![c]) raw[y * (px + 1) + 1 + x] = 0;
    }
  }
  const header = new Uint8Array(13);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, px);
  hv.setUint32(4, px);
  header[8] = 8; // bit depth
  header[9] = 0; // grayscale
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", await deflate(raw)), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/* ---------- PDF ---------- */

export interface QrCard {
  url: string;
  /** Large line under the code, e.g. "Table 12". */
  title: string;
  /** Small line, e.g. "Seekh Mashwy · Test Branch A". */
  subtitle: string;
}

/** PDF's built-in Helvetica only covers Latin text; anything else is dropped rather than garbled. */
const pdfText = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/·/g, "-")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[\s-]+$/, "")
    .trim()
    .replace(/[\\()]/g, (ch) => `\\${ch}`);

/**
 * A4 sheets of table cards, six per page (two across, three down), each with the code, a title,
 * a subtitle and the short link printed small so a code can be checked by eye. Vector output, so
 * cards stay sharp at any print size.
 */
export function qrPdf(cards: QrCard[]): Uint8Array {
  const W = 595.28;
  const H = 841.89;
  const cols = 2;
  const rows = 3;
  const cellW = W / cols;
  const cellH = H / rows;
  const codeSize = 180;
  const pages: string[] = [];
  for (let i = 0; i < Math.max(cards.length, 1); i += cols * rows) {
    let ops = "";
    cards.slice(i, i + cols * rows).forEach((card, k) => {
      const cx = (k % cols) * cellW;
      const cy = H - (Math.floor(k / cols) + 1) * cellH;
      // Cut lines.
      ops += `0.8 G 0.5 w ${cx.toFixed(2)} ${cy.toFixed(2)} ${cellW.toFixed(2)} ${cellH.toFixed(2)} re S 0 g\n`;
      const m = qrMatrix(card.url);
      const mod = codeSize / m.length;
      const x0 = cx + (cellW - codeSize) / 2;
      const y0 = cy + cellH - 40 - codeSize;
      m.forEach((row, r) =>
        row.forEach((dark, c) => {
          if (dark) ops += `${(x0 + c * mod).toFixed(3)} ${(y0 + (m.length - 1 - r) * mod).toFixed(3)} ${mod.toFixed(3)} ${mod.toFixed(3)} re\n`;
        }),
      );
      ops += "f\n";
      const text = (s: string, size: number, y: number, font: "F1" | "F2") => {
        const t = pdfText(s);
        if (!t) return "";
        // Helvetica averages about half the font size per character; good enough to centre short lines.
        const w = t.length * size * 0.5;
        return `BT /${font} ${size} Tf ${(cx + (cellW - w) / 2).toFixed(2)} ${y.toFixed(2)} Td (${t}) Tj ET\n`;
      };
      ops += text(card.title, 18, y0 - 26, "F2");
      ops += text(card.subtitle, 10, y0 - 42, "F1");
      ops += text(card.url.replace(/^https?:\/\//, ""), 7, y0 - 56, "F1");
    });
    pages.push(ops);
  }

  const objects: string[] = [];
  const add = (body: string) => objects.push(body); // object number (1-based)
  const catalog = add("");
  const pagesId = add("");
  const helvetica = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const bold = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const kids: number[] = [];
  for (const ops of pages) {
    const content = add(`<< /Length ${ops.length} >>\nstream\n${ops}endstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${helvetica} 0 R /F2 ${bold} 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // Everything above is ASCII, so string length equals byte length and the offsets are exact.
  return new TextEncoder().encode(pdf);
}
