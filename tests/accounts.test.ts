import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { MAX_FAILED_LOGINS } from "../apps/api/src/routes/auth";
import { memoryStore } from "./helpers";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, sessionFrom, tokenFromEmail, type ApiCall } from "../scripts/seed";

/**
 * Sign-in, accounts, roles and permission checks (permissions plan: project files,
 * permissions/roles-and-approvals.md). The guest menu is not under test here, so KV and R2 are in memory.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let roleIds: Record<string, string>;
let dishId: string;

const status = async (p: Promise<unknown>) => {
  try {
    await p;
    return 200;
  } catch (err) {
    return (err as { status?: number }).status ?? 500;
  }
};

const login = async (email: string, password = LOCAL_PASSWORD) => {
  const res = await api.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  return { res, token: res.ok ? sessionFrom(res) : null };
};

/** Owner invites someone; they accept and get a signed-in client. */
const invite = async (by: ApiCall, email: string, grants: unknown[]): Promise<{ call: ApiCall; userId: string; token: string }> => {
  const { user } = await by<{ user: { id: string } }>("POST", "/team/members", { email, name: email.split("@")[0], grants });
  const token = await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD);
  return { call: client(api, token), userId: user.id, token };
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  roleIds = Object.fromEntries(roles.filter((r) => r.starterKey).map((r) => [r.starterKey!, r.id]));
  dishId = (await accounts.owner<{ id: string }[]>("GET", `/branches/${seed.branchA.id}/products`))[0]!.id;
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("sign-in", () => {
  it("refuses requests without a session", async () => {
    expect(await status(client(api)("GET", "/brands"))).toBe(401);
    expect(await status(client(api, "made-up-token")("GET", "/brands"))).toBe(401);
  });

  it("rejects a wrong password with the same message as an unknown email", async () => {
    const wrong = await login("owner1@local.test", "not-the-password");
    const unknown = await login("nobody@local.test");
    expect(wrong.res.status).toBe(401);
    expect(unknown.res.status).toBe(401);
    expect(await wrong.res.json()).toEqual(await unknown.res.json());
  });

  it("signs in with a session cookie that is HttpOnly", async () => {
    const { res } = await login("owner1@local.test");
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
  });

  it("signs out", async () => {
    const { token } = await login("owner2@local.test");
    const call = client(api, token!);
    await call("POST", "/auth/logout");
    expect(await status(call("GET", "/auth/me"))).toBe(401);
  });
});

describe("password guessing", () => {
  it(`pauses sign-in for an account after ${MAX_FAILED_LOGINS} wrong passwords, and a new password lifts it`, async () => {
    await invite(accounts.owner, "guessed@local.test", [{ roleId: roleIds.staff, scopeType: "branch", scopeId: seed.branchA.id }]);
    // A few typos, then a good sign-in, start the count again.
    for (let i = 0; i < MAX_FAILED_LOGINS - 1; i++) expect((await login("guessed@local.test", "wrong-password")).res.status).toBe(401);
    expect((await login("guessed@local.test")).res.status).toBe(200);
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) expect((await login("guessed@local.test", "wrong-password")).res.status).toBe(401);
    // Now even the right password waits.
    const locked = (await login("guessed@local.test")).res;
    expect(locked.status).toBe(429);
    expect(await locked.text()).toContain("Forgot password");
    // Other accounts are unaffected.
    expect((await login("owner2@local.test")).res.status).toBe(200);
    // Setting a new password by email lifts the pause.
    await api.request("/api/auth/forgot-password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "guessed@local.test" }) });
    const reset = await api.request("/api/auth/reset-password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: tokenFromEmail(mailer, "guessed@local.test", "reset"), password: "another-new-password" }) });
    expect(reset.status).toBe(200);
    expect((await login("guessed@local.test", "another-new-password")).res.status).toBe(200);
  });
});

describe("invitation and password emails", () => {
  it("sends a bilingual invitation naming the organization and role", () => {
    const m = mailer.last("owner1@local.test", "invite")!;
    expect(m.subject).toContain("TFG & Mabroom");
    expect(m.text).toContain("as Owner");
    expect(m.html).toContain('dir="rtl"');
    expect(m.text).toContain("http://app.local/accept-invite?token=");
  });

  it("does not let an invitation link be used twice", async () => {
    await accounts.owner("POST", "/team/members", { email: "once@local.test", grants: [{ roleId: roleIds.staff, scopeType: "branch", scopeId: seed.branchA.id }] });
    const token = tokenFromEmail(mailer, "once@local.test", "invite");
    await acceptInvite(api, token, LOCAL_PASSWORD);
    await expect(acceptInvite(api, token, LOCAL_PASSWORD)).rejects.toThrow(/expired or was already used/);
  });

  it("resets a password by email and signs out old sessions", async () => {
    const old = (await login("owner2@local.test")).token!;
    const forgot = await api.request("/api/auth/forgot-password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "Owner2@Local.test" }) });
    expect(forgot.status).toBe(200);
    const token = tokenFromEmail(mailer, "owner2@local.test", "reset");
    const reset = await api.request("/api/auth/reset-password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, password: "a-brand-new-password" }) });
    expect(reset.status).toBe(200);
    expect(await status(client(api, old)("GET", "/auth/me"))).toBe(401);
    expect((await login("owner2@local.test", "a-brand-new-password")).res.status).toBe(200);
    expect((await login("owner2@local.test")).res.status).toBe(401);
  });

  it("answers 'forgot password' the same way for unknown emails and sends nothing", async () => {
    const before = mailer.sent.length;
    const res = await api.request("/api/auth/forgot-password", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "nobody@local.test" }) });
    expect(await res.json()).toEqual({ ok: true });
    expect(mailer.sent.length).toBe(before);
  });

  it("refuses short passwords", async () => {
    await accounts.owner("POST", "/team/members", { email: "short@local.test", grants: [{ roleId: roleIds.staff, scopeType: "branch", scopeId: seed.branchA.id }] });
    await expect(acceptInvite(api, tokenFromEmail(mailer, "short@local.test", "invite"), "short")).rejects.toThrow(/at least 10/);
  });
});

