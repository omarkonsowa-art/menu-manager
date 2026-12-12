import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { checkPhotoFiles, detectFrame, parseFrame, photoFrameVars, sniffImage, variantWidths, type DishPhoto, type MenuSnapshot } from "@menu/core";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { startGuest } from "../scripts/local-env";
import { acceptInvite, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { renderMenu } from "../apps/guest/src/render";

/**
 * Dish photos (PRD section 8, media): uploads checked from their bytes, stored under immutable
 * per-brand keys, served by the guest worker with long caching, and pinned in each publication.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

/* ----- just enough of each format for the header checks (the API never decodes pixels) ----- */
const pad = (head: number[], size = 64) => new Uint8Array([...head, ...new Array(Math.max(0, size - head.length)).fill(0)]);
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const png = (w: number, h: number) => pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...be32(13), ...ascii("IHDR"), ...be32(w), ...be32(h), 8, 6, 0, 0, 0]);
const jpeg = (w: number, h: number) =>
  pad([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3]);
const webp = (w: number, h: number, salt = 0) => pad([...ascii("RIFF"), 50, 0, 0, 0, ...ascii("WEBPVP8X"), 10, 0, 0, 0, 0, 0, 0, 0, ...le24(w - 1), ...le24(h - 1), salt]);
const webpLossy = (w: number, h: number) => pad([...ascii("RIFF"), 50, 0, 0, 0, ...ascii("WEBPVP8 "), 30, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a, w & 255, w >> 8, h & 255, h >> 8]);
const webpLossless = (w: number, h: number) => {
  const bits = ((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14);
  return pad([...ascii("RIFF"), 50, 0, 0, 0, ...ascii("WEBPVP8L"), 10, 0, 0, 0, 0x2f, bits & 255, (bits >>> 8) & 255, (bits >>> 16) & 255, (bits >>> 24) & 255]);
};

/** A full upload for an original of w×h: the original plus each resized WebP. */
const uploadOf = (original: Uint8Array, w: number, h: number, extra: (f: FormData) => void = () => {}) => {
  const form = new FormData();
  form.append("original", new File([original as BlobPart], "../../evil name.jpg"));
  for (const vw of variantWidths(w)) form.append(`w${vw}`, new File([webp(vw, Math.round((h * vw) / w)) as BlobPart], `w${vw}`));
  extra(form);
  return form;
};

describe("reading uploads", () => {
  it("finds the real format and size from the bytes", () => {
    expect(sniffImage(png(4000, 3000))).toEqual({ format: "png", width: 4000, height: 3000 });
    expect(sniffImage(jpeg(1600, 1200))).toEqual({ format: "jpeg", width: 1600, height: 1200 });
    expect(sniffImage(webp(1280, 960))).toEqual({ format: "webp", width: 1280, height: 960 });
    expect(sniffImage(webpLossy(640, 480))).toEqual({ format: "webp", width: 640, height: 480 });
    expect(sniffImage(webpLossless(320, 240))).toEqual({ format: "webp", width: 320, height: 240 });
    expect(sniffImage(pad(ascii("GIF89a")))).toBeNull();
    expect(sniffImage(pad(ascii("<svg xmlns")))).toBeNull();
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
  });

  it("makes 320, 640 and 1280, never wider than the photo", () => {
    expect(variantWidths(4000)).toEqual([320, 640, 1280]);
    expect(variantWidths(1000)).toEqual([320, 640, 1000]);
    expect(variantWidths(640)).toEqual([320, 640]);
    expect(variantWidths(200)).toEqual([200]);
  });

  it("checks every resized file against the original", () => {
    const set = (w: number, h: number) => new Map(variantWidths(w).map((vw) => [vw, webp(vw, Math.round((h * vw) / w))]));
    expect(checkPhotoFiles(png(4000, 3000), set(4000, 3000))).toMatchObject({ ok: true, original: "png", format: "webp", widths: [320, 640, 1280], width: 1280, height: 960 });
    // Sideways phone photo: the browser resizes it upright.
    expect(checkPhotoFiles(jpeg(1600, 1000), set(1000, 1600))).toMatchObject({ ok: true, widths: [320, 640, 1000], width: 1000, height: 1600 });
    expect(checkPhotoFiles(png(6000, 5000), set(6000, 5000))).toMatchObject({ ok: false, problems: ["The photo is larger than 25 megapixels"] });
    const stretched = set(4000, 3000);
    stretched.set(640, webp(640, 640));
    expect(checkPhotoFiles(png(4000, 3000), stretched).ok).toBe(false);
    const missing = set(4000, 3000);
    missing.delete(1280);
    expect(checkPhotoFiles(png(4000, 3000), missing)).toMatchObject({ ok: false, problems: ["The 1280 px version is missing"] });
    const pngVariant = set(4000, 3000);
    pngVariant.set(320, png(320, 240));
    expect(checkPhotoFiles(png(4000, 3000), pngVariant).ok).toBe(false);
  });
});

describe("dish photos end to end", () => {
  let guest: Awaited<ReturnType<typeof startGuest>>;
  let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
  let api: ReturnType<typeof createApi>;
  let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
  let owner: ApiCall;
  let admin: ApiCall;
  let mailer: MemoryMailer;
  let ownerToken: string;
  let dishId: string;
  let photo: DishPhoto;

  const raw = (token: string, method: string, path: string, body?: FormData | object) =>
    api.request(`/api${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body instanceof FormData || !body ? {} : { "content-type": "application/json" }) }, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
  const live = async (branchId: string) => (await (await guest.mf.dispatchFetch(`http://menu.local/m/${branchId === seed.branchA.id ? seed.branchA.qrToken : seed.branchB.qrToken}/menu.json`)).json()) as MenuSnapshot;
  const page = async () => (await guest.mf.dispatchFetch(`http://menu.local/m/${seed.branchA.qrToken}`, { headers: { "accept-language": "en" } })).text();

  beforeAll(async () => {
    guest = await startGuest();
    dbHandle = await createLocalDb();
    mailer = new MemoryMailer();
    api = createApi({ db: dbHandle.db, store: guest.store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
    const accounts = await seedAccounts(api, dbHandle.db, mailer);
    owner = accounts.owner;
    admin = accounts.admin;
    ownerToken = accounts.owners[0]!.token;
    seed = await seedSeekhMashwy(owner, xlsx);
    const snap = await live(seed.branchA.id);
    dishId = snap.categories[0]!.productIds[0]!;
  }, 120_000);

  afterAll(async () => {
    await guest?.mf.dispose();
    await dbHandle?.close().catch(() => {});
  });

  it("refuses files that aren't really photos, whatever they are called", async () => {
    const form = new FormData();
    form.append("original", new File([new TextEncoder().encode("<script>alert(1)</script>")], "dish.jpg", { type: "image/jpeg" }));
    const res = await raw(ownerToken, "POST", `/products/${dishId}/photo`, form);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("JPG, PNG or WebP");

    const tooBig = await raw(ownerToken, "POST", `/products/${dishId}/photo`, uploadOf(png(6000, 5000), 6000, 5000));
    expect(tooBig.status).toBe(400);
    const wrongShape = uploadOf(png(2000, 1500), 2000, 1500);
    wrongShape.set("w640", new File([webp(640, 200) as BlobPart], "w640"));
    expect((await raw(ownerToken, "POST", `/products/${dishId}/photo`, wrongShape)).status).toBe(400);
  });

  it("stores the original and each width under the brand's own immutable keys", async () => {
    const res = await raw(ownerToken, "POST", `/products/${dishId}/photo`, uploadOf(jpeg(2000, 1500), 2000, 1500, (f) => (f.set("focalX", "30"), f.set("focalY", "70"))));
    expect(res.status).toBe(201);
    photo = (await res.json()) as DishPhoto;
    expect(photo).toMatchObject({ brandId: seed.brandId, original: "jpeg", format: "webp", widths: [320, 640, 1280], width: 1280, height: 960, focal: { x: 30, y: 70 } });
    expect(photo.id).toMatch(/^[0-9a-f]{32}$/);
    const keys = (await (await guest.mf.getR2Bucket("SNAPSHOTS")).list({ prefix: `media/${seed.brandId}/` })).objects.map((o) => o.key).sort();
    expect(keys).toEqual([`media/${seed.brandId}/${photo.id}-1280.webp`, `media/${seed.brandId}/${photo.id}-320.webp`, `media/${seed.brandId}/${photo.id}-640.webp`, `media/${seed.brandId}/${photo.id}.jpg`]);

    const catalog = await owner<{ products: { id: string; photo?: DishPhoto; imageUrl: string | null }[] }>("GET", `/brands/${seed.brandId}/catalog`);
    const p = catalog.products.find((x) => x.id === dishId)!;
    expect(p.photo).toEqual(photo);
    expect(p.imageUrl).toBe(`/media/${seed.brandId}/${photo.id}-640.webp`);

    const media = await raw(ownerToken, "GET", `/media/${seed.brandId}/${photo.id}-320.webp`);
    expect(media.status).toBe(200);
    expect(media.headers.get("content-type")).toBe("image/webp");
  });

  it("serves the files from the guest worker with year-long immutable caching", async () => {
    const res = await guest.mf.dispatchFetch(`http://menu.local/media/${seed.brandId}/${photo.id}-640.webp`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(sniffImage(new Uint8Array(await res.arrayBuffer()))).toMatchObject({ format: "webp", width: 640 });
    for (const bad of [`/media/${seed.brandId}/..%2fsnapshots`, `/media/${seed.brandId}/${photo.id}.svg`, `/media/x/${photo.id}-640.webp`]) {
      expect((await guest.mf.dispatchFetch(`http://menu.local${bad}`)).status).toBe(404);
    }
  });

  it("goes live with the next publish, with sizes, dimensions and lazy loading", async () => {
    expect((await page()).includes(photo.id)).toBe(false);
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    expect((await live(seed.branchA.id)).products[dishId]!.photo).toEqual(photo);
    const html = await page();
    const img = html.match(new RegExp(`<img src="/media/${seed.brandId}/${photo.id}-640\\.webp"[^>]*>`))?.[0] ?? "";
    expect(img).toContain(`srcset="/media/${seed.brandId}/${photo.id}-320.webp 320w,/media/${seed.brandId}/${photo.id}-640.webp 640w,/media/${seed.brandId}/${photo.id}-1280.webp 1280w"`);
    expect(img).toContain('width="1280" height="960"');
    expect(img).toContain("object-position:30% 70%");
    expect(img).toContain('sizes="');
    // The first dish of the menu is above the fold: no lazy loading.
    expect(img).not.toContain('loading="lazy"');
  });

  it("only lets people who can edit the catalog and upload media change photos", async () => {
    const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
    const roleIds = Object.fromEntries(roles.filter((r) => r.starterKey).map((r) => [r.starterKey!, r.id]));
    for (const [email, role, scopeType, scopeId] of [["staff-photo@local.test", "staff", "branch", seed.branchA.id], ["mkt-photo@local.test", "marketing", "brand", seed.brandId]] as const) {
      await owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roleIds[role], scopeType, scopeId }] });
      const token = await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD);
      expect((await raw(token, "POST", `/products/${dishId}/photo`, uploadOf(png(400, 300), 400, 300))).status).toBe(403);
      expect((await raw(token, "DELETE", `/products/${dishId}/photo`)).status).toBe(403);
    }
    expect((await raw("not-a-token", "POST", `/products/${dishId}/photo`, uploadOf(png(400, 300), 400, 300))).status).toBe(401);
  });

  it("keeps each publication on the photo it was published with, through removal and rollback", async () => {
    const withPhoto = (await live(seed.branchA.id)).publicationId;
    // A new photo replaces it in the draft only.
    const next = (await (await raw(ownerToken, "POST", `/products/${dishId}/photo`, uploadOf(png(800, 600), 800, 600))).json()) as DishPhoto;
    expect(next.id).not.toBe(photo.id);
    expect(next.widths).toEqual([320, 640, 800]);
    expect((await live(seed.branchA.id)).products[dishId]!.photo!.id).toBe(photo.id);

    // Focal point, then removal.
    expect((await raw(ownerToken, "PATCH", `/products/${dishId}/photo`, { focal: { x: 150, y: 2 } })).status).toBe(400);
    expect(((await (await raw(ownerToken, "PATCH", `/products/${dishId}/photo`, { focal: { x: 10, y: 20 } })).json()) as DishPhoto).focal).toEqual({ x: 10, y: 20 });
    const changes = await owner<{ changes: { text: string }[] }>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(JSON.stringify(changes)).toContain("image");
    expect((await raw(ownerToken, "DELETE", `/products/${dishId}/photo`)).status).toBe(200);
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    const removed = await live(seed.branchA.id);
    expect(removed.products[dishId]!.photo).toBeUndefined();
    expect(removed.products[dishId]!.imageUrl).toBeNull();
    // The old files are still there for the earlier publication.
    expect((await guest.mf.dispatchFetch(`http://menu.local/media/${seed.brandId}/${photo.id}-640.webp`)).status).toBe(200);
    const old = (await (await guest.mf.dispatchFetch(`http://menu.local/m/${seed.branchA.qrToken}/menu.json?pub=${withPhoto}`)).json()) as { products: Record<string, { photo?: DishPhoto }> };
    expect(old.products[dishId]!.photo).toEqual(photo);

    // Going back brings back that exact photo.
    await owner("POST", `/branches/${seed.branchA.id}/rollback`, { publicationId: withPhoto });
    expect((await live(seed.branchA.id)).products[dishId]!.photo).toEqual(photo);
  });

  it("saves the framing sent with an upload, and changes it later without touching the files", async () => {
    const res = await raw(ownerToken, "POST", `/products/${dishId}/photo`, uploadOf(jpeg(3000, 2000), 3000, 2000, (f) => { f.append("frame", JSON.stringify({ x: 10, y: 20, w: 60, h: 50 })); f.append("bg", "#FFFFFF"); }));
    expect(res.status).toBe(201);
    const framed = (await res.json()) as DishPhoto;
    expect(framed).toMatchObject({ frame: { x: 10, y: 20, w: 60, h: 50 }, bg: "#ffffff" });
    // A box outside the photo, or one without the colour around it, is refused.
    expect((await raw(ownerToken, "PATCH", `/products/${dishId}/photo`, { frame: { x: 60, y: 0, w: 50, h: 50 } })).status).toBe(400);
    expect((await raw(ownerToken, "PATCH", `/products/${dishId}/photo`, { frame: { x: 0, y: 0, w: 50, h: 50 }, bg: null })).status).toBe(400);
    const moved = (await (await raw(ownerToken, "PATCH", `/products/${dishId}/photo`, { frame: { x: 0, y: 0, w: 80, h: 80 } })).json()) as DishPhoto;
    expect(moved).toMatchObject({ id: framed.id, widths: framed.widths, frame: { x: 0, y: 0, w: 80, h: 80 }, bg: "#ffffff" });
    // Back to filling the frame; the focal point is its own setting.
    const filled = (await (await raw(ownerToken, "PATCH", `/products/${dishId}/photo`, { frame: null, focal: { x: 30, y: 40 } })).json()) as DishPhoto;
    expect(filled).toMatchObject({ frame: null, focal: { x: 30, y: 40 } });
    expect((await raw(ownerToken, "POST", `/products/${dishId}/photo`, uploadOf(jpeg(3000, 2000), 3000, 2000, (f) => f.append("frame", "{nope")))).status).toBe(400);
  });

  it("keeps other organizations out", async () => {
    const org = await admin<{ id: string }>("POST", "/platform/organizations", { name: "Other Org" });
    await admin("POST", `/platform/organizations/${org.id}/owners`, { email: "other-owner@local.test", name: "Other" });
    const other = await acceptInvite(api, tokenFromEmail(mailer, "other-owner@local.test", "invite"), LOCAL_PASSWORD);
    expect((await raw(other, "POST", `/products/${dishId}/photo`, uploadOf(png(400, 300), 400, 300))).status).toBe(404);
    expect((await raw(other, "PATCH", `/products/${dishId}/photo`, { focal: null })).status).toBe(404);
    expect((await raw(other, "GET", `/media/${seed.brandId}/${photo.id}-320.webp`)).status).toBe(404);
  });
});

