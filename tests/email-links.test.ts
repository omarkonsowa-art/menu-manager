import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { memoryStore } from "./helpers";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, type ApiCall } from "../scripts/seed";

/**
 * While no email provider is set up (staging today), invites and password resets can't reach anyone,
 * so the API hands the link back to the admin who asked. With a provider, links never appear.
 */
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
/** The same database behind an API whose mailer delivers. */
let delivering: ApiCall;

type Linked = { link?: string };
const tokenOf = (link: string | undefined) => new URL(link!).searchParams.get("token")!;

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const offline = new MemoryMailer(false, false);
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer: offline, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, offline);
  const online = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer: new MemoryMailer(), appBaseUrl: "http://app.local" });
  delivering = client(online, accounts.adminToken);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("links shown while email is off", () => {
  it("returns a working invite link when the super admin adds an Owner, and again on resend", async () => {
    const added = await accounts.admin<{ user: { id: string }; invited: boolean } & Linked>("POST", `/platform/organizations/${accounts.orgId}/owners`, { email: "omar+owner@local.test", name: "Omar" });
    expect(added.invited).toBe(true);
    expect(added.link).toMatch(/^http:\/\/app\.local\/accept-invite\?token=/);

    const again = await accounts.admin<Linked>("POST", `/platform/users/${added.user.id}/resend-invite`);
    expect(again.link).toMatch(/accept-invite\?token=/);
    // The newest link signs them in as an Owner.
    const owner = client(api, await acceptInvite(api, tokenOf(again.link), LOCAL_PASSWORD));
    const me = await owner<{ user: { email: string } }>("GET", "/auth/me");
    expect(me.user.email).toBe("omar+owner@local.test");
  });

  it("returns an invite link for a new platform admin", async () => {
    const created = await accounts.admin<Linked>("POST", "/platform/admins", { email: "padmin-links@local.test", name: "P", platformRole: "platform_admin" });
    expect(created.link).toMatch(/accept-invite\?token=/);
  });

  it("returns an invite link when an Owner adds a person, and on resend", async () => {
    const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
    const viewer = roles.find((r) => r.starterKey === "viewer") ?? roles.find((r) => r.starterKey && r.starterKey !== "owner")!;
    const added = await accounts.owner<{ user: { id: string }; invited: boolean } & Linked>("POST", "/team/members", {
      email: "staff-links@local.test",
      grants: [{ roleId: viewer.id, scopeType: "organization", scopeId: accounts.orgId }],
    });
    expect(added.invited).toBe(true);
    expect(added.link).toMatch(/accept-invite\?token=/);
    const again = await accounts.owner<Linked>("POST", `/team/members/${added.user.id}/resend-invite`);
    expect(again.link).toMatch(/accept-invite\?token=/);
  });

  it("lets the super admin send an Owner a password reset and returns the link", async () => {
    const owners = await accounts.admin<{ user: { id: string; email: string } }[]>("GET", `/platform/organizations/${accounts.orgId}/owners`);
    const target = owners.find((o) => o.user.email === "owner2@local.test")!;
    const sent = await accounts.admin<Linked>("POST", `/platform/users/${target.user.id}/send-reset`);
    expect(sent.link).toMatch(/^http:\/\/app\.local\/reset-password\?token=/);
    const res = await api.request("/api/auth/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: tokenOf(sent.link), password: "a-brand-new-password" }),
    });
    expect(res.status).toBe(200);
  });

  it("refuses a password reset for someone who hasn't set a password yet", async () => {
    const added = await accounts.admin<{ user: { id: string } }>("POST", `/platform/organizations/${accounts.orgId}/owners`, { email: "pending@local.test", name: "Pending" });
    await expect(accounts.admin("POST", `/platform/users/${added.user.id}/send-reset`)).rejects.toThrow(/Resend the invite/);
  });
});

describe("links hidden once email works", () => {
  it("never returns links when the mailer delivers", async () => {
    const added = await delivering<{ user: { id: string }; invited: boolean } & Linked>("POST", `/platform/organizations/${accounts.orgId}/owners`, { email: "emailed@local.test", name: "E" });
    expect(added.invited).toBe(true);
    expect(added.link).toBeUndefined();
    expect((await delivering<Linked>("POST", `/platform/users/${added.user.id}/resend-invite`)).link).toBeUndefined();
    const owners = await delivering<{ user: { id: string; email: string } }[]>("GET", `/platform/organizations/${accounts.orgId}/owners`);
    const active = owners.find((o) => o.user.email === "owner1@local.test")!;
    expect((await delivering<Linked>("POST", `/platform/users/${active.user.id}/send-reset`)).link).toBeUndefined();
  });
});
