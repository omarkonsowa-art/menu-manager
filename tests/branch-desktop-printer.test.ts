import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:net";
import { createRequire } from "node:module";

/** Crumb Branch for Windows: print jobs go only to receipt printers on the branch's network, byte for byte. */
const require = createRequire(import.meta.url);
const { allowedHost, checkJob, sendJob, writeTo } = require("../apps/branch-desktop/printer.cjs") as {
  writeTo: (host: string, port: number, bytes: Buffer, timeoutMs?: number) => Promise<void>;
  allowedHost: (h: unknown) => boolean;
  checkJob: (j: unknown) => { host: string; port: number; bytes: Buffer };
  sendJob: (j: unknown, timeoutMs?: number) => Promise<void>;
};

describe("which printers", () => {
  it("allows the branch's own network only", () => {
    for (const h of ["192.168.1.50", "10.0.0.7", "172.16.4.2", "172.31.255.254", "epson-tm.local"]) expect(allowedHost(h)).toBe(true);
    for (const h of ["8.8.8.8", "172.32.0.1", "127.0.0.1", "169.254.1.1", "api.crumblabs.app", "192.168.1.300", "", 42, null]) expect(allowedHost(h)).toBe(false);
  });

  it("checks the port and the job", () => {
    const data = Buffer.from([0x1b, 0x40]).toString("base64");
    expect(checkJob({ host: "192.168.1.50", data })).toMatchObject({ host: "192.168.1.50", port: 9100 });
    expect(() => checkJob({ host: "192.168.1.50", port: 80, data })).toThrow(/port/);
    expect(() => checkJob({ host: "192.168.1.50", data: "" })).toThrow(/empty/);
    expect(() => checkJob({ host: "1.1.1.1", data })).toThrow(/network/);
  });
});

describe("sending", () => {
  let server: Server;
  let received: Buffer[] = [];
  beforeAll(async () => {
    server = createServer((s) => s.on("data", (d) => received.push(Buffer.from(d))));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  });
  afterAll(() => server.close());

  it("writes the job's bytes to the printer and closes", async () => {
    // Loopback stands in for the printer here; the address check is covered above.
    const { port } = server.address() as { port: number };
    const bytes = Buffer.from([0x1b, 0x40, 0x48, 0x69, 0x0a, 0x1d, 0x56, 0x00]);
    await writeTo("127.0.0.1", port, bytes);
    await new Promise((r) => setTimeout(r, 50));
    expect(Buffer.concat(received)).toEqual(bytes);
    received = [];
  });

  it("says plainly when the printer can't be reached", async () => {
    // 192.168.255.254:9109 is a private address nothing in the test answers on.
    await expect(sendJob({ host: "192.168.255.254", port: 9109, data: "G0A=" }, 300)).rejects.toThrow(/printer at 192\.168\.255\.254/);
  });
});
