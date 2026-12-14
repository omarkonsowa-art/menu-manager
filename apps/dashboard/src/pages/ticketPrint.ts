/**
 * Silent kitchen-ticket printing through the Crumb Branch app (Windows or Android tablet). The app
 * gives the page `window.crumbBranch.print()`, which sends ESC/POS bytes to the branch's receipt
 * printer on the LAN or Wi-Fi. The ticket is drawn as a picture (raster), so Arabic prints joined
 * and right to left on any printer, without the printer needing Arabic fonts.
 *
 * The encoder and line wrapping are pure and tested in tests/ticket-print.test.ts; drawing needs a
 * browser canvas.
 */

export interface CrumbBranch {
  version: number;
  platform: string;
  /** A receipt printer built into the device (SUNMI handhelds), or null/absent. */
  builtIn?: { paper: 58 | 80 } | null;
  print(job: { host: string; port?: number; data: string } | { target: "builtin"; data: string }): Promise<void>;
}

/** Where tickets go: the printer set on this device, else the device's own built-in printer, else nowhere (print dialog). */
export type TicketTarget = { kind: "network"; host: string; port: number; paper: PrinterSetting["paper"] } | { kind: "builtin"; paper: PrinterSetting["paper"] };

export function ticketTarget(app: CrumbBranch | null, printer: PrinterSetting | null): TicketTarget | null {
  if (!app) return null;
  if (printer) return { kind: "network", host: printer.host, port: printer.port, paper: printer.paper };
  if (app.builtIn) return { kind: "builtin", paper: app.builtIn.paper === 80 ? 80 : 58 };
  return null;
}

/** Sends a drawn ticket to its target. */
export function sendTicket(app: CrumbBranch, to: TicketTarget, bytes: Uint8Array): Promise<void> {
  const data = toBase64(bytes);
  return to.kind === "builtin" ? app.print({ target: "builtin", data }) : app.print({ host: to.host, port: to.port, data });
}

/** The Crumb Branch app around this page, or null in a plain browser (tickets then go through the print dialog). */
export function crumbBranch(): CrumbBranch | null {
  const app = (globalThis as { crumbBranch?: CrumbBranch }).crumbBranch;
  return app && typeof app.print === "function" ? app : null;
}

/** Where this device prints, kept on the device. */
export interface PrinterSetting {
  host: string;
  port: number;
  /** Paper width in mm: 80 (576 dots) or 58 (384 dots). */
  paper: 80 | 58;
}

export const DOTS: Record<PrinterSetting["paper"], number> = { 80: 576, 58: 384 };

/** Same rule as the apps: an address on the branch's own network, or a .local name. */
export function printerHostOk(host: string): boolean {
  const h = host.trim();
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.local$/i.test(h)) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Rows per raster band: small enough for cheap printers' buffers. */
const BAND = 128;

/**
 * ESC/POS for a picture: reset, the picture in bands (GS v 0), a few blank lines and a cut.
 * `pixels` is RGBA, as a canvas gives it; a pixel prints when it's darker than mid grey.
 */
export function rasterEscPos(pixels: Uint8ClampedArray | Uint8Array, width: number, height: number): Uint8Array {
  const rowBytes = Math.ceil(width / 8);
  const out: number[] = [0x1b, 0x40];
  for (let top = 0; top < height; top += BAND) {
    const rows = Math.min(BAND, height - top);
    out.push(0x1d, 0x76, 0x30, 0x00, rowBytes & 0xff, rowBytes >> 8, rows & 0xff, rows >> 8);
    for (let y = top; y < top + rows; y++) {
      for (let xb = 0; xb < rowBytes; xb++) {
        let byte = 0;
        for (let bit = 0; bit < 8; bit++) {
          const x = xb * 8 + bit;
          if (x >= width) continue;
          const i = (y * width + x) * 4;
          const alpha = pixels[i + 3]!;
          const lum = 0.299 * pixels[i]! + 0.587 * pixels[i + 1]! + 0.114 * pixels[i + 2]!;
          if (alpha > 127 && lum < 128) byte |= 0x80 >> bit;
        }
        out.push(byte);
      }
    }
  }
  out.push(0x1b, 0x64, 0x04, 0x1d, 0x56, 0x42, 0x00);
  return Uint8Array.from(out);
}

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Splits text into lines no wider than `width`, by words; a word too long for a line is cut. */
export function wrap(text: string, width: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const tryLine = line ? `${line} ${word}` : word;
      if (measure(tryLine) <= width) {
        line = tryLine;
        continue;
      }
      if (line) lines.push(line);
      line = word;
      while (measure(line) > width && line.length > 1) {
        let cut = line.length - 1;
        while (cut > 1 && measure(line.slice(0, cut)) > width) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line);
  }
  return lines;
}

/** One line of the ticket as drawn: its text and how big. */
export interface TicketLine {
  text: string;
  size: number;
  bold?: boolean;
  /** Draw left to right whatever the language (order numbers). */
  ltr?: boolean;
  /** A rule across the paper instead of text. */
  rule?: boolean;
}

/** Draws the lines on a canvas as wide as the paper and returns the ESC/POS bytes. Browser only. */
export function drawTicket(lines: TicketLine[], paper: PrinterSetting["paper"], rtl: boolean): Uint8Array {
  const width = DOTS[paper];
  const margin = 8;
  const inner = width - margin * 2;
  const font = (l: TicketLine) => `${l.bold ? "700" : "400"} ${l.size}px system-ui, "Segoe UI", Tahoma, "Noto Sans Arabic", Arial, sans-serif`;
  const measureCanvas = document.createElement("canvas").getContext("2d")!;
  const laid: { text: string; line: TicketLine }[] = [];
  for (const l of lines) {
    if (l.rule) {
      laid.push({ text: "", line: l });
      continue;
    }
    measureCanvas.font = font(l);
    for (const text of wrap(l.text, inner, (s) => measureCanvas.measureText(s).width)) laid.push({ text, line: l });
  }
  const heightOf = (l: TicketLine) => (l.rule ? 14 : Math.ceil(l.size * 1.3));
  const height = laid.reduce((h, x) => h + heightOf(x.line), margin * 2);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, width, height);
  g.fillStyle = "#000";
  g.textBaseline = "top";
  let y = margin;
  for (const { text, line } of laid) {
    if (line.rule) {
      g.fillRect(margin, y + 6, inner, 2);
    } else {
      const right = rtl && !line.ltr;
      g.font = font(line);
      g.direction = right ? "rtl" : "ltr";
      g.textAlign = right ? "right" : "left";
      g.fillText(text, right ? width - margin : margin, y + Math.round(line.size * 0.12));
    }
    y += heightOf(line);
  }
  return rasterEscPos(g.getImageData(0, 0, width, height).data, width, height);
}
