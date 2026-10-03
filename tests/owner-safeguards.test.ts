import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { memoryStore } from "./helpers";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, sessionFrom, tokenFromEmail, type ApiCall } from "../scripts/seed";

/**
 * Owner safeguards (permissions plan section 2 rule 7: there is always at least one Owner) and
 * organization suspension from the platform console (PRD 18).
 */
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
/** A platform administrator (not a super admin). */
let padmin: ApiCall;

const failure = async (p: Promise<unknown>) => {
  try {
    await p;
    return { status: 200, message: "" };
  } catch (err) {
    return { status: (err as { status?: number }).status ?? 500, message: (err as Error).message };
  }
};
const status = async (p: Promise<unknown>) => (await failure(p)).status;

const userId = async (email: string) => (await dbHandle.db.select().from(schema.users).where(eq(schema.users.email, email)))[0]!.id;

const auditRows = (orgId: string, action: string) =>
  dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.organizationId, orgId), eq(schema.auditLog.action, action)));

/** A new organization with Owners of all brands who have accepted their invitations. */
const orgWithOwners = async (name: string, emails: string[]) => {
  const org = await accounts.admin<{ id: string }>("POST", "/platform/organizations", { name });
  const tokens: Record<string, string> = {};
  for (const email of emails) {
    await accounts.admin("POST", `/platform/organizations/${org.id}/owners`, { email, name: email.split("@")[0] });
    tokens[email] = await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD);
  }
  return { orgId: org.id, tokens };
};

