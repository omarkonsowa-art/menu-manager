import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderMenu } from "../apps/guest/src/render";
import { cssFor } from "../apps/guest/src/styles";
import { setBrandLogo } from "../scripts/set-brand-logo";
import { DEFAULT_SIMPLE, derivePalettes, designCss, designProblems, designTokens, localToInstant, PAPER_DARK, PAPER_LIGHT, TEMPLATES, type BrandDesign, type Branding, type ContactLinks, type MenuSnapshot } from "@menu/core";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Brand visual design (PRD section 8, permissions plan D8): a draft theme kept apart from what
 * guests see, templates that keep the brand's branding, banners per branch on a schedule, and the
 * branding approval rule (Marketing needs a brand manager or Owner; they don't need anyone).
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
const at = (local: string) => localToInstant(local, "Africa/Cairo");

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let store: ReturnType<typeof memoryStore>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let roleIds: Record<string, string>;
const tokens: Record<string, string> = {};
let owner: ApiCall;
let brandMgr: ApiCall;
let marketing: ApiCall;
let branchMarketing: ApiCall;

type Res = { status: number; body: Record<string, any> };
const raw = async (who: string, method: string, path: string, body?: unknown): Promise<Res> => {
  const res = await api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[who]}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

const invite = async (email: string, roleKey: string, scopeType: string, scopeId: string) => {
  await owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roleIds[roleKey], scopeType, scopeId }] });
  tokens[email] = await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD);
  return client(api, tokens[email]!);
};

const live = (branchId: string): MenuSnapshot => store.liveSnapshot(branchId)!;
const liveDesign = (branchId: string): BrandDesign => live(branchId).brand.design!;
type DesignState = { revision: number; saved: boolean; design: { template: string; layout: Record<string, string>; branding: any }; warnings: string[]; css: string; fontsUrl: string; live: { version: number; publishedAt: string } | null; liveDesign: { template: string } | null; changes: string[]; branches: { branchId: string; upToDate: boolean; liveVersion: number | null }[] };
const design = () => owner<DesignState>("GET", `/brands/${seed.brandId}/design`);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  tokens.owner = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  roleIds = Object.fromEntries(roles.filter((r) => r.starterKey).map((r) => [r.starterKey!, r.id]));
  brandMgr = await invite("brand@local.test", "brand_manager", "brand", seed.brandId);
  marketing = await invite("marketing@local.test", "marketing", "brand", seed.brandId);
  branchMarketing = await invite("marketing-a@local.test", "marketing", "branch", seed.branchA.id);
  await invite("branch@local.test", "branch_manager", "branch", seed.branchA.id);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("templates", () => {
  it("lists the mockup look first, with the fonts to choose from", async () => {
    const lib = await owner<{ templates: { key: string }[]; fonts: { id: string }[] }>("GET", "/design/templates");
    expect(lib.templates.map((t) => t.key)).toEqual(["charcoal-gold", "classic-cards", "warm-paper"]);
    expect(lib.fonts.map((f) => f.id)).toEqual(expect.arrayContaining(["reem-kufi", "ibm-plex-sans-arabic"]));
  });

  it("include warm paper, whose colors are the simple-mode colors for the default accent", () => {
    expect(derivePalettes(DEFAULT_SIMPLE)).toEqual({ light: PAPER_LIGHT, dark: PAPER_DARK });
  });

  it("are seeded on Seekh Mashwy and carried to guests as design tokens", async () => {
    const d = await design();
    expect(d).toMatchObject({ revision: 1, saved: true, design: { template: "charcoal-gold" } });
    expect(d.branches.every((b) => b.upToDate)).toBe(true);
    const shipped = liveDesign(seed.branchA.id);
    expect(shipped).toMatchObject({ version: 1, template: "charcoal-gold", branding: { fonts: { display: "reem-kufi", body: "ibm-plex-sans-arabic" } }, banners: [] });
    expect(d.css).toContain("--ember:#9A7419");
    expect(d.css).toContain("@media (prefers-color-scheme: dark)");
    expect(d.fontsUrl).toBe("https://fonts.googleapis.com/css2?family=Reem+Kufi:wght@500;600;700&family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap");
  });
});

