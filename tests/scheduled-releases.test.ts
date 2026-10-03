import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq, sql } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { runDueReleases } from "../apps/api/src/scheduled-releases";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Scheduled releases (PRD section 10, permissions plan section 5 rule 5): the draft is locked when
 * scheduled, each release goes out exactly once, and permissions, the approval and conflicts are
 * checked again when it runs.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let store: ReturnType<typeof memoryStore>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let roleIds: Record<string, string>;
let owner: ApiCall;
let ownerToken: string;
let brandMgr: ApiCall;
let dishes: { id: string; price: number | null }[];

type Release = { id: string; status: string; reason: string; publicationId: string | null; scheduledAt: string; approvalRequestId: string | null; canCancel?: boolean };
type Raw = { status: number; body: { error?: string; needsApproval?: string[]; problems?: string[] } & Record<string, unknown> };

const raw = async (token: string, method: string, path: string, body?: unknown): Promise<Raw> => {
  const res = await api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Raw["body"] };
};

const invite = async (email: string, roleKey: string, scopeType: string, scopeId: string) => {
  await owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roleIds[roleKey], scopeType, scopeId }] });
  const token = await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD);
  const [u] = await dbHandle.db.select().from(schema.users).where(eq(schema.users.email, email));
  return { call: client(api, token), token, userId: u!.id };
};

let n = 0;
/** A fresh published branch with every dish on, so tests don't share drafts. */
const newBranch = async () => {
  n += 1;
  const b = await owner<{ id: string }>("POST", `/brands/${seed.brandId}/branches`, { slug: `sched-${n}`, nameEn: `Scheduled ${n}`, nameAr: `مجدول ${n}` });
  await owner("POST", `/branches/${b.id}/activate-all`);
  await owner("POST", `/branches/${b.id}/publish`);
  return b.id;
};

