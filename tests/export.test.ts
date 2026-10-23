import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Organization data export (data.export): Owners only, complete, free of secrets, never another organization's data, and audited. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let brandMgrToken: string;
let branchMgrToken: string;
let otherOwnerToken: string;
let other: { orgId: string; brandId: string; branchId: string };
let ids: { menu: string; promotion: string; banner: string; approval: string; dish: string };
/** Every raw one-time token sent by email in this test, which must never appear in an export. */
const emailedTokens: string[] = [];

const exportAs = (token: string) => api.request("/api/organization/export", { headers: { authorization: `Bearer ${token}` } });

const invite = async (email: string, roleKey: string, scopeType: string, scopeId: string) => {
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roles.find((r) => r.starterKey === roleKey)!.id, scopeType, scopeId }] });
  const token = tokenFromEmail(mailer, email, "invite");
  emailedTokens.push(token);
  return acceptInvite(api, token, LOCAL_PASSWORD);
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  brandMgrToken = await invite("brand-manager@local.test", "brand_manager", "brand", seed.brandId);
  branchMgrToken = await invite("branch-manager@local.test", "branch_manager", "branch", seed.branchA.id);

  const owner = accounts.owner;
  const catalog = await owner<{ categories: { id: string }[]; products: { id: string }[] }>("GET", `/brands/${seed.brandId}/catalog`);
  const dish = catalog.products[0]!.id;
  const menu = await owner<{ id: string }>("POST", `/brands/${seed.brandId}/menus`, { nameEn: "Breakfast", nameAr: "الإفطار", categoryIds: [catalog.categories[0]!.id] });
  await owner("PUT", `/branches/${seed.branchA.id}/menus/${menu.id}`, { fallback: true });
  const promotion = await owner<{ id: string }>("POST", `/brands/${seed.brandId}/promotions`, { nameEn: "Lunch deal", nameAr: "عرض الغداء", kind: "percent_off", value: 10, branchIds: [seed.branchA.id], productIds: [dish] });
  const banner = await owner<{ id: string }>("POST", `/brands/${seed.brandId}/banners`, { kicker: { en: "New", ar: "جديد" }, headline: { en: "Mixed Grill", ar: "مشويات" }, meta: { en: "", ar: "" } });
  await owner("PUT", `/branches/${seed.branchA.id}/products/${dish}`, { priceOverride: 12300 });
  // A brand manager's master price change needs someone else's approval: one approval request.
  const brandMgr = client(api, brandMgrToken);
  await brandMgr("PATCH", `/products/${catalog.products[1]!.id}`, { price: 65400 });
  const approval = await brandMgr<{ id: string }>("POST", `/branches/${seed.branchB.id}/approval-requests`);
  ids = { menu: menu.id, promotion: promotion.id, banner: banner.id, approval: approval.id, dish };

  // A password reset leaves a one-time token in the database too.
  await api.request("/api/auth/forgot-password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "owner2@local.test" }) });
  emailedTokens.push(tokenFromEmail(mailer, "owner2@local.test", "reset"));

  // A second organization, set up the same way from the platform console.
  const org = await accounts.admin<{ id: string }>("POST", "/platform/organizations", { name: "Other Kitchen Co" });
  await accounts.admin("POST", `/platform/organizations/${org.id}/owners`, { email: "owner3@other.test", name: "Other Owner" });
  const otherInvite = tokenFromEmail(mailer, "owner3@other.test", "invite");
  emailedTokens.push(otherInvite);
  otherOwnerToken = await acceptInvite(api, otherInvite, LOCAL_PASSWORD);
  const otherOwner: ApiCall = client(api, otherOwnerToken);
  const otherBrand = await otherOwner<{ id: string }>("POST", "/brands", { slug: "zz-hidden-grill", nameEn: "ZZ Hidden Grill", nameAr: "شواية" });
  const otherBranch = await otherOwner<{ id: string }>("POST", `/brands/${otherBrand.id}/branches`, { slug: "downtown", nameEn: "ZZ Downtown", nameAr: "وسط البلد" });
  other = { orgId: org.id, brandId: otherBrand.id, branchId: otherBranch.id };
}, 60_000);

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

type Export = {
  schemaVersion: number;
  exportedAt: string;
  contents: Record<string, string>;
  counts: Record<string, number>;
  organization: { id: string; name: string };
  brands: {
    id: string;
    design: unknown;
    catalog: { categories: { id: string; placements: unknown[] }[]; products: { id: string; price: number | null; optionGroups: { options: unknown[] }[] }[] };
    menus: { id: string }[];
    promotions: { id: string }[];
    banners: { id: string }[];
    branches: { id: string; menus: { menuId: string; fallback: boolean }[]; products: { productId: string; priceOverride: number | null }[]; optionPrices: unknown[]; qrCodes: { token: string }[] }[];
  }[];
  publications: { id: string; branchId: string; kind: string; createdAt: string; publishedBy: string; publishedByName: string | null; source: unknown }[];
  approvals: { policies: unknown[]; requests: { id: string }[] };
  team: { people: Record<string, unknown>[]; roles: { starterKey: string | null }[]; grants: { userId: string }[] };
  auditLog: { action: string; organizationId: string }[];
};