describe("super admin console", () => {
  it("is closed to Owners, and the restaurant API is closed to admins", async () => {
    expect(await status(accounts.owner("GET", "/platform/organizations"))).toBe(403);
    expect(await status(accounts.admin("GET", "/brands"))).toBe(403);
    expect(await status(accounts.admin("PATCH", `/products/${dishId}`, { price: 1 }))).toBe(403);
  });

  it("lists both Owners with access to all brands", async () => {
    const owners = await accounts.admin<{ user: { email: string }; scope: unknown }[]>("GET", `/platform/organizations/${accounts.orgId}/owners`);
    expect(owners.map((o) => [o.user.email, o.scope])).toEqual([
      ["owner1@local.test", "all_brands"],
      ["owner2@local.test", "all_brands"],
    ]);
  });

  it("connects an Owner to chosen brands only", async () => {
    const other = await accounts.admin<{ id: string }>("POST", `/platform/organizations/${accounts.orgId}/brands`, { slug: "mabroom", nameEn: "Mabroom", nameAr: "مبروم" });
    await accounts.admin("POST", `/platform/organizations/${accounts.orgId}/owners`, { email: "mabroom-owner@local.test", name: "Mabroom Owner", brandIds: [other.id] });
    const owner = client(api, await acceptInvite(api, tokenFromEmail(mailer, "mabroom-owner@local.test", "invite"), LOCAL_PASSWORD));
    expect((await owner<{ id: string }[]>("GET", "/brands")).map((b) => b.id)).toEqual([other.id]);
    expect(await status(owner("GET", `/brands/${seed.brandId}/catalog`))).toBe(403);
  });

  it("lets only the console give the Owner role", async () => {
    expect(await status(accounts.owner("POST", "/team/members", { email: "sneaky@local.test", grants: [{ roleId: roleIds.owner, scopeType: "organization", scopeId: accounts.orgId }] }))).toBe(403);
  });

  it("does not manage restaurant staff from the console", async () => {
    const staff = await invite(accounts.owner, "console-staff@local.test", [{ roleId: roleIds.staff, scopeType: "branch", scopeId: seed.branchA.id }]);
    expect(await status(accounts.admin("POST", `/platform/users/${staff.userId}/disable`))).toBe(403);
  });

  it("disables an Owner account and ends its sessions", async () => {
    await accounts.admin("POST", `/platform/organizations/${accounts.orgId}/owners`, { email: "temp-owner@local.test", name: "Temp" });
    const token = await acceptInvite(api, tokenFromEmail(mailer, "temp-owner@local.test", "invite"), LOCAL_PASSWORD);
    const [u] = await dbHandle.db.select().from(schema.users).where(eq(schema.users.email, "temp-owner@local.test"));
    await accounts.admin("POST", `/platform/users/${u!.id}/disable`);
    expect(await status(client(api, token)("GET", "/brands"))).toBe(401);
    expect((await login("temp-owner@local.test")).res.status).toBe(401);
  });

  it("keeps at least one super admin", async () => {
    const [me] = await dbHandle.db.select().from(schema.users).where(eq(schema.users.email, "admin@local.test"));
    expect(await status(accounts.admin("DELETE", `/platform/admins/${me!.id}`))).toBe(400);
  });

  it("lets only super admins add admins", async () => {
    await accounts.admin("POST", "/platform/admins", { email: "ops@local.test", name: "Ops", platformRole: "platform_admin" });
    const ops = client(api, await acceptInvite(api, tokenFromEmail(mailer, "ops@local.test", "invite"), LOCAL_PASSWORD));
    expect(await status(ops("GET", "/platform/organizations"))).toBe(200);
    expect(await status(ops("POST", "/platform/admins", { email: "x@local.test", platformRole: "super_admin" }))).toBe(403);
  });

  it("hides other organizations' data from Owners", async () => {
    const org2 = await accounts.admin<{ id: string }>("POST", "/platform/organizations", { name: "Someone Else" });
    await accounts.admin("POST", `/platform/organizations/${org2.id}/owners`, { email: "other-org@local.test", name: "Other" });
    const other = client(api, await acceptInvite(api, tokenFromEmail(mailer, "other-org@local.test", "invite"), LOCAL_PASSWORD));
    expect(await other("GET", "/brands")).toEqual([]);
    expect(await status(other("GET", `/branches/${seed.branchA.id}/products`))).toBe(404);
    expect(await status(other("POST", `/branches/${seed.branchA.id}/publish`))).toBe(404);
    expect(await status(other("POST", "/team/members", { email: "x2@local.test", grants: [{ roleId: roleIds.staff, scopeType: "branch", scopeId: seed.branchA.id }] }))).toBe(404);
  });
});