const livePrice = (branchId: string, productId: string) => store.liveSnapshot(branchId)!.products[productId]?.displayPrice;
const hourFromNow = (minutes = 60) => new Date(Date.now() + minutes * 60_000);
const setPrice = (call: ApiCall, branchId: string, productId: string, price: number) => call("PUT", `/branches/${branchId}/products/${productId}`, { priceOverride: price });
const releasesOf = (branchId: string) => owner<Release[]>("GET", `/branches/${branchId}/scheduled-releases`);
const publicationCount = async (branchId: string) => (await dbHandle.db.select().from(schema.publications).where(eq(schema.publications.branchId, branchId))).length;

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", internalToken: "cron-secret" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  ownerToken = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  roleIds = Object.fromEntries(roles.filter((r) => r.starterKey).map((r) => [r.starterKey!, r.id]));
  brandMgr = (await invite("brand-manager@local.test", "brand_manager", "brand", seed.brandId)).call;
  const all = await owner<{ id: string; price: number | null; optionGroups: { kind: string }[] }[]>("GET", `/branches/${seed.branchA.id}/products`);
  dishes = all.filter((p) => p.price != null && !p.optionGroups.some((g) => g.kind === "size"));
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("scheduling", () => {
  it("publishes the locked draft at the time; later edits stay in the draft", async () => {
    const branchId = await newBranch();
    const [d0, d1] = [dishes[0]!, dishes[1]!];
    await setPrice(owner, branchId, d0.id, 12300);
    const at = hourFromNow();
    const r = await owner<Release>("POST", `/branches/${branchId}/schedule-publish`, { at: at.toISOString() });
    expect(r.status).toBe("scheduled");
    // Edited after scheduling: not part of the release.
    await setPrice(owner, branchId, d1.id, 45600);

    // Nothing is due yet.
    expect(await runDueReleases(dbHandle.db, store, new Date(at.getTime() - 60_000))).toEqual([]);
    expect(livePrice(branchId, d0.id)).toBe(d0.price);

    const [ran] = await runDueReleases(dbHandle.db, store, at);
    expect(ran).toMatchObject({ id: r.id, status: "published" });
    expect(livePrice(branchId, d0.id)).toBe(12300);
    expect(livePrice(branchId, d1.id)).toBe(d1.price);
    const changes = await owner<{ changes: { text: string; productId?: string }[] }>("GET", `/branches/${branchId}/changes`);
    expect(changes.changes.map((c) => c.productId)).toContain(d1.id);
    expect(changes.changes.map((c) => c.productId)).not.toContain(d0.id);

    const [row] = (await releasesOf(branchId)).filter((x) => x.id === r.id);
    expect(row).toMatchObject({ status: "published", publicationId: ran!.publicationId });
    const entries = await dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "publish"), eq(schema.auditLog.entityId, branchId)));
    expect(entries.some((e) => (e.after as { scheduledReleaseId?: string }).scheduledReleaseId === r.id)).toBe(true);
  });

  it("publishes each release once, even with two runners at the same moment", async () => {
    const branchId = await newBranch();
    await setPrice(owner, branchId, dishes[2]!.id, 22200);
    const at = hourFromNow();
    const r = await owner<Release>("POST", `/branches/${branchId}/schedule-publish`, { at: at.toISOString() });
    const before = await publicationCount(branchId);
    const [a, b] = await Promise.all([runDueReleases(dbHandle.db, store, at), runDueReleases(dbHandle.db, store, at)]);
    expect([...a!, ...b!].filter((x) => x.id === r.id)).toHaveLength(1);
    expect(await runDueReleases(dbHandle.db, store, new Date(at.getTime() + 60_000))).toEqual([]);
    expect(await publicationCount(branchId)).toBe(before + 1);
  });

  it("runs a missed release once and marks it late", async () => {
    const branchId = await newBranch();
    await setPrice(owner, branchId, dishes[3]!.id, 33300);
    const at = hourFromNow();
    const r = await owner<Release>("POST", `/branches/${branchId}/schedule-publish`, { at: at.toISOString() });
    const [ran] = (await runDueReleases(dbHandle.db, store, new Date(at.getTime() + 40 * 60_000), { mailer, appBaseUrl: "http://app.local" })).filter((x) => x.id === r.id);
    expect(ran).toMatchObject({ status: "late_published" });
    expect(ran!.reason).toMatch(/40 minutes/);
    expect(livePrice(branchId, dishes[3]!.id)).toBe(33300);
    expect(mailer.last("owner1@local.test", "scheduled_release_late")).toBeTruthy();
  });

  it("can be cancelled by the scheduler, not by staff, and then never runs", async () => {
    const branchId = await newBranch();
    const staff = await invite("sched-staff@local.test", "staff", "branch", branchId);
    await setPrice(owner, branchId, dishes[4]!.id, 44400);
    const at = hourFromNow();
    const r = await owner<Release>("POST", `/branches/${branchId}/schedule-publish`, { at: at.toISOString() });
    expect((await raw(staff.token, "POST", `/scheduled-releases/${r.id}/cancel`)).status).toBe(403);
    expect((await owner<Release>("POST", `/scheduled-releases/${r.id}/cancel`)).status).toBe("cancelled");
    expect((await raw(ownerToken, "POST", `/scheduled-releases/${r.id}/cancel`)).status).toBe(409);
    expect((await runDueReleases(dbHandle.db, store, at)).filter((x) => x.id === r.id)).toEqual([]);
    expect(livePrice(branchId, dishes[4]!.id)).toBe(dishes[4]!.price);
  });

  it("refuses times in the past", async () => {
    const res = await raw(ownerToken, "POST", `/branches/${seed.branchA.id}/schedule-publish`, { at: new Date(Date.now() - 60_000).toISOString() });
    expect(res.status).toBe(400);
  });
});

