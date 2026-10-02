import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import jsQR from "jsqr";
import { keys } from "@menu/core";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { qrPdf, qrPng, qrSvg } from "../apps/api/src/qr";
import { acceptInvite, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Printable QR codes (PRD section 7): codes per branch and per table that keep working through
 * menu, price, name and address changes, switch off when a card is lost, and export as SVG, PNG
 * and a PDF sheet. The PNG is decoded with a real QR reader to prove phones will read it.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let store: ReturnType<typeof memoryStore>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
const tokens: Record<string, string> = {};
let owner: ApiCall;

const get = async (who: string, path: string) => api.request(`/api${path}`, { headers: { authorization: `Bearer ${tokens[who]}` } });
const send = async (who: string, method: string, path: string, body: unknown) =>
  api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[who]}` }, body: JSON.stringify(body) });

/** Decode a grayscale PNG (as qrPng writes it) and read the QR code in it. */
function readPng(png: Uint8Array): string | null {
  const view = new DataView(png.buffer, png.byteOffset);
  let o = 8;
  let w = 0;
  const idat: Uint8Array[] = [];
  while (o < png.length) {
    const len = view.getUint32(o);
    const type = String.fromCharCode(...png.subarray(o + 4, o + 8));
    if (type === "IHDR") w = view.getUint32(o + 8);
    if (type === "IDAT") idat.push(png.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const rgba = new Uint8ClampedArray(w * w * 4);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    const v = raw[y * (w + 1) + 1 + x]!;
    rgba.set([v, v, v, 255], (y * w + x) * 4);
  }
  return jsQR(rgba, w, w)?.data ?? null;
}

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "https://menu.example", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  tokens.owner = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  const roleId = roles.find((r) => r.starterKey === "branch_manager")!.id;
  await owner("POST", "/team/members", { email: "branch@local.test", name: "branch", grants: [{ roleId, scopeType: "branch", scopeId: seed.branchA.id }] });
  tokens.branch = await acceptInvite(api, tokenFromEmail(mailer, "branch@local.test", "invite"), LOCAL_PASSWORD);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("rendering", () => {
  it("makes PNGs a QR reader can read", async () => {
    const url = "https://menu.example/m/abc123XYZ0";
    expect(readPng(await qrPng(url))).toBe(url);
    expect(readPng(await qrPng(url, 4))).toBe(url);
  });

  it("makes SVGs with an optional caption, escaped", () => {
    const svg = qrSvg("https://menu.example/m/x", { caption: "Table <5> & co" });
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain("Table &lt;5&gt; &amp; co");
    expect(svg).toMatch(/<path d="M\d/);
  });

  it("makes PDFs whose cross-reference table points at each object", () => {
    const pdf = new TextDecoder().decode(qrPdf([{ url: "https://menu.example/m/a", title: "Table (1)", subtitle: "Seekh Mashwy · سيخ" }]));
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("(Table \\(1\\)) Tj");
    expect(pdf).toContain("(Seekh Mashwy) Tj"); // Arabic dropped, not garbled.
    const xref = Number(pdf.match(/startxref\n(\d+)/)![1]);
    const offsets = pdf.slice(xref).match(/^\d{10} 00000 n $/gm)!.map((l) => Number(l.slice(0, 10)));
    offsets.forEach((off, i) => expect(pdf.slice(off, off + 12)).toMatch(new RegExp(`^${i + 1} 0 obj`)));
  });
});

describe("branch codes", () => {
  it("lists the branch's first code with its link", async () => {
    const list = await owner<{ token: string; url: string; table: string | null; active: boolean }[]>("GET", `/branches/${seed.branchA.id}/qr`);
    expect(list).toEqual([expect.objectContaining({ token: seed.branchA.qrToken, url: `https://menu.example/m/${seed.branchA.qrToken}`, table: null, active: true })]);
  });

  it("makes one per table, and keeps existing table codes when asked again", async () => {
    const tables = Array.from({ length: 8 }, (_, i) => String(i + 1));
    const first = await owner<{ created: { token: string; table: string; label: string }[] }>("POST", `/branches/${seed.branchA.id}/qr`, { tables });
    expect(first.created.map((q) => q.table)).toEqual(tables);
    expect(first.created[0]!.label).toBe("Table 1");
    for (const q of first.created) expect(await store.kv.get(keys.qr(q.token))).toBe(seed.branchA.id);
    const again = await owner<{ created: unknown[]; kept: unknown[] }>("POST", `/branches/${seed.branchA.id}/qr`, { tables: ["8", "9"] });
    expect([again.created.length, again.kept.length]).toEqual([1, 1]);
  });

  it("need qr.manage to make or change", async () => {
    expect((await send("branch", "POST", `/branches/${seed.branchA.id}/qr`, { table: "20" })).status).toBe(403);
    expect((await send("branch", "PATCH", `/qr/${seed.branchA.qrToken}`, { active: false })).status).toBe(403);
    expect((await send("owner", "POST", `/branches/${seed.branchA.id}/qr`, { tables: [""] })).status).toBe(400);
    expect((await send("owner", "POST", `/branches/${seed.branchA.id}/qr`, { tables: [null] })).status).toBe(400);
    expect((await get("branch", `/qr/${seed.branchA.qrToken}/code.svg`)).status).toBe(200);
  });

  it("can be switched off when a card is lost, and back on", async () => {
    const [q] = (await owner<{ token: string; table: string | null }[]>("GET", `/branches/${seed.branchA.id}/qr`)).filter((x) => x.table === "3");
    await owner("PATCH", `/qr/${q!.token}`, { active: false });
    expect(await store.kv.get(keys.qr(q!.token))).toBeNull();
    // Publishing doesn't bring it back.
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    expect(await store.kv.get(keys.qr(q!.token))).toBeNull();
    // A new card for table 3 gets a new code.
    const replaced = await owner<{ created: { token: string }[] }>("POST", `/branches/${seed.branchA.id}/qr`, { table: "3" });
    expect(replaced.created[0]!.token).not.toBe(q!.token);
    // The old card can't come back while table 3 has an active code; switching the new one off lets it.
    const clash = await send("owner", "PATCH", `/qr/${q!.token}`, { active: true });
    expect(clash.status).toBe(409);
    expect(await store.kv.get(keys.qr(q!.token))).toBeNull();
    const newer = replaced.created[0]!.token;
    await owner("PATCH", `/qr/${newer}`, { active: false });
    await owner("PATCH", `/qr/${q!.token}`, { active: true });
    expect(await store.kv.get(keys.qr(q!.token))).toBe(seed.branchA.id);
    expect(await store.kv.get(keys.qr(newer))).toBeNull();
    // Nor can another code be moved onto a table that has one.
    const [table1] = (await owner<{ token: string; table: string | null }[]>("GET", `/branches/${seed.branchA.id}/qr`)).filter((x) => x.table === "1");
    expect((await send("owner", "PATCH", `/qr/${table1!.token}`, { table: "2" })).status).toBe(409);
  });

  it("keep working when the branch's menu, prices and name change", async () => {
    const before = await (await get("owner", `/qr/${seed.branchA.qrToken}/code.svg`)).text();
    const dish = (await owner<{ id: string; price: number | null }[]>("GET", `/branches/${seed.branchA.id}/products`)).find((p) => p.price != null)!;
    await owner("PATCH", `/products/${dish.id}`, { price: dish.price! + 1000 });
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    expect(await store.kv.get(keys.qr(seed.branchA.qrToken))).toBe(seed.branchA.id);
    expect(await (await get("owner", `/qr/${seed.branchA.qrToken}/code.svg`)).text()).toBe(before);
  });
});