describe("roles and permissions", () => {
  it("lets staff mark items sold out but not change prices or other branches", async () => {
    const staff = await invite(accounts.owner, "staff@local.test", [{ roleId: roleIds.staff, scopeType: "branch", scopeId: seed.branchA.id }]);
    expect(await status(staff.call("PUT", `/branches/${seed.branchA.id}/products/${dishId}`, { availability: "sold_out" }))).toBe(200);
    expect(await status(staff.call("PUT", `/branches/${seed.branchA.id}/products/${dishId}`, { priceOverride: 100 }))).toBe(403);
    expect(await status(staff.call("PUT", `/branches/${seed.branchB.id}/products/${dishId}`, { availability: "sold_out" }))).toBe(403);
    expect(await status(staff.call("PATCH", `/products/${dishId}`, { price: 100 }))).toBe(403);
    expect(await status(staff.call("POST", "/team/members", { email: "x3@local.test", grants: [{ roleId: roleIds.staff, scopeType: "branch", scopeId: seed.branchA.id }] }))).toBe(403);
  });

  it("lets a branch manager set branch prices and read the catalog, but not edit master content or see other branches", async () => {
    const bm = await invite(accounts.owner, "branch-manager@local.test", [{ roleId: roleIds.branch_manager, scopeType: "branch", scopeId: seed.branchA.id }]);
    expect(await status(bm.call("PUT", `/branches/${seed.branchA.id}/products/${dishId}`, { priceOverride: 12300 }))).toBe(200);
    // Branch prices need a brand manager's approval before publishing (tests/approvals.test.ts).
    expect(await status(bm.call("POST", `/branches/${seed.branchA.id}/publish`))).toBe(409);
    expect(await status(bm.call("GET", `/brands/${seed.brandId}/catalog`))).toBe(200);
    expect(await status(bm.call("PATCH", `/products/${dishId}`, { nameEn: "Renamed" }))).toBe(403);
    expect(await status(bm.call("GET", `/branches/${seed.branchB.id}/products`))).toBe(403);
    expect((await bm.call<{ id: string }[]>("GET", `/brands/${seed.brandId}/branches`)).map((b) => b.id)).toEqual([seed.branchA.id]);
  });

  it("lets a brand manager add staff but not give access they don't have", async () => {
    const brandMgr = await invite(accounts.owner, "brand-manager@local.test", [{ roleId: roleIds.brand_manager, scopeType: "brand", scopeId: seed.brandId }]);
    expect(await status(brandMgr.call("POST", "/team/members", { email: "bm-staff@local.test", grants: [{ roleId: roleIds.staff, scopeType: "branch", scopeId: seed.branchB.id }] }))).toBe(200);
    // Brand managers can't give organization-wide access, nor roles containing Owner-only capabilities.
    expect(await status(brandMgr.call("POST", "/team/members", { email: "x4@local.test", grants: [{ roleId: roleIds.staff, scopeType: "organization", scopeId: accounts.orgId }] }))).toBe(403);
    const powerful = await accounts.owner<{ id: string }>("POST", "/team/roles", { name: "Data exporter", capabilities: ["data.export", "catalog.view"] });
    expect(await status(brandMgr.call("POST", "/team/members", { email: "x5@local.test", grants: [{ roleId: powerful.id, scopeType: "brand", scopeId: seed.brandId }] }))).toBe(403);
    // And they can't change roles.
    expect(await status(brandMgr.call("POST", "/team/roles", { name: "Mine", capabilities: ["catalog.view"] }))).toBe(403);
  });

  it("applies role edits and removed access on the next request", async () => {
    const role = await accounts.owner<{ id: string }>("POST", "/team/roles", { name: "Shift lead", capabilities: ["availability.publish", "catalog.view"] });
    const lead = await invite(accounts.owner, "lead@local.test", [{ roleId: role.id, scopeType: "branch", scopeId: seed.branchA.id }]);
    expect(await status(lead.call("PUT", `/branches/${seed.branchA.id}/products/${dishId}`, { availability: "available" }))).toBe(200);
    await accounts.owner("PATCH", `/team/roles/${role.id}`, { capabilities: ["catalog.view"] });
    expect(await status(lead.call("PUT", `/branches/${seed.branchA.id}/products/${dishId}`, { availability: "sold_out" }))).toBe(403);
    expect(await status(lead.call("GET", `/branches/${seed.branchA.id}/products`))).toBe(200);
    const members = await accounts.owner<{ user: { id: string }; grants: { id: string }[] }[]>("GET", "/team/members");
    const grantId = members.find((m) => m.user.id === lead.userId)!.grants[0]!.id;
    await accounts.owner("DELETE", `/team/grants/${grantId}`);
    expect(await status(lead.call("GET", `/branches/${seed.branchA.id}/products`))).toBe(403);
    // A role nobody holds any more can be archived; the Owner role can't be edited.
    expect(await status(accounts.owner("POST", `/team/roles/${role.id}/archive`))).toBe(200);
    expect(await status(accounts.owner("PATCH", `/team/roles/${roleIds.owner}`, { capabilities: [] }))).toBe(403);
  });

  it("ignores expired access", async () => {
    const temp = await invite(accounts.owner, "seasonal@local.test", [{ roleId: roleIds.staff, scopeType: "branch", scopeId: seed.branchA.id, expiresAt: new Date(Date.now() + 86_400_000).toISOString() }]);
    expect(await status(temp.call("PUT", `/branches/${seed.branchA.id}/products/${dishId}`, { availability: "available" }))).toBe(200);
    await dbHandle.db.update(schema.grants).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.grants.userId, temp.userId));
    expect(await status(temp.call("PUT", `/branches/${seed.branchA.id}/products/${dishId}`, { availability: "available" }))).toBe(403);
  });

  it("records who did what in the audit log", async () => {
    const log = await accounts.owner<{ action: string; actorKind: string; organizationId: string }[]>("GET", "/audit");
    expect(log.every((e) => e.organizationId === accounts.orgId)).toBe(true);
    expect(log.some((e) => e.action === "grant.add" && e.actorKind === "platform")).toBe(true);
    expect(log.some((e) => e.action === "grant.remove" && e.actorKind === "merchant")).toBe(true);
  });

  it("reports what the signed-in person can do", async () => {
    const staffToken = (await login("staff@local.test")).token!;
    const me = await client(api, staffToken)<{ capabilities: string[]; grants: { roleName: string }[] }>("GET", "/auth/me");
    expect(me.grants.map((g) => g.roleName)).toEqual(["Staff"]);
    expect(me.capabilities).toEqual(["availability.submit", "availability.publish", "orders.prepare"]);
  });
});

describe("Resend email sender", () => {
  it("posts the message to Resend with the API key", async () => {
    const { ResendMailer } = await import("../apps/api/src/email/mailer");
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: "em_1" }), { status: 200 });
    }) as unknown as typeof fetch;
    await new ResendMailer("re_test", "Menu <no-reply@example.com>", fakeFetch).send({ to: "a@example.com", subject: "Hi", text: "t", html: "<p>t</p>", tag: "invite" });
    expect(calls[0]!.url).toBe("https://api.resend.com/emails");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer re_test");
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ from: "Menu <no-reply@example.com>", to: ["a@example.com"], subject: "Hi" });
  });

  it("fails loudly when Resend rejects the message", async () => {
    const { ResendMailer } = await import("../apps/api/src/email/mailer");
    const fakeFetch = (async () => new Response("domain not verified", { status: 403 })) as unknown as typeof fetch;
    await expect(new ResendMailer("re_test", "x@example.com", fakeFetch).send({ to: "a@example.com", subject: "s", text: "t", html: "h", tag: "reset" })).rejects.toThrow(/403/);
  });
});