describe("approval rules when scheduling", () => {
  it("refuses a plan that needs approval, with the same 409 as publishing", async () => {
    const branchId = await newBranch();
    const mgr = await invite("sched-bm1@local.test", "branch_manager", "branch", branchId);
    await setPrice(mgr.call, branchId, dishes[0]!.id, 55500);
    const res = await raw(mgr.token, "POST", `/branches/${branchId}/schedule-publish`, { at: hourFromNow().toISOString() });
    expect(res.status).toBe(409);
    expect(res.body.needsApproval).toEqual(["price.branch"]);
  });

  it("doesn't let a branch manager schedule another branch", async () => {
    const branchId = await newBranch();
    const mgr = await invite("sched-bm2@local.test", "branch_manager", "branch", branchId);
    expect((await raw(mgr.token, "POST", `/branches/${seed.branchB.id}/schedule-publish`, { at: hourFromNow().toISOString() })).status).toBe(403);
  });

  it("goes out on its approval even if the draft is edited and re-approved in between", async () => {
    const branchId = await newBranch();
    const mgr = await invite("sched-bm3@local.test", "branch_manager", "branch", branchId);
    await setPrice(mgr.call, branchId, dishes[0]!.id, 61100);
    const req = await mgr.call<{ id: string }>("POST", `/branches/${branchId}/approval-requests`);
    await brandMgr("POST", `/approval-requests/${req.id}/approve`);
    const at = hourFromNow();
    const r = await mgr.call<Release>("POST", `/branches/${branchId}/schedule-publish`, { at: at.toISOString() });
    expect(r.approvalRequestId).toBe(req.id);
    // The next change is asked for separately; it doesn't cancel the approval the release relies on.
    await setPrice(mgr.call, branchId, dishes[0]!.id, 62200);
    await mgr.call("POST", `/branches/${branchId}/approval-requests`);
    const [ran] = (await runDueReleases(dbHandle.db, store, at)).filter((x) => x.id === r.id);
    expect(ran!.status).toBe("published");
    expect(livePrice(branchId, dishes[0]!.id)).toBe(61100);
    const [apr] = await dbHandle.db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, req.id));
    expect(apr!.status).toBe("published");
  });
});