describe("the draft design", () => {
  it("refuses stale saves, bad values, and people without branding.edit", async () => {
    const d = await design();
    expect((await raw("owner", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision - 1, layout: { card: "grid" } })).status).toBe(409);
    expect((await raw("owner", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { light: { accent: "red" } } })).status).toBe(400);
    expect((await raw("owner", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { logoUrl: "javascript:alert(1)" } })).status).toBe(400);
    expect((await raw("owner", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { colour: "x" } })).status).toBe(400);
    expect((await raw("branch@local.test", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, layout: { card: "grid" } })).status).toBe(403);
    // Branding is brand-level only (D8): Marketing on one branch can't change it.
    expect((await raw("marketing-a@local.test", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, layout: { card: "grid" } })).status).toBe(403);
    expect((await design()).revision).toBe(d.revision);
  });

  it("saves one color at a time and warns about hard-to-read text", async () => {
    const d = await design();
    const saved = await brandMgr<{ revision: number; warnings: string[]; design: DesignState["design"] }>("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { light: { ink: "#BBBBBB" } } });
    expect(saved.revision).toBe(d.revision + 1);
    expect(saved.design.branding.light.accent).toBe("#9A7419");
    expect(saved.warnings.join(" ")).toMatch(/light: main text on the background is hard to read/);
    // Nothing reaches guests yet.
    expect(liveDesign(seed.branchA.id).branding.light.ink).toBe("#1F1B18");
    expect((await design()).branches.every((b) => !b.upToDate)).toBe(true);
  });

  it("takes the template key with a save, so an undo of a template switch can be saved", async () => {
    const d = await design();
    expect((await raw("owner", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, template: "nope" })).status).toBe(404);
    const back = await owner<{ revision: number; design: DesignState["design"] }>("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, template: "classic-cards", layout: TEMPLATES[1]!.layout });
    expect(back.design.template).toBe("classic-cards");
    const again = await owner<{ design: DesignState["design"] }>("PATCH", `/brands/${seed.brandId}/design`, { revision: back.revision, template: "charcoal-gold", layout: TEMPLATES[0]!.layout });
    expect(again.design).toMatchObject({ template: "charcoal-gold", layout: TEMPLATES[0]!.layout });
    expect((await design()).liveDesign).toMatchObject({ template: "charcoal-gold" });
  });

  it("sets Arabic fonts, heading size, line height and density apart, applied by the guest page's CSS", async () => {
    const d = await design();
    const bad = (branding: unknown) => raw("owner", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding });
    expect((await bad({ density: "huge" })).status).toBe(400);
    expect((await bad({ headingScale: 2 })).status).toBe(400);
    expect((await bad({ fonts: { displayAr: "nope" } })).status).toBe(400);
    const saved = await owner<{ revision: number; css: string; fontsUrl: string }>("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { fonts: { displayAr: "aref-ruqaa", bodyAr: "tajawal" }, headingScale: 1.1, lineHeight: "relaxed", density: "compact" } });
    expect(saved.css).toMatch(/:root:lang\(ar\)\{--font-display:"Aref Ruqaa"[^}]*--font-body:"Tajawal"/);
    expect(saved.css).toContain("--heading-scale:1.1");
    expect(saved.css).toContain("--line-height:1.65");
    expect(saved.css).toContain("--dish-pad:10px");
    expect(saved.fontsUrl).toContain("Aref+Ruqaa");
    // Linked again, and back to the defaults.
    const back = await owner<{ css: string }>("PATCH", `/brands/${seed.brandId}/design`, { revision: saved.revision, branding: { fonts: { displayAr: null, bodyAr: null }, headingScale: 1, lineHeight: "normal", density: "balanced" } });
    expect(back.css).not.toContain(":lang(ar)");
    expect(back.css).not.toContain("--dish-pad");
  });

  it("stores curated component styles, drawn on the guest page as classes, and only the ones that differ", async () => {
    const d = await design();
    const bad = (branding: unknown) => raw("owner", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding });
    expect((await bad({ components: { soldOut: "hidden" } })).status).toBe(400);
    expect((await bad({ components: { css: "x" } })).status).toBe(400);
    expect((await bad({ components: { sticky: "no" } })).status).toBe(400);
    const components = { photo: "large", ratio: "4:3", nav: "tabs", sticky: false, price: "beside", soldOut: "overlay" } as const;
    const saved = await owner<{ revision: number; design: { branding: Branding } }>("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { components } });
    expect(saved.design.branding.components).toEqual(components);

    const snap = live(seed.branchA.id);
    const plain = renderMenu(snap, "ar", "qr");
    expect(/<html[^>]*class="([^"]*)"/.exec(plain)?.[1] ?? "").not.toContain("c-");
    snap.brand.design = { ...snap.brand.design!, layout: { ...snap.brand.design!.layout, card: "list" }, branding: { ...snap.brand.design!.branding, components } };
    const withPhoto = Object.values(snap.products)[0]!;
    withPhoto.photo = { id: "a".repeat(32), brandId: seed.brandId, original: "jpeg", format: "webp", widths: [480, 960], width: 960, height: 720, focal: null };
    const page = renderMenu(snap, "ar", "qr");
    const classes = /<html[^>]*class="([^"]*)"/.exec(page)![1]!.split(" ");
    expect(classes).toEqual(expect.arrayContaining(["c-photo-large", "c-ratio-43", "c-nav-tabs", "c-unstick", "c-price-beside", "c-sold-overlay"]));
    // Large photos ask for files as wide as the screen.
    expect(page).toContain('sizes="(max-width:480px) 100vw,480px"');
    await owner("PATCH", `/brands/${seed.brandId}/design`, { revision: saved.revision, branding: { components: null } });
  });

  it("keeps a dark logo, an icon and the logo's place in the header, and draws them on the guest page", async () => {
    const d = await design();
    const bad = (branding: unknown) => raw("owner", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding });
    expect((await bad({ logo: { darkUrl: "http://x.test/l.png" } })).status).toBe(400);
    expect((await bad({ logo: { height: 200 } })).status).toBe(400);
    expect((await bad({ logo: { branchSize: 40 } })).status).toBe(400);
    expect((await bad({ logo: { branchBold: "yes" } })).status).toBe(400);
    expect((await bad({ logo: { align: "middle" } })).status).toBe(400);
    expect((await bad({ logo: { fit: "fill" } })).status).toBe(400);
    const logo = { darkUrl: "https://cdn.test/dark.png", iconUrl: "https://cdn.test/icon.png", align: "center", height: 120, padding: 4, branchSize: 16, branchBold: true } as const;
    const saved = await owner<{ revision: number; design: { branding: Branding }; warnings?: string[] }>("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { logo } });
    expect(saved.design.branding.logo).toEqual(logo);

    const snap = live(seed.branchA.id);
    const branding = { ...snap.brand.design!.branding, logoUrl: "https://cdn.test/main.png", logo };
    snap.brand.design = { ...snap.brand.design!, layout: { ...snap.brand.design!.layout, header: "both" }, branding };
    const page = renderMenu(snap, "en", "qr");
    expect(page).toContain('<link rel="icon" href="https://cdn.test/icon.png">');
    expect(page).toContain('<img class="logo l" src="https://cdn.test/main.png"');
    expect(page).toContain('<img class="logo d" src="https://cdn.test/dark.png"');
    // Logo and name: the brand name follows the logos.
    expect(page).toMatch(/class="logo d"[^>]*><span class="ar"/);
    // Each scheme picks its logo; the size and place are the same in both.
    expect(page).toContain("--logo-light:block;--logo-dark:none");
    expect(snap.brand.design.branding.dark ? page.includes("--logo-light:none;--logo-dark:block") : true).toBe(true);
    expect(page).toContain("--logo-align:center");
    expect(page).toContain("--logo-height:120px");
    expect(page).toContain("--branch-size:16px");
    expect(page).toContain("--branch-weight:700");
    // The brand name alone: no logo, no dark logo.
    snap.brand.design = { ...snap.brand.design, layout: { ...snap.brand.design.layout, header: "wordmark" } };
    expect(renderMenu(snap, "en", "qr")).not.toContain('class="logo');
    await owner("PATCH", `/brands/${seed.brandId}/design`, { revision: saved.revision, branding: { logo: null } });
  });

  it("draws a cover on every section with Cover images: the picked one, else the first dish photo, else a plain band", () => {
    const snap = live(seed.branchA.id);
    const cats = snap.categories.filter((c) => c.productIds.some((id) => snap.products[id]));
    const [picked, fromDish, bare] = cats;
    for (const id of [...fromDish!.productIds, ...bare!.productIds]) {
      const p = snap.products[id];
      if (p) Object.assign(p, { photo: null, imageUrl: null });
    }
    const first = snap.products[fromDish!.productIds.find((id) => snap.products[id])!]!;
    first.imageUrl = "https://cdn.test/dish.jpg";
    const branding = { ...snap.brand.design!.branding, sectionCovers: { [picked!.id]: "https://cdn.test/cover.jpg" } };
    snap.brand.design = { ...snap.brand.design!, layout: { ...snap.brand.design!.layout, sections: "covers" }, branding };
    const page = renderMenu(snap, "en", "qr");
    const head = (id: string) => new RegExp(`<section id="${id}"[^>]*>(<div class="cover"[^>]*>)`).exec(page)?.[1];
    expect(head(picked!.id)).toContain("https://cdn.test/cover.jpg");
    expect(head(fromDish!.id)).toContain("https://cdn.test/dish.jpg");
    expect(head(bare!.id)).toBe('<div class="cover">');
    // Plain headings: no covers at all.
    snap.brand.design = { ...snap.brand.design, layout: { ...snap.brand.design.layout, sections: "plain" } };
    expect(renderMenu(snap, "en", "qr")).not.toContain('class="cover"');
  });

  it("keeps contact links and footer lines, drops cleared links, and shows them at the end of the menu", async () => {
    const d = await design();
    expect((await raw("owner", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { links: { style: "loud" } } })).status).toBe(400);
    const links: ContactLinks = { order: ["whatsapp", "instagram"], style: "icons", labels: { whatsapp: { en: "Chat with us" } } };
    const footer = { tax: { en: "Prices include VAT.", ar: "الأسعار شاملة الضريبة." } };
    const social = { instagram: "https://www.instagram.com/seekh", whatsapp: "+201012345678", website: "https://seekh.test" };
    let saved = await owner<{ revision: number; design: { branding: Branding } }>("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { social, links, footer } });
    expect(saved.design.branding).toMatchObject({ social, links, footer });
    saved = await owner("PATCH", `/brands/${seed.brandId}/design`, { revision: saved.revision, branding: { social: { ...social, website: "" } } });
    expect(saved.design.branding.social).toEqual({ instagram: social.instagram, whatsapp: social.whatsapp });

    const snap = live(seed.branchA.id);
    snap.brand.design = { ...snap.brand.design!, branding: { ...snap.brand.design!.branding, social, links, footer } };
    const page = renderMenu(snap, "en", "qr");
    const info = /<section class="info" id="links">([\s\S]*?)<\/section>/.exec(page)![1]!;
    expect(info).toContain("info-links icons");
    expect(info.indexOf("wa.me/201012345678")).toBeLessThan(info.indexOf("instagram.com/seekh"));
    expect(info).toContain('<span lang="en">Chat with us</span><span lang="ar">واتساب</span>');
    expect(page).toContain('<p class="info-note">Prices include VAT.</p>');
    await owner("PATCH", `/brands/${seed.brandId}/design`, { revision: saved.revision, branding: { links: null, footer: null } });
  });

  it("shows the footer as one text on the bottom bar, older lines joined in front of the note", async () => {
    const snap = live(seed.branchA.id);
    const footer = { tax: { en: "Prices include VAT.", ar: "الأسعار شاملة الضريبة." } };
    const note = { en: "Thank you!", ar: "" };
    snap.brand.design = { ...snap.brand.design!, branding: { ...snap.brand.design!.branding, footer, note } };
    const page = renderMenu(snap, "ar", "qr");
    const bar = /<nav class="tabbar"[\s\S]*?<\/nav>/.exec(page)![0];
    // Both languages are drawn; Arabic falls back to English where it's empty.
    expect(bar).toContain('<a class="tabnote" href="#info"><span lang="en" dir="ltr">Prices include VAT. Thank you!</span><span lang="ar" dir="rtl">الأسعار شاملة الضريبة.</span></a>');
    expect(page).toContain('<p class="info-note">الأسعار شاملة الضريبة.</p>');
    // With Order off the bar stays for the footer; without a footer there's no line.
    expect(cssFor()).toContain(".tabbar:not(:has(.tabnote))");
    snap.brand.design = { ...snap.brand.design!, branding: { ...snap.brand.design!.branding, footer: null, note: undefined } };
    expect(renderMenu(snap, "en", "qr")).not.toContain("tabnote\"");
  });

  it("keeps the brand's branding when switching templates, unless asked to take the template's", async () => {
    let d = await design();
    await brandMgr("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { light: { ink: "#1F1B18", accent: "#7A1F1F" } } });
    d = await design();
    const switched = await brandMgr<{ revision: number; design: DesignState["design"] }>("POST", `/brands/${seed.brandId}/design/template`, { revision: d.revision, template: "classic-cards" });
    expect(switched.design.template).toBe("classic-cards");
    expect(switched.design.layout).toEqual(TEMPLATES[1]!.layout);
    expect(switched.design.branding.light.accent).toBe("#7A1F1F");
    expect(switched.design.branding.fonts.display).toBe("reem-kufi");
    const adopted = await brandMgr<{ design: DesignState["design"] }>("POST", `/brands/${seed.brandId}/design/template`, { revision: switched.revision, template: "classic-cards", adoptBranding: true });
    expect(adopted.design.branding.fonts.display).toBe("el-messiri");
    expect((await raw("owner", "POST", `/brands/${seed.brandId}/design/template`, { revision: switched.revision + 1, template: "nope" })).status).toBe(404);
  });

  it("can be previewed against a branch's live menu before release", async () => {
    const p = await owner<{ draft: { design: BrandDesign; css: string }; live: { css: string } }>("GET", `/brands/${seed.brandId}/design/preview?branchId=${seed.branchA.id}`);
    expect(p.draft.design.template).toBe("classic-cards");
    expect(p.draft.css).not.toBe(p.live.css);
    expect(p.live.css).toContain("--ember:#9A7419");
  });

  it("is drawn in the dashboard as the guest page itself, with photos from the guest site", async () => {
    const me = await owner<{ guestBaseUrl: string }>("GET", "/auth/me");
    expect(me.guestBaseUrl).toBe("http://menu.local");
    const snap = live(seed.branchA.id);
    const page = renderMenu(snap, "en", "preview", new Date(), { preview: { guestBaseUrl: me.guestBaseUrl } });
    expect(page).toContain('<base href="http://menu.local/">');
    // The frame has no guest worker to fetch the menu data from, so it comes with the page.
    const url = /data-menu="data:application\/json,([^"]*)"/.exec(page)?.[1];
    expect(JSON.parse(decodeURIComponent(url!)).publicationId).toBe(snap.publicationId);
    // Guests' own pages are unchanged.
    const guest = renderMenu(snap, "en", "qr");
    expect(guest).not.toContain("<base");
    expect(guest).toContain(`data-menu="/m/qr/menu.json?pub=${snap.publicationId}"`);
  });
});

