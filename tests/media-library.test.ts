import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BrandDesign, MenuSnapshot } from "@menu/core";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { renderMenu } from "../apps/guest/src/render";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * The brand media library (Menu Design spec section 42): an image is uploaded once and picked again
 * for logos, banners and page backgrounds.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
const png = new Uint8Array(readFileSync(fileURLToPath(new URL("../brand-assets/seekh-mashwy/logo.png", import.meta.url))));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let store: ReturnType<typeof memoryStore>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let owner: ApiCall;
let ownerToken: string;
let branchToken: string;

type Item = { id: string; folder: string; name: string; path: string; width: number; height: number; archived: boolean };
const raw = async (token: string, method: string, path: string, body?: unknown) => {
  const res = await api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const upload = async (token: string, fields: Record<string, string>, bytes: Uint8Array<ArrayBuffer> = png, name = "Ramadan banner.png") => {
  const form = new FormData();
  form.append("file", new File([bytes], name));
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = await api.request(`/api/brands/${seed.brandId}/media`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: form });
  return { status: res.status, body: (await res.json()) as Item };
};
const library = async (archived = false) => (await owner<{ items: Item[]; canEdit: boolean }>("GET", `/brands/${seed.brandId}/media${archived ? "?archived=1" : ""}`)).items;
const live = (branchId: string) => store.liveSnapshot(branchId) as MenuSnapshot;
const liveDesign = (branchId: string): BrandDesign => live(branchId).brand.design!;

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  ownerToken = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  const manager = roles.find((r) => r.starterKey === "branch_manager")!.id;
  await owner("POST", "/team/members", { email: "branchlib@local.test", name: "branch", grants: [{ roleId: manager, scopeType: "branch", scopeId: seed.branchA.id }] });
  branchToken = await acceptInvite(api, tokenFromEmail(mailer, "branchlib@local.test", "invite"), LOCAL_PASSWORD);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("the brand media library", () => {
  let banner: Item;

  it("keeps an uploaded image in a folder, checked from its bytes, named after the file", async () => {
    expect((await upload(ownerToken, { folder: "menus" })).status).toBe(400);
    expect((await upload(ownerToken, { folder: "banners" }, new TextEncoder().encode("<svg onload=alert(1)>"))).status).toBe(400);
    expect((await upload(branchToken, { folder: "banners" })).status).toBe(403);
    const res = await upload(ownerToken, { folder: "banners" });
    expect(res.status).toBe(201);
    banner = res.body;
    expect(banner).toMatchObject({ folder: "banners", name: "Ramadan banner", archived: false });
    expect(banner.path).toMatch(new RegExp(`^/media/${seed.brandId}/[0-9a-f]{32}\\.png$`));
    expect(banner.width).toBeGreaterThan(0);
    expect(store.r2Keys()).toContain(banner.path.slice(1));
    expect((await library()).map((i) => i.id)).toEqual([banner.id]);
  });

  it("is one image when the same file is uploaded again, and branch staff can see it but not change it", async () => {
    const again = await upload(ownerToken, { folder: "backgrounds", name: "Paper" });
    expect(again.body.id).toBe(banner.id);
    expect(again.body).toMatchObject({ folder: "backgrounds", name: "Ramadan banner" });
    expect((await library()).length).toBe(1);
    const seen = await raw(branchToken, "GET", `/brands/${seed.brandId}/media`);
    expect(seen.status).toBe(200);
    expect(seen.body.canEdit).toBe(false);
    expect((await raw(branchToken, "PATCH", `/brands/${seed.brandId}/media/${banner.id}`, { name: "x" })).status).toBe(403);
  });

  it("renames, moves and archives, and an archived image comes back when it's uploaded again", async () => {
    const path = `/brands/${seed.brandId}/media/${banner.id}`;
    expect((await raw(ownerToken, "PATCH", path, { folder: "menus" })).status).toBe(400);
    expect((await raw(ownerToken, "PATCH", path, { name: "Ramadan", folder: "banners" })).body).toMatchObject({ name: "Ramadan", folder: "banners" });
    expect((await raw(ownerToken, "PATCH", path, { archived: true })).body.archived).toBe(true);
    expect(await library()).toEqual([]);
    expect((await library(true)).map((i) => i.id)).toEqual([banner.id]);
    // The file stays: a published menu may still show it.
    expect(store.r2Keys()).toContain(banner.path.slice(1));
    expect((await upload(ownerToken, { folder: "banners" })).body).toMatchObject({ id: banner.id, archived: false, name: "Ramadan" });
    expect((await raw(ownerToken, "PATCH", `/brands/${seed.brandId}/media/med_missing`, { name: "x" })).status).toBe(404);
  });

  it("collects logos uploaded on the Brand Assets tab too", async () => {
    const form = new FormData();
    form.append("logo", new File([png], "Seekh logo.png"));
    const res = await api.request(`/api/brands/${seed.brandId}/logo`, { method: "POST", headers: { authorization: `Bearer ${ownerToken}` }, body: form });
    expect(res.status).toBe(201);
    // The same bytes as the banner: still one image, left in its folder.
    expect((await library()).map((i) => [i.id, i.folder])).toEqual([[banner.id, "banners"]]);
  });

  it("lets a banner and the page background use a library image, on the guest page", async () => {
    const created = await raw(ownerToken, "POST", `/brands/${seed.brandId}/banners`, { headline: { en: "Ramadan nights", ar: "ليالي رمضان" }, imageUrl: banner.path, style: "deep", badge: "" });
    expect(created.status).toBe(201);
    expect((await raw(ownerToken, "POST", `/brands/${seed.brandId}/banners`, { headline: { en: "x", ar: "" }, imageUrl: "/m/elsewhere.png", style: "deep", badge: "" })).status).toBe(400);
    const d = await owner<{ revision: number }>("GET", `/brands/${seed.brandId}/design`);
    const bad = await raw(ownerToken, "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { background: { kind: "image", imageUrl: "/m/elsewhere.png" } } });
    expect(bad.status).toBe(400);
    expect((await raw(ownerToken, "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { background: { kind: "image", imageUrl: banner.path } } })).status).toBe(200);
    await owner("POST", `/brands/${seed.brandId}/design/release`, {});
    expect(liveDesign(seed.branchA.id).branding.background).toEqual({ kind: "image", imageUrl: banner.path });
    const html = renderMenu(live(seed.branchA.id), "en", "qr");
    expect(html).toContain(`background-image:url(&quot;${banner.path}&quot;)`);
  });
});