describe("checks when a release runs", () => {
  /** A branch manager's price change, approved by the brand manager and scheduled by the branch manager. */
  const approvedRelease = async (email: string, price: number, approver: ApiCall = brandMgr) => {
    const branchId = await newBranch();
    const mgr = await invite(email, "branch_manager", "branch", branchId);
    await setPrice(mgr.call, branchId, dishes[1]!.id, price);
    const req = await mgr.call<{ id: string }>("POST", `/branches/${branchId}/approval-requests`);
    await approver("POST", `/approval-requests/${req.id}/approve`);
    const at = hourFromNow();
    const r = await mgr.call<Release>("POST", `/branches/${branchId}/schedule-publish`, { at: at.toISOString() });
    return { branchId, mgr, req, at, r };
  };

  it("fails without publishing when the scheduler lost publish access", async () => {
    const { branchId, mgr, at, r, req } = await approvedRelease("sched-bm4@local.test", 71100);
    // Their access ends before the release time.
    await dbHandle.db.update(schema.grants).set({ expiresAt: new Date(at.getTime() - 60_000) }).where(eq(schema.grants.userId, mgr.userId));
    const before = await publicationCount(branchId);
    const [ran] = (await runDueReleases(dbHandle.db, store, at, { mailer, appBaseUrl: "http://app.local" })).filter((x) => x.id === r.id);
    expect(ran!.status).toBe("failed");
    expect(ran!.reason).toMatch(/no longer has permission to publish/);
    expect(await publicationCount(branchId)).toBe(before);
    expect(livePrice(branchId, dishes[1]!.id)).toBe(dishes[1]!.price);
    expect(mailer.last("sched-bm4@local.test", "scheduled_release_failed")!.text).toMatch(/did not go live/);
    const [apr] = await dbHandle.db.select().from(schema.approvalRequests).where(eq(schema.approvalRequests.id, req.id));
    expect(apr!.status).toBe("approved");
    const audits = await dbHandle.db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "scheduled_release.fail"), eq(schema.auditLog.entityId, branchId)));
    expect(audits).toHaveLength(1);
  });

  it("fails when the approval it relied on no longer holds", async () => {
    const { branchId, mgr, req, at, r } = await approvedRelease("sched-bm5@local.test", 72200);
    await dbHandle.db.update(schema.approvalRequests).set({ status: "stale" }).where(eq(schema.approvalRequests.id, req.id));
    const [ran] = (await runDueReleases(dbHandle.db, store, at)).filter((x) => x.id === r.id);
    expect(ran!.status).toBe("failed");
    expect(ran!.reason).toMatch(/approval it relied on no longer applies \(it is now stale\)/);
    expect(livePrice(branchId, dishes[1]!.id)).toBe(dishes[1]!.price);
    // The scheduler also finds it in their inbox.
    const inbox = await dbHandle.db.select().from(schema.notifications).where(and(eq(schema.notifications.userId, mgr.userId), eq(schema.notifications.event, "release.failed")));
    expect(inbox).toHaveLength(1);
    expect(inbox[0]!.body).toMatch(/no longer applies/);
  });

  it("fails when the approver lost the right to approve", async () => {
    const approver = await invite("sched-approver@local.test", "brand_manager", "brand", seed.brandId);
    const { branchId, at, r } = await approvedRelease("sched-bm6@local.test", 73300, approver.call);
    await dbHandle.db.delete(schema.grants).where(eq(schema.grants.userId, approver.userId));
    const [ran] = (await runDueReleases(dbHandle.db, store, at)).filter((x) => x.id === r.id);
    expect(ran!.status).toBe("failed");
    expect(ran!.reason).toMatch(/can no longer approve/);
    expect(livePrice(branchId, dishes[1]!.id)).toBe(dishes[1]!.price);
  });

  it("fails rather than undo a publish made after it was scheduled", async () => {
    const branchId = await newBranch();
    await setPrice(owner, branchId, dishes[2]!.id, 81100);
    const at = hourFromNow();
    const r = await owner<Release>("POST", `/branches/${branchId}/schedule-publish`, { at: at.toISOString() });
    await setPrice(owner, branchId, dishes[3]!.id, 82200);
    await owner("POST", `/branches/${branchId}/publish`);
    const [ran] = (await runDueReleases(dbHandle.db, store, at)).filter((x) => x.id === r.id);
    expect(ran!.status).toBe("failed");
    expect(ran!.reason).toMatch(/published again/);
    expect(livePrice(branchId, dishes[3]!.id)).toBe(82200);
  });
});

describe("brand schedule and the runner endpoint", () => {
  it("schedules several branches and runs them through the internal endpoint", async () => {
    const [b1, b2] = [await newBranch(), await newBranch()];
    for (const b of [b1, b2]) await setPrice(owner, b, dishes[5]!.id, 91100);
    // A minute ahead, then moved into the past so the endpoint (which uses the real clock) finds it due.
    const out = await owner<{ results: Release[] }>("POST", `/brands/${seed.brandId}/schedule-publish`, { at: hourFromNow(1).toISOString(), branchIds: [b1, b2] });
    expect(out.results.map((x) => x.status)).toEqual(["scheduled", "scheduled"]);
    await dbHandle.db.execute(sql`UPDATE scheduled_releases SET scheduled_at = now() - interval '1 minute' WHERE id IN (${out.results[0]!.id}, ${out.results[1]!.id})`);

    expect((await api.request("/api/internal/scheduled-releases/run", { method: "POST" })).status).toBe(401);
    expect((await api.request("/api/internal/scheduled-releases/run", { method: "POST", headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    const res = await api.request("/api/internal/scheduled-releases/run", { method: "POST", headers: { authorization: "Bearer cron-secret" } });
    const body = (await res.json()) as { results: { id: string; status: string }[] };
    expect(body.results.filter((x) => out.results.some((o) => o.id === x.id)).map((x) => x.status)).toEqual(["published", "published"]);
    for (const b of [b1, b2]) expect(livePrice(b, dishes[5]!.id)).toBe(91100);
  });
});
