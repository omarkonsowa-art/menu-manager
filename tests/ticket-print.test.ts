import { describe, expect, it } from "vitest";
import { printerHostOk, rasterEscPos, sendTicket, ticketTarget, toBase64, wrap, type CrumbBranch } from "../apps/dashboard/src/pages/ticketPrint";

/** Kitchen tickets for the Crumb Branch app: a picture in ESC/POS, so Arabic prints right. */
describe("ticket printing", () => {
  it("encodes a picture as an ESC/POS raster with a cut", () => {
    // 10 x 2: first row all black, second row white except the last pixel.
    const w = 10, h = 2;
    const px = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let x = 0; x < w; x++) px.set([0, 0, 0, 255], x * 4);
    px.set([0, 0, 0, 255], (w + 9) * 4);
    const out = Array.from(rasterEscPos(px, w, h));
    expect(out.slice(0, 2)).toEqual([0x1b, 0x40]);
    expect(out.slice(2, 10)).toEqual([0x1d, 0x76, 0x30, 0x00, 2, 0, 2, 0]);
    expect(out.slice(10, 14)).toEqual([0xff, 0xc0, 0x00, 0x40]);
    expect(out.slice(-7)).toEqual([0x1b, 0x64, 0x04, 0x1d, 0x56, 0x42, 0x00]);
  });

  it("splits tall tickets into bands the printer can hold", () => {
    const w = 8, h = 300;
    const out = rasterEscPos(new Uint8ClampedArray(w * h * 4).fill(255), w, h);
    const headers = [] as number[][];
    for (let i = 0; i < out.length - 3; i++) if (out[i] === 0x1d && out[i + 1] === 0x76 && out[i + 2] === 0x30) headers.push(Array.from(out.slice(i + 6, i + 8)));
    expect(headers).toEqual([[128, 0], [128, 0], [44, 0]]);
  });

  it("wraps words to the paper, cutting a word only when it can't fit", () => {
    const measure = (s: string) => s.length * 10;
    expect(wrap("2× chicken shawarma plate", 100, measure)).toEqual(["2× chicken", "shawarma", "plate"]);
    expect(wrap("abcdefghijklmno", 50, measure)).toEqual(["abcde", "fghij", "klmno"]);
    expect(wrap("one\ntwo", 100, measure)).toEqual(["one", "two"]);
  });

  it("accepts only printers on the branch's network", () => {
    expect(printerHostOk("192.168.1.50")).toBe(true);
    expect(printerHostOk(" 10.0.0.7 ")).toBe(true);
    expect(printerHostOk("kitchen.local")).toBe(true);
    expect(printerHostOk("8.8.8.8")).toBe(false);
    expect(printerHostOk("printer.example.com")).toBe(false);
  });

  it("base64s the bytes for the app", () => {
    expect(toBase64(Uint8Array.from([0x1b, 0x40]))).toBe("G0A=");
  });

  it("prints on a SUNMI handheld's own printer unless a network printer is set", async () => {
    const jobs: unknown[] = [];
    const app: CrumbBranch = { version: 1, platform: "android", builtIn: { paper: 58 }, print: async (j) => void jobs.push(j) };
    const plain: CrumbBranch = { ...app, builtIn: null };
    const lan = { host: "192.168.1.50", port: 9100, paper: 80 as const };
    expect(ticketTarget(null, lan)).toBeNull();
    expect(ticketTarget(plain, null)).toBeNull();
    expect(ticketTarget(app, null)).toEqual({ kind: "builtin", paper: 58 });
    expect(ticketTarget(app, lan)).toEqual({ kind: "network", ...lan });
    await sendTicket(app, { kind: "builtin", paper: 58 }, Uint8Array.from([0x1b, 0x40]));
    await sendTicket(app, { kind: "network", ...lan }, Uint8Array.from([0x1b, 0x40]));
    expect(jobs).toEqual([{ target: "builtin", data: "G0A=" }, { host: "192.168.1.50", port: 9100, data: "G0A=" }]);
  });
});
