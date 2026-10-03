import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { notifyPublishFailed } from "../apps/api/src/notify";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Notifications (permissions plan, section 8): the in-app inbox always gets every event, email
 * follows each person's preference, and people are only told about places they can see.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let roleIds: Record<string, string>;
let owner2: ApiCall;
let branchMgrA: ApiCall;
let branchMgrB: ApiCall;
let brandMgr: ApiCall;
let staffA: ApiCall;
let dishes: { id: string; price: number | null }[];

type Notice = { id: string; event: string; title: string; body: string; link: string | null; branchId: string | null; entityId: string | null; readAt: string | null };
type Inbox = { items: Notice[]; unread: number };

const inbox = (call: ApiCall) => call<Inbox>("GET", "/notifications");
const latest = async (call: ApiCall, event: string) => (await inbox(call)).items.find((n) => n.event === event);
const titled = async (call: ApiCall, re: RegExp) => (await inbox(call)).items.filter((n) => re.test(n.title)).map((n) => n.title);
const sentTo =(from: number, tag: string) => mailer.sent.slice(from).filter((m) => m.tag === tag).map((m) => m.to).sort();

const raw = async (call: ApiCall, method: string, path: string, body?: unknown) => {
  try {
    await call(method, path, body);
    return 200;
  } catch (e) {
    return Number((e as Error).message.match(/\b(\d{3})\b/)?.[1] ?? 0);
  }
};

