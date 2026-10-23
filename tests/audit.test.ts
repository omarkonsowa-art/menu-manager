import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Audit log (permissions plan, section 6): complete, scoped to what each reader may see, permanent, and free of secrets. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

type Entry = { id: string; action: string; entity: string; brandId: string | null; branchId: string | null; actor: string; actorName: string | null; createdAt: string; after: unknown };

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let roleIds: Record<string, string>;
let otherBrand: { id: string };
let otherBranch: { id: string };
let brandMgr: ApiCall;
let branchAuditor: ApiCall;
let staff: ApiCall;

const invite = async (email: string, roleId: string, scopeType: string, scopeId: string) => {
  await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId, scopeType, scopeId }] });
  return client(api, await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD));
};

const status = async (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 500);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  otherBrand = await accounts.owner("POST", "/brands", { slug: "mabroom", nameEn: "Mabroom", nameAr: "مبروم" });
  otherBranch = await accounts.owner("POST", `/brands/${otherBrand.id}/branches`, { slug: "zayed", nameEn: "Zayed", nameAr: "زايد" });
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  roleIds = Object.fromEntries(roles.filter((r) => r.starterKey).map((r) => [r.starterKey!, r.id]));
  const auditor = await accounts.owner<{ id: string }>("POST", "/team/roles", { name: "Branch auditor", capabilities: ["audit.view", "catalog.view"] });
  brandMgr = await invite("brand-manager@local.test", roleIds.brand_manager!, "brand", seed.brandId);
  branchAuditor = await invite("auditor@local.test", auditor.id, "branch", seed.branchA.id);
  staff = await invite("staff@local.test", roleIds.staff!, "branch", seed.branchA.id);
  const dish = (await accounts.owner<{ id: string }[]>("GET", `/branches/${seed.branchB.id}/products`))[0]!;
  await accounts.owner("PUT", `/branches/${seed.branchB.id}/products/${dish.id}`, { availability: "sold_out" });
  await staff("PUT", `/branches/${seed.branchA.id}/products/${dish.id}`, { availability: "sold_out" });
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("what is recorded", () => {
  it("records brand and branch on each entry, including access given to branch staff", async () => {
    const log = await accounts.owner<Entry[]>("GET", "/audit?limit=500");
    const soldOut = log.find((e) => e.entity === "branch_product" && e.branchId === seed.branchA.id)!;
    expect(soldOut.brandId).toBe(seed.brandId);
    const staffGrant = log.find((e) => e.action === "grant.add" && e.branchId === seed.branchA.id);
    expect(staffGrant?.brandId).toBe(seed.brandId);
    expect(log.find((e) => e.action === "create" && e.entity === "brand" && e.brandId === otherBrand.id)).toBeTruthy();
  });

  it("names the person who did it", async () => {
    const log = await accounts.owner<Entry[]>("GET", "/audit?action=update&entity=branch_product");
    expect(log.map((e) => e.actorName)).toContain("staff");
  });

  it("never stores passwords or one-time tokens", async () => {
    const rows = await dbHandle.db.execute(sql`select before::text || ' ' || after::text as v from core.audit_log`);
    const text = JSON.stringify(rows);
    expect(text).not.toMatch(/pbkdf2|passwordHash|tokenHash/);
  });

  it("logs failed sign-ins against the account", async () => {
    await api.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "staff@local.test", password: "wrong-password" }) });
    const log = await accounts.owner<Entry[]>("GET", "/audit?action=auth.login_failed");
    expect(log[0]?.after).toEqual({ reason: "wrong_password" });
  });
});

describe("who can read it", () => {
  it("shows a brand manager their brand and its branches, not other brands", async () => {
    const log = await brandMgr<Entry[]>("GET", "/audit?limit=500");
    expect(log.length).toBeGreaterThan(0);
    expect(log.every((e) => e.brandId === seed.brandId)).toBe(true);
    expect(log.some((e) => e.branchId === seed.branchB.id)).toBe(true);
    expect(log.some((e) => e.brandId === otherBrand.id || e.branchId === otherBranch.id)).toBe(false);
  });

  it("shows a branch-level reader only their branch", async () => {
    const log = await branchAuditor<Entry[]>("GET", "/audit?limit=500");
    expect(log.length).toBeGreaterThan(0);
    expect(log.every((e) => e.branchId === seed.branchA.id)).toBe(true);
  });

  it("is closed to people without audit.view", async () => {
    expect(await status(staff("GET", "/audit"))).toBe(403);
  });

  it("is visible across organizations in the platform console only", async () => {
    const all = await accounts.admin<Entry[]>("GET", "/platform/audit?limit=500");
    expect(all.some((e) => e.entity === "organization")).toBe(true);
    expect(all.some((e) => e.entity === "branch_product")).toBe(true);
    expect(await status(accounts.owner("GET", "/platform/audit"))).toBe(403);
  });
});

describe("reading it", () => {
  it("filters by branch and by action family, and pages back in time", async () => {
    const branchB = await accounts.owner<Entry[]>("GET", `/audit?branchId=${seed.branchB.id}`);
    expect(branchB.every((e) => e.branchId === seed.branchB.id)).toBe(true);
    const publishes = await accounts.owner<Entry[]>("GET", "/audit?action=publish");
    expect(publishes.length).toBeGreaterThan(0);
    expect(publishes.every((e) => e.action === "publish" || e.action.startsWith("publish."))).toBe(true);
    const first = await accounts.owner<Entry[]>("GET", "/audit?limit=3");
    const next = await accounts.owner<Entry[]>("GET", `/audit?limit=3&before=${encodeURIComponent(first[2]!.createdAt)}`);
    expect(next.every((e) => e.createdAt < first[2]!.createdAt)).toBe(true);
    expect(await status(accounts.owner("GET", "/audit?from=yesterday-ish"))).toBe(400);
  });

  it("exports CSV that spreadsheets can't execute, and logs the export", async () => {
    await accounts.owner("PATCH", `/products/${(await accounts.owner<{ id: string }[]>("GET", `/branches/${seed.branchA.id}/products`))[0]!.id}`, { descriptionEn: "=HYPERLINK(\"http://x\")" });
    const res = await api.request("/api/audit?format=csv&entity=product", { headers: { authorization: `Bearer ${accounts.owners[0]!.token}` } });
    expect(res.headers.get("content-type")).toContain("text/csv");
    const csv = await res.text();
    expect(csv.split("\n")[0]).toMatch(/^time,actor,/);
    expect(csv).not.toMatch(/(^|,)"=/m);
    const log = await accounts.owner<Entry[]>("GET", "/audit?action=audit.export");
    expect(log.length).toBe(1);
  });
});

describe("permanence", () => {
  it("refuses to change or delete entries, even directly in the database", async () => {
    const refusal = (q: Promise<unknown>) => q.then(() => "allowed", (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);
    expect(await refusal(dbHandle.db.execute(sql`update core.audit_log set action = 'edited'`))).toMatch(/append-only/);
    expect(await refusal(dbHandle.db.execute(sql`delete from core.audit_log`))).toMatch(/append-only/);
    expect(await refusal(dbHandle.db.execute(sql`truncate core.audit_log`))).toMatch(/append-only/);
  });
});