const login = (email: string) => api.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: LOCAL_PASSWORD }) });

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  await accounts.admin("POST", "/platform/admins", { email: "padmin@local.test", name: "Platform Admin", platformRole: "platform_admin" });
  padmin = client(api, await acceptInvite(api, tokenFromEmail(mailer, "padmin@local.test", "invite"), LOCAL_PASSWORD));
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("last Owner", () => {
  let orgId: string;
  let solo: string;
  let soloToken: string;
  let brandId: string;

  beforeAll(async () => {
    const o = await orgWithOwners("Last Owner Co", ["solo@local.test", "duo@local.test"]);
    orgId = o.orgId;
    soloToken = o.tokens["solo@local.test"]!;
    solo = await userId("solo@local.test");
    brandId = (await accounts.admin<{ id: string }>("POST", `/platform/organizations/${orgId}/brands`, { slug: "last-owner-brand", nameEn: "Last", nameAr: "آخر" })).id;
  });

  it("lets a platform admin remove an Owner while another Owner of all brands remains", async () => {
    expect(await status(padmin("DELETE", `/platform/organizations/${orgId}/owners/${await userId("duo@local.test")}`))).toBe(200);
  });

  it("refuses a platform admin removing, disabling or narrowing the last Owner", async () => {
    const removed = await failure(padmin("DELETE", `/platform/organizations/${orgId}/owners/${solo}`));
    expect(removed.status).toBe(409);
    expect(removed.message).toMatch(/last active Owner/);
    expect(await status(padmin("POST", `/platform/users/${solo}/disable`))).toBe(409);
    expect(await status(padmin("PUT", `/platform/organizations/${orgId}/owners/${solo}`, { brandIds: [brandId] }))).toBe(409);
    // Re-adding them as an Owner of one brand is narrowing too.
    expect(await status(padmin("POST", `/platform/organizations/${orgId}/owners`, { email: "solo@local.test", brandIds: [brandId] }))).toBe(409);
  });

  it("does not let a platform admin override with force", async () => {
    expect(await status(padmin("DELETE", `/platform/organizations/${orgId}/owners/${solo}`, { force: true }))).toBe(409);
    expect(await status(padmin("POST", `/platform/users/${solo}/disable`, { force: true }))).toBe(409);
    const owners = await accounts.admin<{ user: { id: string; status: string }; scope: unknown }[]>("GET", `/platform/organizations/${orgId}/owners`);
    expect(owners.find((o) => o.user.id === solo)).toMatchObject({ user: { status: "active" }, scope: "all_brands" });
  });

  it("asks a super admin to confirm with force, then audits the override", async () => {
    expect(await status(accounts.admin("POST", `/platform/users/${solo}/disable`))).toBe(409);
    expect(await auditRows(orgId, "owner.last_owner_override")).toHaveLength(0);
    expect(await status(accounts.admin("POST", `/platform/users/${solo}/disable`, { force: true }))).toBe(200);
    expect(await status(client(api, soloToken)("GET", "/brands"))).toBe(401);
    const [row] = await auditRows(orgId, "owner.last_owner_override");
    expect(row).toMatchObject({ actorKind: "platform", entity: "organization", entityId: orgId, after: { userId: solo, change: "disable" } });
  });

  it("lets a super admin remove the last Owner grant with force", async () => {
    const o = await orgWithOwners("Remove Last Co", ["last-remove@local.test"]);
    const id = await userId("last-remove@local.test");
    expect(await status(accounts.admin("DELETE", `/platform/organizations/${o.orgId}/owners/${id}`))).toBe(409);
    expect(await status(accounts.admin("DELETE", `/platform/organizations/${o.orgId}/owners/${id}`, { force: true }))).toBe(200);
    expect(await accounts.admin("GET", `/platform/organizations/${o.orgId}/owners`)).toEqual([]);
    expect((await auditRows(o.orgId, "owner.last_owner_override"))[0]?.after).toEqual({ userId: id, change: "remove" });
  });

  // The routes lock the organization row (SELECT ... FOR UPDATE) around the check and the change.
  // PGlite is one connection, so this can't force the interleaving a real Postgres pool allows; it
  // checks that the locked path works and that concurrent requests still end with one full Owner.
  it("lets only one of two concurrent changes to the last two Owners through", async () => {
    const remove = await orgWithOwners("Race Remove Co", ["race-a@local.test", "race-b@local.test"]);
    const [a, b] = [await userId("race-a@local.test"), await userId("race-b@local.test")];
    const removals = await Promise.all([a, b].map((id) => failure(padmin("DELETE", `/platform/organizations/${remove.orgId}/owners/${id}`))));
    expect(removals.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(removals.find((r) => r.status === 409)!.message).toMatch(/last active Owner/);
    expect(await accounts.admin<unknown[]>("GET", `/platform/organizations/${remove.orgId}/owners`)).toHaveLength(1);

    const mixed = await orgWithOwners("Race Mixed Co", ["race-c@local.test", "race-d@local.test"]);
    const [c, d] = [await userId("race-c@local.test"), await userId("race-d@local.test")];
    const brand = await accounts.admin<{ id: string }>("POST", `/platform/organizations/${mixed.orgId}/brands`, { slug: "race-mixed", nameEn: "Race", nameAr: "سباق" });
    const changes = await Promise.all([
      status(padmin("POST", `/platform/users/${c}/disable`)),
      status(padmin("PUT", `/platform/organizations/${mixed.orgId}/owners/${d}`, { brandIds: [brand.id] })),
    ]);
    expect(changes.sort()).toEqual([200, 409]);
    const owners = await accounts.admin<{ user: { status: string }; scope: unknown }[]>("GET", `/platform/organizations/${mixed.orgId}/owners`);
    expect(owners.filter((o) => o.user.status === "active" && o.scope === "all_brands")).toHaveLength(1);
  });

  it("does not count an Owner who hasn't accepted the invitation, so a mistyped invite can be removed", async () => {
    const org = await accounts.admin<{ id: string }>("POST", "/platform/organizations", { name: "Typo Co" });
    const { user } = await padmin<{ user: { id: string } }>("POST", `/platform/organizations/${org.id}/owners`, { email: "typo@local.test" });
    expect(await status(padmin("DELETE", `/platform/organizations/${org.id}/owners/${user.id}`))).toBe(200);
  });

  it("does not let merchants remove, expire or give Owner access", async () => {
    const members = await accounts.owner<{ user: { email: string }; grants: { id: string; roleName: string }[] }[]>("GET", "/team/members");
    const owner2Grant = members.find((m) => m.user.email === "owner2@local.test")!.grants.find((g) => g.roleName === "Owner")!;
    expect(await status(accounts.owner("DELETE", `/team/grants/${owner2Grant.id}`))).toBe(403);
    const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
    const ownerRole = roles.find((r) => r.starterKey === "owner")!.id;
    const owner2 = await userId("owner2@local.test");
    const expiring = [{ roleId: ownerRole, scopeType: "organization", scopeId: accounts.orgId, expiresAt: new Date(Date.now() + 86_400_000).toISOString() }];
    expect(await status(accounts.owner("POST", `/team/members/${owner2}/grants`, { grants: expiring }))).toBe(403);
  });
});

describe("organization suspension", () => {
  let orgId: string;
  let ownerToken: string;
  let owner: ApiCall;

  beforeAll(async () => {
    const o = await orgWithOwners("Suspend Co", ["suspended-owner@local.test"]);
    orgId = o.orgId;
    ownerToken = o.tokens["suspended-owner@local.test"]!;
    owner = client(api, ownerToken);
    await accounts.admin("POST", `/platform/organizations/${orgId}/brands`, { slug: "suspend-co", nameEn: "Suspend Co", nameAr: "شركة" });
  });

  it("is a platform action: merchants can't suspend or reactivate", async () => {
    expect(await status(owner("POST", `/platform/organizations/${orgId}/suspend`, { reason: "x" }))).toBe(403);
    expect(await status(accounts.owner("POST", `/platform/organizations/${orgId}/suspend`, { reason: "x" }))).toBe(403);
    expect(await status(owner("POST", `/platform/organizations/${orgId}/reactivate`, { reason: "x" }))).toBe(403);
  });

  it("needs a reason", async () => {
    expect(await status(padmin("POST", `/platform/organizations/${orgId}/suspend`, {}))).toBe(400);
    expect(await status(padmin("POST", `/platform/organizations/${orgId}/suspend`, { reason: "   " }))).toBe(400);
  });

  it("refuses everyone in the organization, including people already signed in", async () => {
    expect(await owner<unknown[]>("GET", "/brands")).toHaveLength(1);
    expect(await status(padmin("POST", `/platform/organizations/${orgId}/suspend`, { reason: "Unpaid invoices", hideMenu: true }))).toBe(200);

    const refused = await failure(owner("GET", "/brands"));
    expect(refused.status).toBe(403);
    expect(refused.message).toMatch(/suspended by the platform/);
    expect(await status(owner("GET", "/team/members"))).toBe(403);
    expect(await status(owner("POST", "/brands", { slug: "sneaky", nameEn: "S", nameAr: "س" }))).toBe(403);
    expect(await owner<{ organizationSuspended: boolean; grants: unknown[] }>("GET", "/auth/me")).toMatchObject({ organizationSuspended: true, grants: [] });

    // Signing in again still works (so the dashboard can explain), but nothing behind it does.
    const res = await login("suspended-owner@local.test");
    expect(res.status).toBe(200);
    expect(await status(client(api, sessionFrom(res))("GET", "/brands"))).toBe(403);
  });

  it("leaves other organizations alone", async () => {
    expect(await status(accounts.owner("GET", "/brands"))).toBe(200);
  });

  it("shows the suspension in the console and keeps platform routes working", async () => {
    const list = await padmin<{ id: string; status: string }[]>("GET", "/platform/organizations");
    expect(list.find((o) => o.id === orgId)?.status).toBe("suspended");
    const detail = await padmin<Record<string, unknown>>("GET", `/platform/organizations/${orgId}`);
    expect(detail).toMatchObject({ status: "suspended", suspensionReason: "Unpaid invoices", suspensionHidesMenu: true, suspendedBy: await userId("padmin@local.test"), suspendedByName: "Platform Admin" });
    expect(detail.suspendedAt).toBeTruthy();
    expect(await status(accounts.admin("POST", `/platform/organizations/${orgId}/brands`, { slug: "suspend-co-2", nameEn: "Second", nameAr: "ثاني" }))).toBe(200);
    expect(await status(accounts.admin("GET", `/platform/organizations/${orgId}/owners`))).toBe(200);
    expect(await status(padmin("POST", `/platform/organizations/${orgId}/suspend`, { reason: "again" }))).toBe(409);
  });

  it("audits the suspension with reason and actor", async () => {
    const [row] = await auditRows(orgId, "organization.suspend");
    expect(row).toMatchObject({ actor: await userId("padmin@local.test"), actorKind: "platform", entity: "organization", entityId: orgId, after: { status: "suspended", reason: "Unpaid invoices", hideMenu: true } });
    expect(row!.createdAt).toBeTruthy();
  });

  it("reactivation needs a reason and restores the existing sessions", async () => {
    expect(await status(accounts.admin("POST", `/platform/organizations/${orgId}/reactivate`, {}))).toBe(400);
    expect(await status(accounts.admin("POST", `/platform/organizations/${orgId}/reactivate`, { reason: "Invoices paid" }))).toBe(200);
    expect(await owner<unknown[]>("GET", "/brands")).toHaveLength(2);
    expect(await owner<{ organizationSuspended: boolean }>("GET", "/auth/me")).toMatchObject({ organizationSuspended: false });
    const detail = await padmin<Record<string, unknown>>("GET", `/platform/organizations/${orgId}`);
    expect(detail).toMatchObject({ status: "active", suspensionReason: null, suspendedAt: null, suspensionHidesMenu: false });
    const [row] = await auditRows(orgId, "organization.reactivate");
    expect(row).toMatchObject({ actor: await userId("admin@local.test"), after: { status: "active", reason: "Invoices paid" }, before: { reason: "Unpaid invoices", hideMenu: true } });
    expect(await status(accounts.admin("POST", `/platform/organizations/${orgId}/reactivate`, { reason: "again" }))).toBe(409);
  });
});