const invite = async (email: string, roleKey: string, scopeType: string, scopeId: string) => {
  await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roleIds[roleKey], scopeType, scopeId }] });
  return client(api, await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD));
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner2 = client(api, accounts.owners[1]!.token);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  roleIds = Object.fromEntries(roles.filter((r) => r.starterKey).map((r) => [r.starterKey!, r.id]));
  branchMgrA = await invite("bm-a@local.test", "branch_manager", "branch", seed.branchA.id);
  branchMgrB = await invite("bm-b@local.test", "branch_manager", "branch", seed.branchB.id);
  brandMgr = await invite("brand@local.test", "brand_manager", "brand", seed.brandId);
  staffA = await invite("staff-a@local.test", "staff", "branch", seed.branchA.id);
  const all = await accounts.owner<{ id: string; price: number | null; optionGroups: { kind: string }[] }[]>("GET", `/branches/${seed.branchA.id}/products`);
  dishes = all.filter((p) => p.price != null && !p.optionGroups.some((g) => g.kind === "size"));
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("approval notifications", () => {
  it("tell approvers of the branch when approval is requested, in the inbox and by email", async () => {
    await branchMgrA("PUT", `/branches/${seed.branchA.id}/products/${dishes[0]!.id}`, { priceOverride: 12300 });
    const before = mailer.sent.length;
    const req = await branchMgrA<{ id: string; notified: number }>("POST", `/branches/${seed.branchA.id}/approval-requests`, { note: "Spring prices" });
    // The existing approval email still goes out, to the same people.
    expect(sentTo(before, "approval_requested")).toEqual(["brand@local.test", "owner1@local.test", "owner2@local.test"]);
    const n = await latest(brandMgr, "approval.requested");
    expect(n).toMatchObject({ link: `/approvals/${req.id}`, branchId: seed.branchA.id, entityId: req.id, readAt: null });
    expect(n!.title).toMatch(/bm-a asked you to approve changes to Seekh Mashwy · Test Branch A/);
    expect(n!.body).toContain("Spring prices");
    expect(await latest(accounts.owner, "approval.requested")).toBeTruthy();
    // Not the requester, and not people who can't approve or can't see the branch.
    expect(await latest(branchMgrA, "approval.requested")).toBeUndefined();
    expect(await latest(branchMgrB, "approval.requested")).toBeUndefined();
    expect(await latest(staffA, "approval.requested")).toBeUndefined();

    const sent = mailer.sent.length;
    await brandMgr("POST", `/approval-requests/${req.id}/approve`);
    expect(sentTo(sent, "approval_approved")).toEqual(["bm-a@local.test"]);
    expect((await latest(branchMgrA, "approval.decided"))!.title).toMatch(/brand approved your changes/);
    expect(await latest(brandMgr, "approval.decided")).toBeUndefined();

    // Published by someone else: the author and the branch's own managers hear about it, branch B's don't.
    await brandMgr("POST", `/branches/${seed.branchA.id}/publish`);
    const pub = await latest(branchMgrA, "release.published");
    expect(pub).toMatchObject({ branchId: seed.branchA.id, link: `/branches/${seed.branchA.id}/history` });
    expect(pub!.title).toBe("Changes to Seekh Mashwy · Test Branch A are live");
    expect(await latest(staffA, "release.published")).toBeTruthy();
    expect(await latest(branchMgrB, "release.published")).toBeUndefined();
    expect(await latest(brandMgr, "release.published")).toBeUndefined();
    expect(mailer.last("bm-a@local.test", "release_published")).toBeTruthy();
  });

  it("tell the author when changes are rejected, with the reason", async () => {
    await branchMgrA("PUT", `/branches/${seed.branchA.id}/products/${dishes[0]!.id}`, { priceOverride: 99900 });
    const req = await branchMgrA<{ id: string }>("POST", `/branches/${seed.branchA.id}/approval-requests`);
    await brandMgr("POST", `/approval-requests/${req.id}/reject`, { reason: "Far too high" });
    const n = await latest(branchMgrA, "approval.decided");
    expect(n!.title).toMatch(/did not approve/);
    expect(n!.body).toBe("Reason: Far too high");
    expect(mailer.last("bm-a@local.test", "approval_rejected")!.text).toContain("Far too high");
    await branchMgrA("PUT", `/branches/${seed.branchA.id}/products/${dishes[0]!.id}`, { priceOverride: 12300 });
  });

  it("tell the author and the approver when a later edit cancels an approval, as soon as it happens", async () => {
    await branchMgrA("PUT", `/branches/${seed.branchA.id}/products/${dishes[1]!.id}`, { priceOverride: 45600 });
    const req = await branchMgrA<{ id: string }>("POST", `/branches/${seed.branchA.id}/approval-requests`);
    await brandMgr("POST", `/approval-requests/${req.id}/approve`);

    // Someone else edits the branch: the request goes stale straight away, both people are told.
    const sent = mailer.sent.length;
    await accounts.owner("PUT", `/branches/${seed.branchA.id}/products/${dishes[1]!.id}`, { priceOverride: 45700 });
    const all = await accounts.owner<{ id: string; status: string }[]>("GET", "/approval-requests?status=all");
    expect(all.find((r) => r.id === req.id)!.status).toBe("stale");
    for (const call of [branchMgrA, brandMgr]) {
      const n = await latest(call, "approval.cancelled");
      expect(n).toMatchObject({ entityId: req.id, link: `/approvals/${req.id}` });
      expect(n!.body).toMatch(/edited after/);
    }
    expect(sentTo(sent, "approval_cancelled")).toEqual(["bm-a@local.test", "brand@local.test"]);
    // The person whose edit cancelled it isn't told about their own action.
    expect(await latest(accounts.owner, "approval.cancelled")).toBeUndefined();
    expect(await latest(branchMgrB, "approval.cancelled")).toBeUndefined();

    // Approving a request that went stale this way still explains why.
    const req2 = await branchMgrA<{ id: string }>("POST", `/branches/${seed.branchA.id}/approval-requests`);
    await branchMgrA("PUT", `/branches/${seed.branchA.id}/products/${dishes[1]!.id}`, { priceOverride: 45800 });
    await expect(brandMgr("POST", `/approval-requests/${req2.id}/approve`)).rejects.toThrow(/edited after this request/);
    // A pending request has no approver yet; the author made the edit, so nobody else is told.
    expect((await inbox(brandMgr)).items.filter((n) => n.event === "approval.cancelled" && n.entityId === req2.id)).toHaveLength(0);

    await accounts.owner("PUT", `/branches/${seed.branchA.id}/products/${dishes[1]!.id}`, { priceOverride: null });
  });
});