describe("guest page with photos", () => {
  it("lazy loads photos below the fold and keeps the glyph under every photo", () => {
    const L = (s: string) => ({ en: s, ar: s });
    const ph = (id: string): DishPhoto => ({ id: id.padEnd(32, "0"), brandId: "brd_a", original: "jpeg", format: "webp", widths: [320, 640, 1280], width: 1280, height: 960, focal: null });
    const ids = ["a", "b", "c", "d", "e", "f"];
    const snap: MenuSnapshot = {
      schema: 1,
      publicationId: "pub_x",
      publishedAt: new Date(0).toISOString(),
      brand: { id: "brd_a", slug: "a", name: L("A"), defaultLocale: "en", currency: "EGP", theme: { primary: "#000", background: "#fff", surface: "#fff", text: "#000", fontEn: "Inter", fontAr: "Cairo" }, notice: null },
      branch: { id: "brn_a", slug: "a", name: L("A") },
      categories: [{ id: "c1", name: L("Grill"), productIds: ids }],
      products: Object.fromEntries(ids.map((id) => [id, { id, name: L(id), description: L(""), displayPrice: 100, priceIsFrom: false, availability: "available" as const, imageUrl: null, optionGroups: [], photo: ph(id) }])),
      unavailable: [],
    };
    const html = renderMenu(snap, "en", "tok", new Date(0));
    const imgs = html.match(/<img src="\/media\/[^>]*>/g) ?? [];
    expect(imgs).toHaveLength(6);
    expect(imgs.slice(0, 4).every((i) => !i.includes('loading="lazy"'))).toBe(true);
    expect(imgs.slice(4).every((i) => i.includes('loading="lazy"'))).toBe(true);
    expect(imgs.every((i) => i.includes('width="1280" height="960"') && i.includes('sizes="92px"'))).toBe(true);
    // The glyph stays under the photo, so a missing photo still leaves a drawn tile.
    expect(html).toMatch(/<div class="tile"><svg aria-hidden="true"><use href="#g-flame"\/><\/svg><img /);
  });
});

describe("framing the dish", () => {
  /** A w×h picture on a plain background with a darker "plate" in the given box (pixels). */
  const picture = (w: number, h: number, plate: { x: number; y: number; w: number; h: number } | null, bg = [250, 250, 250], noisy = false) => {
    const px = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const on = plate && x >= plate.x && x < plate.x + plate.w && y >= plate.y && y < plate.y + plate.h;
        const c = noisy ? [(x * 37) % 256, (y * 53) % 256, ((x + y) * 11) % 256] : on ? [120, 70, 40] : bg;
        px.set([c[0]!, c[1]!, c[2]!, 255], i);
      }
    return px;
  };

  it("finds the plate on a plain background, with a little room around it", () => {
    const { frame, bg } = detectFrame(picture(200, 133, { x: 60, y: 40, w: 80, h: 50 }), 200, 133);
    expect(bg).toBe("#fafafa");
    expect(frame).toEqual({ x: 27, y: 27, w: 46, h: 44 });
  });

  it("leaves photos alone when the dish fills them or the background isn't plain", () => {
    expect(detectFrame(picture(100, 100, { x: 3, y: 3, w: 94, h: 94 }), 100, 100)).toEqual({ frame: null, bg: "#fafafa" });
    expect(detectFrame(picture(100, 100, null, undefined, true), 100, 100)).toEqual({ frame: null, bg: null });
  });

  it("leaves cut-outs (transparent background) unframed, with no fill colour", () => {
    const px = picture(100, 125, { x: 30, y: 20, w: 40, h: 105 });
    // Everything but the dish is clear; canvas reports clear pixels as transparent black.
    for (let i = 0; i < px.length; i += 4) if (px[i] === 250) px.set([0, 0, 0, 0], i);
    expect(detectFrame(px, 100, 125)).toEqual({ frame: null, bg: null });
  });

  it("checks frame boxes", () => {
    expect(parseFrame({ x: 10, y: 10, w: 50, h: 50 })).toEqual({ x: 10, y: 10, w: 50, h: 50 });
    expect(parseFrame(null)).toBeNull();
    expect(parseFrame({ x: 60, y: 0, w: 50, h: 10 })).toBeUndefined();
    expect(parseFrame({ x: 0, y: 0, w: 2, h: 10 })).toBeUndefined();
    expect(parseFrame("x")).toBeUndefined();
  });

  it("draws a framed photo with the shared rule and asks for a sharper file", () => {
    const L = (s: string) => ({ en: s, ar: s });
    const photo: DishPhoto = { id: "a".repeat(32), brandId: "brd_a", original: "jpeg", format: "webp", widths: [320, 640, 1280], width: 1280, height: 853, focal: null, frame: { x: 20, y: 30, w: 45, h: 40 }, bg: "#ffffff" };
    expect(photoFrameVars(photo)).toBe("--cx:.425;--cy:.5;--fw:.45;--fh:.4;--fa:1.501;--pbg:#ffffff");
    const snap: MenuSnapshot = {
      schema: 1,
      publicationId: "pub_x",
      publishedAt: new Date(0).toISOString(),
      brand: { id: "brd_a", slug: "a", name: L("A"), defaultLocale: "en", currency: "EGP", theme: { primary: "#000", background: "#fff", surface: "#fff", text: "#000", fontEn: "Inter", fontAr: "Cairo" }, notice: null },
      branch: { id: "brn_a", slug: "a", name: L("A") },
      categories: [{ id: "c1", name: L("Grill"), productIds: ["a", "b"] }],
      products: {
        a: { id: "a", name: L("a"), description: L(""), displayPrice: 100, priceIsFrom: false, availability: "available", imageUrl: null, optionGroups: [], photo },
        b: { id: "b", name: L("b"), description: L(""), displayPrice: 100, priceIsFrom: false, availability: "available", imageUrl: null, optionGroups: [], photo: { ...photo, id: "b".repeat(32), frame: null, focal: { x: 10, y: 90 } } },
      },
      unavailable: [],
    };
    const html = renderMenu(snap, "en", "tok", new Date(0));
    expect(html).toContain('sizes="184px" width="1280" height="853" alt="" decoding="async" class="fr" style="--cx:.425;--cy:.5;--fw:.45;--fh:.4;--fa:1.501;--pbg:#ffffff">');
    expect(html).toContain('sizes="92px" width="1280" height="853" alt="" decoding="async" style="object-position:10% 90%">');
    expect(html).toContain("container-type:size");
  });
});
