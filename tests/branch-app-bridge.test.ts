import { describe, expect, it } from "vitest";
import { allowedHost, isOwn, readPrint, replyJs } from "../apps/branch-app/src/bridge";

const job = (j: Record<string, unknown>, id: unknown = 1) => JSON.stringify({ id, type: "print", job: j });
const data = Buffer.from([0x1b, 0x40, 0x0a]).toString("base64");

describe("Crumb Branch tablet bridge", () => {
  it("only lets Crumb pages print", () => {
    expect(isOwn("https://admin.crumblabs.app/branches/b1/board")).toBe(true);
    expect(isOwn("https://dispatch-test.crumblabs.app/")).toBe(true);
    expect(isOwn("http://admin.crumblabs.app/")).toBe(false);
    expect(isOwn("https://evil.example/admin.crumblabs.app")).toBe(false);
    expect(isOwn("https://admin.crumblabs.app.evil.example/")).toBe(false);
    expect(isOwn("not a url")).toBe(false);
  });

  it("only sends to printers on the branch's network", () => {
    for (const h of ["192.168.1.50", "10.0.0.9", "172.16.4.2", "172.31.0.1", "printer.local"]) expect(allowedHost(h)).toBe(true);
    for (const h of ["8.8.8.8", "172.32.0.1", "127.0.0.1", "192.168.1.256", "printer.example.com", 42]) expect(allowedHost(h)).toBe(false);
  });

  it("reads a print job", () => {
    const r = readPrint(job({ host: "192.168.1.50", data }, 7));
    expect(r).toMatchObject({ id: 7, host: "192.168.1.50", port: 9100 });
    expect(Array.from(r.bytes)).toEqual([0x1b, 0x40, 0x0a]);
    expect(readPrint(job({ host: "printer.local", port: 9101, data })).port).toBe(9101);
  });

  it("refuses bad jobs and keeps the id for the answer", () => {
    expect(() => readPrint("{")).toThrow(/Unreadable/);
    expect(() => readPrint(job({ host: "8.8.8.8", data }, 3))).toThrow(expect.objectContaining({ id: 3, message: expect.stringMatching(/network/) }));
    expect(() => readPrint(job({ host: "192.168.1.50", port: 80, data }))).toThrow(/port/);
    expect(() => readPrint(job({ host: "192.168.1.50", data: "" }))).toThrow(/empty/);
    expect(() => readPrint(JSON.stringify({ id: 1, type: "other" }))).toThrow(/print job/);
  });

  it("answers the page", () => {
    expect(replyJs(2, null)).toBe("window.__crumbBranchReply(2, null); true;");
    expect(replyJs(2, 'no "printer"')).toContain('"no \\"printer\\""');
  });
});