describe("email preferences", () => {
  it("default to email on for every event, and switching one off keeps the inbox row but sends no email", async () => {
    const prefs = await brandMgr<{ event: string; label: string; email: boolean; inApp: boolean }[]>("GET", "/notifications/preferences");
    expect(prefs.map((p) => p.event)).toEqual(expect.arrayContaining(["approval.requested", "approval.decided", "approval.cancelled", "release.published", "release.failed", "access.granted", "access.removed", "access.expiring", "support.opened"]));
    expect(prefs.every((p) => p.email && p.inApp && p.label)).toBe(true);

    const updated = await brandMgr<{ event: string; email: boolean }[]>("PUT", "/notifications/preferences", { email: { "approval.requested": false } });
    expect(updated.find((p) => p.event === "approval.requested")!.email).toBe(false);
    expect(updated.find((p) => p.event === "approval.decided")!.email).toBe(true);

    await branchMgrA("PUT", `/branches/${seed.branchA.id}/products/${dishes[2]!.id}`, { priceOverride: 22200 });
    const sent = mailer.sent.length;
    const req = await branchMgrA<{ id: string; notified: number }>("POST", `/branches/${seed.branchA.id}/approval-requests`);
    expect(sentTo(sent, "approval_requested")).toEqual(["owner1@local.test", "owner2@local.test"]);
    expect((await latest(brandMgr, "approval.requested"))!.entityId).toBe(req.id);
    expect(req.notified).toBe(3);

    await brandMgr("PUT", "/notifications/preferences", { email: { "approval.requested": true } });
    expect((await brandMgr<{ event: string; email: boolean }[]>("GET", "/notifications/preferences")).find((p) => p.event === "approval.requested")!.email).toBe(true);
    await brandMgr("POST", `/approval-requests/${req.id}/reject`, { reason: "Later" });
    await branchMgrA("PUT", `/branches/${seed.branchA.id}/products/${dishes[2]!.id}`, { priceOverride: null });
  });

  it("refuse unknown events and non-boolean values", async () => {
    expect(await raw(brandMgr, "PUT", "/notifications/preferences", { email: { "menu.eaten": false } })).toBe(400);
    expect(await raw(brandMgr, "PUT", "/notifications/preferences", { email: { "approval.requested": "no" } })).toBe(400);
    expect(await raw(brandMgr, "PUT", "/notifications/preferences", {})).toBe(400);
  });
});

describe("the inbox", () => {
  it("lists your own notifications newest first with an unread count, and marks them read", async () => {
    const box = await inbox(brandMgr);
    expect(box.items.length).toBeGreaterThan(2);
    expect(box.unread).toBe(box.items.filter((n) => !n.readAt).length);
    const times = box.items.map((n) => (n as unknown as { createdAt: string }).createdAt);
    expect([...times].sort().reverse()).toEqual(times);

    const [first, second] = box.items;
    const r = await brandMgr<{ updated: number; unread: number }>("POST", "/notifications/read", { ids: [first!.id] });
    expect(r).toEqual({ updated: 1, unread: box.unread - 1 });
    expect((await inbox(brandMgr)).items.find((n) => n.id === first!.id)!.readAt).toBeTruthy();
    expect((await brandMgr<Inbox>("GET", "/notifications?unread=1")).items.some((n) => n.id === first!.id)).toBe(false);

    // Someone else's ids are ignored.
    const theirs = (await inbox(branchMgrA)).items[0]!;
    expect((await brandMgr<{ updated: number }>("POST", "/notifications/read", { ids: [theirs.id] })).updated).toBe(0);
    expect((await inbox(branchMgrA)).items[0]!.readAt).toBeNull();

    await brandMgr("POST", "/notifications/read", { ids: [first!.id], unread: true });
    expect((await inbox(brandMgr)).unread).toBe(box.unread);
    expect(second).toBeTruthy();
    expect((await brandMgr<{ unread: number }>("POST", "/notifications/read", { all: true })).unread).toBe(0);
    expect((await inbox(brandMgr)).unread).toBe(0);
    expect(await raw(brandMgr, "POST", "/notifications/read", {})).toBe(400);
  });

  it("is there for platform admins too, and needs a sign-in", async () => {
    expect((await accounts.admin<Inbox>("GET", "/notifications")).unread).toBe(0);
    expect((await api.request("/api/notifications")).status).toBe(401);
  });
});