describe("releasing the design", () => {
  it("is summarized against the live version, and never rides along with a branch publish", async () => {
    const d = await design();
    expect(d.live).toMatchObject({ version: 1 });
    expect(d.changes).toEqual(expect.arrayContaining(["Layout changed: template charcoal-gold → classic-cards", "Colors changed"]));
    const changes = await owner<{ changes: { category: string; text: string }[] }>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(changes.changes.filter((c) => c.category === "branding")).toEqual([]);
    // A price or dish publish keeps the design the branch already shows.
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    expect(liveDesign(seed.branchA.id).template).toBe("charcoal-gold");
  });

  it("lets a brand manager publish their own changes (no one else needed) as a new version", async () => {
    const res = await brandMgr<{ version: number; results: { branchId: string; status: string }[] }>("POST", `/brands/${seed.brandId}/design/release`, {});
    expect(res.version).toBe(2);
    expect(res.results.map((r) => r.status)).toEqual(["published", "published"]);
    expect(liveDesign(seed.branchB.id).template).toBe("classic-cards");
    const d = await design();
    expect(d.branches.every((b) => b.upToDate && b.liveVersion === 2)).toBe(true);
    expect(d).toMatchObject({ live: { version: 2 }, changes: [] });
    const again = await brandMgr<{ version: number; results: { status: string }[] }>("POST", `/brands/${seed.brandId}/design/release`, {});
    expect(again.version).toBe(2);
    expect(again.results.map((r) => r.status)).toEqual(["unchanged", "unchanged"]);
  });

  it("needs a brand manager or Owner to publish Marketing's changes", async () => {
    const d = await design();
    await marketing("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { radius: 4 } });
    // Marketing can't publish the design, and a branch publish doesn't carry it either.
    expect((await raw("marketing@local.test", "POST", `/brands/${seed.brandId}/design/release`, {})).status).toBe(403);
    expect((await raw("branch@local.test", "POST", `/brands/${seed.brandId}/design/release`, {})).status).toBe(403);
    expect((await raw("branch@local.test", "POST", `/branches/${seed.branchA.id}/publish`)).status).toBe(200);
    expect(liveDesign(seed.branchA.id).branding.radius).not.toBe(4);
    await brandMgr("POST", `/brands/${seed.brandId}/design/release`, { branchIds: [seed.branchA.id] });
    expect(liveDesign(seed.branchA.id).branding.radius).toBe(4);
    expect(liveDesign(seed.branchB.id).branding.radius).not.toBe(4);
    const after = await design();
    expect(after.branches.map((b) => b.liveVersion)).toEqual([3, 2]);
  });

  it("starts a new branch from the published design, not the draft", async () => {
    const d = await design();
    await owner("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { radius: 12 } });
    const c = await owner<{ id: string }>("POST", `/brands/${seed.brandId}/branches`, { slug: "test-c", nameEn: "Test Branch C", nameAr: "الفرع التجريبي ج" });
    await owner("POST", `/branches/${c.id}/activate-all`);
    await owner("POST", `/branches/${c.id}/publish`);
    expect(liveDesign(c.id).branding.radius).toBe(4);
    const back = await design();
    await owner("PATCH", `/brands/${seed.brandId}/design`, { revision: back.revision, branding: { radius: 4 } });
  });

  it("goes to every chosen branch or none", async () => {
    const d = await design();
    await marketing("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { radius: 6 } });
    const res = await raw("branch@local.test", "POST", `/brands/${seed.brandId}/design/release`, { branchIds: [seed.branchA.id, seed.branchB.id] });
    expect(res.status).toBe(403);
    expect(liveDesign(seed.branchA.id).branding.radius).toBe(4);
    await owner("POST", `/brands/${seed.brandId}/design/release`, { branchIds: [seed.branchA.id] });
    expect(liveDesign(seed.branchA.id).branding.radius).toBe(6);
    expect((await raw("owner", "POST", `/brands/${seed.brandId}/design/release`, { branchIds: ["brn_missing"] })).status).toBe(404);
  });

  it("keeps every published version in the design history, newest first, to restore as the draft", async () => {
    type V = { version: number; publishedBy: string | null; branches: number; changes: string[]; design: BrandDesign };
    const { versions } = await marketing<{ versions: V[] }>("GET", `/brands/${seed.brandId}/design/versions`);
    expect(versions.map((v) => v.version)).toEqual([4, 3, 2, 1]);
    expect(versions[0]).toMatchObject({ branches: 1, changes: ["Shapes, shadows or background changed"] });
    expect(versions[0]!.design.branding.radius).toBe(6);
    expect(versions[0]!.publishedBy).toBeTruthy();
    expect(versions[2]!.changes).toEqual(expect.arrayContaining(["Layout changed: template charcoal-gold → classic-cards"]));
    expect(versions.at(-1)!.changes).toEqual(["Design set: template charcoal-gold"]);
    expect(Object.keys(versions[0]!.design).sort()).toEqual(["branding", "layout", "template"]);
    // Restoring is a draft save: guests keep the live design until the next release.
    const d = await design();
    await owner("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, ...versions[2]!.design });
    expect((await design()).design.branding.radius).toBe(versions[2]!.design.branding.radius);
    expect(liveDesign(seed.branchA.id).branding.radius).toBe(6);
    expect((await raw("nobody", "GET", `/brands/${seed.brandId}/design/versions`)).status).toBe(401);
  });
});

describe("the page surface", () => {
  const warm = TEMPLATES.find((x) => x.key === "warm-paper")!;
  const withSurface = (background: Branding["background"]) => ({ branding: { ...structuredClone(warm.branding), background } });

  it("is plain, warm paper, subtle grain or an image, and nothing else", () => {
    for (const background of [{ kind: "plain" }, { kind: "paper" }, { kind: "grain" }, { kind: "image", imageUrl: "https://example.com/bg.jpg" }] as Branding["background"][]) {
      expect(designProblems({ template: warm.key, layout: warm.layout, branding: withSurface(background).branding }).problems).toEqual([]);
    }
    const parchment = { template: warm.key, layout: warm.layout, branding: { ...withSurface({ kind: "plain" }).branding, background: { kind: "parchment" } as unknown as Branding["background"] } };
    expect(designProblems(parchment).problems.join(" ")).toMatch(/background must be/);
  });

  it("draws a faint texture under the page colors, with light specks in dark mode", () => {
    expect(designTokens(withSurface({ kind: "plain" }))["--texture"]).toBeUndefined();
    const grain = withSurface({ kind: "grain" });
    expect(designTokens(grain, "light")["--texture"]).toContain("feTurbulence");
    expect(designTokens(grain, "light")["--texture"]).toContain("0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.07 0");
    expect(designTokens(grain, "dark")["--texture"]).toContain("0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0.05 0");
    expect(designTokens(withSurface({ kind: "paper" }), "dark")["--texture"]).toMatch(/^radial-gradient\(rgb\(255 245 230/);
    // Safe inside the page's <style>: no raw angle brackets.
    expect(designCss(grain)).not.toMatch(/[<>]/);
  });
});

describe("the brand logo", () => {
  const logo = new Uint8Array(readFileSync(fileURLToPath(new URL("../brand-assets/seekh-mashwy/logo.png", import.meta.url))));
  const upload = (who: string, bytes: Uint8Array<ArrayBuffer>, name = "logo.png") => {
    const form = new FormData();
    form.append("logo", new File([bytes], name));
    return api.request(`/api/brands/${seed.brandId}/logo`, { method: "POST", headers: { authorization: `Bearer ${tokens[who]}` }, body: form });
  };

  it("uploads, checked from its bytes, by people with branding.edit only", async () => {
    expect((await upload("branch@local.test", logo)).status).toBe(403);
    expect((await upload("owner", new TextEncoder().encode("<svg onload=alert(1)>"), "logo.png")).status).toBe(400);
    const res = await upload("owner", logo);
    expect(res.status).toBe(201);
    const { logoUrl } = (await res.json()) as { logoUrl: string };
    expect(logoUrl).toMatch(new RegExp(`^/media/${seed.brandId}/[0-9a-f]{32}\\.png$`));
    expect(store.r2Keys()).toContain(logoUrl.slice(1));
  });

  it("shows in the guest menu header once the design is released", async () => {
    const { logoUrl } = (await (await upload("owner", logo)).json()) as { logoUrl: string };
    const d = await design();
    await owner("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, layout: { header: "logo" }, branding: { logoUrl } });
    await owner("POST", `/brands/${seed.brandId}/design/release`, {});
    expect(liveDesign(seed.branchA.id).branding.logoUrl).toBe(logoUrl);
    expect(renderMenu(live(seed.branchA.id), "ar", "qr")).toContain(`src="${logoUrl}"`);
    // Anything else on our own site is still refused.
    const again = await design();
    expect((await raw("owner", "PATCH", `/brands/${seed.brandId}/design`, { revision: again.revision, branding: { logoUrl: "/m/elsewhere.png" } })).status).toBe(400);
  });

  it("can be loaded on the test setup by the staging logo script, keeping the colors", async () => {
    const colors = (await design()).design.branding.colors;
    const lines: string[] = [];
    await setBrandLogo(dbHandle.db, store, { brandSlug: "Seekh Mashwy", file: new Uint8Array(logo), log: (l) => lines.push(l) });
    const d = await design();
    expect(d.design.layout.header).toBe("logo");
    expect(d.design.branding.colors).toEqual(colors);
    expect(liveDesign(seed.branchB.id).branding.logoUrl).toBe(d.design.branding.logoUrl);
    expect(lines[0]).toContain(d.design.branding.logoUrl);
  });
});

describe("banners", () => {
  let lunchId: string;

  it("need banner.edit on every branch they show on", async () => {
    const body = { headline: { en: "Lunch deal", ar: "عرض الغداء" }, badge: "-20%", style: "highlight", branchIds: [seed.branchA.id] };
    expect((await raw("marketing-a@local.test", "POST", `/brands/${seed.brandId}/banners`, { ...body, branchIds: [] })).status).toBe(403);
    expect((await raw("marketing-a@local.test", "POST", `/brands/${seed.brandId}/banners`, { ...body, branchIds: [seed.branchB.id] })).status).toBe(403);
    expect((await raw("marketing-a@local.test", "POST", `/brands/${seed.brandId}/banners`, { ...body, headline: { en: "" } })).status).toBe(400);
    expect((await raw("marketing-a@local.test", "POST", `/brands/${seed.brandId}/banners`, { ...body, imageUrl: "http://x.test/a.jpg" })).status).toBe(400);
    expect((await raw("marketing-a@local.test", "POST", `/brands/${seed.brandId}/banners`, { ...body, schedule: { weekly: [{ days: [9], start: "12:00", end: "16:00" }] } })).status).toBe(400);
    const res = await raw("marketing-a@local.test", "POST", `/brands/${seed.brandId}/banners`, { ...body, schedule: { weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "12:00", end: "16:00" }] } });
    expect(res.status).toBe(201);
    lunchId = res.body.id;
    expect((await raw("marketing-a@local.test", "PATCH", `/banners/${lunchId}`, { branchIds: [seed.branchA.id, seed.branchB.id] })).status).toBe(403);
    await owner("POST", `/brands/${seed.brandId}/banners`, { headline: { en: "Welcome", ar: "أهلاً" }, style: "deep", sort: 1 });
    expect((await branchMarketing<unknown[]>("GET", `/brands/${seed.brandId}/banners?branchId=${seed.branchA.id}`)).length).toBe(2);
    expect((await owner<unknown[]>("GET", `/brands/${seed.brandId}/banners?branchId=${seed.branchB.id}`)).length).toBe(1);
  });

  it("show on their branches and schedule once released", async () => {
    // The classic template shows one banner at a time; the carousel shows every banner on now.
    const one = await owner<{ draft: { banners: { id: string }[] } }>("GET", `/brands/${seed.brandId}/design/preview?branchId=${seed.branchA.id}&at=${at("2026-10-05T13:00").toISOString()}`);
    expect(one.draft.banners.map((b) => b.id)).toEqual([lunchId]);
    await owner("PATCH", `/brands/${seed.brandId}/design`, { revision: (await design()).revision, layout: { banner: "carousel" } });
    const lunch = await owner<{ draft: { banners: { id: string }[] } }>("GET", `/brands/${seed.brandId}/design/preview?branchId=${seed.branchA.id}&at=${at("2026-10-05T13:00").toISOString()}`);
    expect(lunch.draft.banners.map((b) => b.id)).toEqual([lunchId, expect.any(String)]);
    const evening = await owner<{ draft: { banners: { id: string }[] } }>("GET", `/brands/${seed.brandId}/design/preview?branchId=${seed.branchA.id}&at=${at("2026-10-05T19:00").toISOString()}`);
    expect(evening.draft.banners.map((b) => b.id)).not.toContain(lunchId);

    const changes = await owner<{ changes: { category: string; text: string }[]; needsApproval: string[] }>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(changes.changes.map((c) => c.text)).toEqual(expect.arrayContaining(["Banner added: Lunch deal", "Banner added: Welcome"]));
    expect(changes.needsApproval).toContain("branding");
    await owner("POST", `/brands/${seed.brandId}/design/release`, {});
    expect(liveDesign(seed.branchA.id).banners.map((b) => b.headline.en)).toEqual(["Lunch deal", "Welcome"]);
    expect(liveDesign(seed.branchB.id).banners.map((b) => b.headline.en)).toEqual(["Welcome"]);
    expect(liveDesign(seed.branchA.id).banners[0]).not.toHaveProperty("branchIds");
  });

  it("leave the menu at the next release once removed", async () => {
    await branchMarketing("POST", `/banners/${lunchId}/archive`);
    expect(liveDesign(seed.branchA.id).banners).toHaveLength(2);
    await owner("POST", `/brands/${seed.brandId}/design/release`, {});
    expect(liveDesign(seed.branchA.id).banners.map((b) => b.headline.en)).toEqual(["Welcome"]);
    expect((await raw("owner", "PATCH", `/banners/${lunchId}`, { badge: "-30%" })).status).toBe(400);
  });
});

describe("audit", () => {
  it("records design and banner changes against the brand", async () => {
    const rows = await owner<{ entity: string; action: string; brandId: string | null }[]>("GET", "/audit?entity=brand_design");
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.every((r) => r.brandId === seed.brandId)).toBe(true);
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["update", "design.release"]));
    const banners = await owner<{ action: string; brandId: string | null }[]>("GET", "/audit?entity=banner");
    expect(banners.map((r) => r.action).sort()).toEqual(["archive", "create", "create"]);
    expect(banners.every((r) => r.brandId === seed.brandId)).toBe(true);
    const publishes = await owner<{ action: string }[]>("GET", "/audit?entity=branch");
    expect(publishes.map((r) => r.action)).toContain("publish.design");
  });
});