describe("organization export", () => {
  let res: Response;
  let text: string;
  let data: Export;

  beforeAll(async () => {
    res = await exportAs(accounts.owners[0]!.token);
    text = await res.text();
    data = JSON.parse(text) as Export;
  });

  it("downloads as a dated JSON file named after the organization", () => {
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="tfg-mabroom-export-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(data.schemaVersion).toBe(1);
    expect(Number.isNaN(Date.parse(data.exportedAt))).toBe(false);
    expect(Object.keys(data.contents)).toEqual(expect.arrayContaining(["organization", "brands", "publications", "approvals", "team", "auditLog", "excluded"]));
  });

  it("contains the brand, its master catalog, menus, promotions, banners and design", () => {
    expect(data.organization).toMatchObject({ id: accounts.orgId, name: "TFG & Mabroom" });
    expect(data.brands.map((b) => b.id)).toEqual([seed.brandId]);
    const brand = data.brands[0]!;
    expect(brand.catalog.products.length).toBe(seed.accepted.created);
    expect(brand.catalog.categories.length).toBeGreaterThan(0);
    expect(brand.catalog.categories.some((c) => c.placements.length > 0)).toBe(true);
    expect(brand.catalog.products.find((p) => p.optionGroups.length)?.optionGroups[0]!.options.length).toBeGreaterThan(0);
    expect(brand.design).toBeTruthy();
    expect(brand.menus.map((m) => m.id)).toContain(ids.menu);
    expect(brand.promotions.map((p) => p.id)).toContain(ids.promotion);
    expect(brand.banners.map((b) => b.id)).toContain(ids.banner);
  });

  it("contains each branch with its schedules, dish settings, branch prices and QR codes", () => {
    const branches = data.brands[0]!.branches;
    expect(branches.map((b) => b.id).sort()).toEqual([seed.branchA.id, seed.branchB.id].sort());
    const a = branches.find((b) => b.id === seed.branchA.id)!;
    expect(a.menus).toContainEqual(expect.objectContaining({ menuId: ids.menu, fallback: true }));
    expect(a.products.find((p) => p.productId === ids.dish)?.priceOverride).toBe(12300);
    expect(a.products.length).toBe(seed.accepted.created);
    expect(Array.isArray(a.optionPrices)).toBe(true);
    expect(a.qrCodes.map((q) => q.token)).toContain(seed.branchA.qrToken);
  });

  it("contains publish history, approvals, team and the audit log", () => {
    const pubs = data.publications.filter((p) => p.branchId === seed.branchA.id);
    expect(pubs.length).toBeGreaterThan(0);
    expect(pubs[0]).toMatchObject({ kind: "full", publishedByName: "Owner One" });
    expect(pubs[0]!.source).toBeTruthy();
    expect(data.approvals.requests.map((r) => r.id)).toContain(ids.approval);
    expect(data.team.people.map((p) => p.email)).toEqual(expect.arrayContaining(["owner1@local.test", "brand-manager@local.test", "branch-manager@local.test"]));
    expect(data.team.roles.map((r) => r.starterKey)).toContain("owner");
    expect(data.team.grants.length).toBeGreaterThanOrEqual(4);
    expect(data.auditLog.length).toBeGreaterThan(10);
    expect(data.auditLog.every((e) => e.organizationId === accounts.orgId)).toBe(true);
    expect(data.counts.brands).toBe(1);
    expect(data.counts.branches).toBe(2);
  });

  it("never contains passwords, sessions or one-time tokens", async () => {
    expect(text).not.toMatch(/passwordHash|password_hash|tokenHash|token_hash|pbkdf2/i);
    for (const p of data.team.people) expect(Object.keys(p)).not.toContain("passwordHash");
    const sessionTokens = [...accounts.owners.map((o) => o.token), brandMgrToken, branchMgrToken, accounts.adminToken];
    for (const t of [...sessionTokens, ...emailedTokens]) expect(text).not.toContain(t);
    // And none of what is stored for them either.
    const stored = await dbHandle.db.execute(sql`select password_hash as v from core.users where password_hash is not null union all select token_hash from core.sessions union all select token_hash from email_tokens`);
    const values = ((stored as unknown as { rows?: { v: string }[] }).rows ?? (stored as unknown as { v: string }[])).map((r) => r.v);
    expect(values.length).toBeGreaterThan(0);
    for (const v of values) expect(text).not.toContain(v);
  });

  it("never contains another organization's data", async () => {
    expect(text).not.toContain(other.orgId);
    expect(text).not.toContain(other.brandId);
    expect(text).not.toContain(other.branchId);
    expect(text).not.toMatch(/ZZ Hidden Grill|owner3@other\.test|Other Kitchen Co/);
    // And the other organization's export holds only its own.
    const theirs = JSON.parse(await (await exportAs(otherOwnerToken)).text()) as Export;
    expect(theirs.organization.id).toBe(other.orgId);
    expect(theirs.brands.map((b) => b.id)).toEqual([other.brandId]);
    expect(JSON.stringify(theirs)).not.toContain(seed.brandId);
  });

  it("is audited with who exported and the counts", async () => {
    const log = await client(api, accounts.owners[0]!.token)<{ action: string; actor: string; organizationId: string; after: { counts: Record<string, number> } }[]>("GET", "/audit?action=data.export");
    const entry = log.find((e) => e.organizationId === accounts.orgId)!;
    expect(entry.actor).toBe(data.team.people.find((p) => p.email === "owner1@local.test")!.id);
    expect(entry.after.counts).toMatchObject({ brands: 1, branches: 2, products: seed.accepted.created });
  });
});

describe("who may export", () => {
  it("refuses brand and branch managers", async () => {
    for (const token of [brandMgrToken, branchMgrToken]) {
      const res = await exportAs(token);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: string }).error).toMatch(/data\.export/);
    }
  });

  it("refuses platform accounts and signed-out requests", async () => {
    expect((await exportAs(accounts.adminToken)).status).toBe(403);
    expect((await api.request("/api/organization/export")).status).toBe(401);
  });
});