describe("access notifications", () => {
  it("tell the Owners and the person when access is given or removed", async () => {
    const sent = mailer.sent.length;
    const person = await invite("cashier@local.test", "staff", "branch", seed.branchB.id);
    const given = await latest(owner2, "access.granted");
    expect(given!.title).toBe("cashier was given Staff access to Seekh Mashwy · Test Branch B");
    expect(given!.body).toBe("By Owner One.");
    expect((await latest(person, "access.granted"))!.title).toBe("You were given Staff access to Seekh Mashwy · Test Branch B");
    // The person was invited, so they get the invitation, not a second email.
    expect(sentTo(sent, "access_granted")).toEqual(["owner2@local.test"]);
    // Branch managers and brand people aren't Owners: not told.
    expect(await titled(branchMgrB, /^cashier/)).toEqual([]);
    expect(await titled(brandMgr, /^cashier/)).toEqual([]);
    // The Owner who did it isn't told about their own action.
    expect(await titled(accounts.owner, /^cashier/)).toEqual([]);

    const members = await accounts.owner<{ user: { email: string }; grants: { id: string }[] }[]>("GET", "/team/members");
    const grantId = members.find((m) => m.user.email === "cashier@local.test")!.grants[0]!.id;
    const sent2 = mailer.sent.length;
    await accounts.owner("DELETE", `/team/grants/${grantId}`);
    expect((await latest(owner2, "access.removed"))!.title).toBe("cashier's Staff access to Seekh Mashwy · Test Branch B was removed");
    expect((await latest(person, "access.removed"))!.title).toBe("Your Staff access to Seekh Mashwy · Test Branch B was removed");
    expect(sentTo(sent2, "access_removed")).toEqual(["cashier@local.test", "owner2@local.test"]);
  });

  it("tell the organization's Owners when the platform console adds or removes an Owner", async () => {
    const created = await accounts.admin<{ user: { id: string } }>("POST", `/platform/organizations/${accounts.orgId}/owners`, { email: "owner3@local.test", name: "Owner Three" });
    for (const call of [accounts.owner, owner2]) expect((await latest(call, "access.granted"))!.title).toBe("Owner Three is now an Owner of TFG & Mabroom");
    expect(await titled(brandMgr, /Owner Three/)).toEqual([]);
    const owner3 = client(api, await acceptInvite(api, tokenFromEmail(mailer, "owner3@local.test", "invite"), LOCAL_PASSWORD));
    expect((await latest(owner3, "access.granted"))!.title).toBe("You are now an Owner of TFG & Mabroom");

    const sent = mailer.sent.length;
    await accounts.admin("DELETE", `/platform/organizations/${accounts.orgId}/owners/${created.user.id}`);
    expect((await latest(owner2, "access.removed"))!.title).toBe("Owner Three is no longer an Owner of TFG & Mabroom");
    expect((await latest(owner3, "access.removed"))!.title).toBe("You are no longer an Owner of TFG & Mabroom");
    expect(sentTo(sent, "access_removed")).toEqual(["owner1@local.test", "owner2@local.test", "owner3@local.test"]);
  });
});

describe("events other work will raise", () => {
  it("publish failed reaches the publisher and the Owners covering the branch", async () => {
    const me = await branchMgrA<{ user: { id: string } }>("GET", "/auth/me");
    const r = await notifyPublishFailed(dbHandle.db, { mailer, appBaseUrl: "http://app.local" }, {
      orgId: accounts.orgId,
      brandId: seed.brandId,
      branchId: seed.branchA.id,
      publisherId: me.user.id,
      reason: "The approver lost access before the scheduled time.",
      scheduled: true,
    });
    expect(r.notified).toHaveLength(3);
    expect((await latest(branchMgrA, "release.failed"))!.title).toBe("Scheduled release of Seekh Mashwy · Test Branch A didn't go live");
    expect(await latest(owner2, "release.failed")).toBeTruthy();
    expect(await latest(branchMgrB, "release.failed")).toBeUndefined();
  });

  it("never tell anyone about a branch they can't see", async () => {
    const aboutA = (await inbox(branchMgrB)).items.filter((n) => n.branchId === seed.branchA.id);
    expect(aboutA).toEqual([]);
    const aboutB = (await inbox(staffA)).items.filter((n) => n.branchId === seed.branchB.id);
    expect(aboutB).toEqual([]);
  });
});