describe("exports", () => {
  it("serves each code as SVG, PNG and PDF", async () => {
    const svg = await get("owner", `/qr/${seed.branchA.qrToken}/code.svg?caption=1`);
    expect(svg.headers.get("content-type")).toBe("image/svg+xml");
    expect(await svg.text()).toContain(">Tables</text>");
    const png = await get("owner", `/qr/${seed.branchA.qrToken}/code.png?scale=6`);
    expect(png.headers.get("content-type")).toBe("image/png");
    expect(readPng(new Uint8Array(await png.arrayBuffer()))).toBe(`https://menu.example/m/${seed.branchA.qrToken}`);
    const pdf = await get("owner", `/qr/${seed.branchA.qrToken}/code.pdf`);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(new TextDecoder().decode(await pdf.arrayBuffer())).toContain("(Seekh Mashwy - Test Branch A) Tj");
    expect((await get("owner", `/qr/nope/code.png`)).status).toBe(404);
    expect((await get("owner", `/qr/${seed.branchA.qrToken}/code.gif`)).status).toBe(404);
  });

  it("prints a sheet of every active table card, in table order, six to a page", async () => {
    const res = await get("owner", `/branches/${seed.branchA.id}/qr/sheet.pdf`);
    const pdf = new TextDecoder().decode(await res.arrayBuffer());
    const titles = [...pdf.matchAll(/\/F2 18 Tf [\d.]+ [\d.]+ Td \((.*?)\) Tj/g)].map((m) => m[1]);
    expect(titles).toEqual(["Tables", "Table 1", "Table 2", "Table 3", "Table 4", "Table 5", "Table 6", "Table 7", "Table 8", "Table 9"]);
    expect(pdf.match(/\/Type \/Page /g)).toHaveLength(2); // 10 cards, six to a page
    const one = new TextDecoder().decode(await (await get("owner", `/branches/${seed.branchA.id}/qr/sheet.pdf?tokens=${seed.branchA.qrToken}`)).arrayBuffer());
    expect(one.match(/\/F2 18 Tf/g)).toHaveLength(1);
  });
});
