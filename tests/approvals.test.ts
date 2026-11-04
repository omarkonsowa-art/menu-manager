import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Approvals before publishing (permissions plan, section 5, with Omar's decisions of 2 October 2026):
 * prices need a second person, Owners may approve their own changes, sold-out changes go live at once
 * without taking pending edits with them, and any edit after approval cancels it.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let store: ReturnType<typeof memoryStore>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let roleIds: Record<string, string>;
let branchMgr: ApiCall;
let brandMgr: ApiCall;
let staff: ApiCall;
let dishes: { id: string; price: number | null }[];

type Request = { id: string; status: string; categories: string[]; changes: { category: string; text: string }[] };
type Failure = { status: number; body: { error?: string; needsApproval?: string[]; changes?: { text: string }[] } };

/** Like a client call, but returns the status and body instead of throwing. */
const raw = async (token: string, method: string, path: string, body?: unknown): Promise<Failure> => {
  const res = await api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Failure["body"] };
};

const invite = async (email: string, roleKey: string, scopeType: string, scopeId: string) => {
  await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roleIds[roleKey], scopeType, scopeId }] });
  const token = await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD);
  return { call: client(api, token), token };
};

let branchMgrToken: string;
const livePrice = (branchId: string, productId: string) => store.liveSnapshot(branchId)!.products[productId]?.displayPrice;
const liveAvailability = (branchId: string, productId: string) => store.liveSnapshot(branchId)!.products[productId]?.availability;

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  roleIds = Object.fromEntries(roles.filter((r) => r.starterKey).map((r) => [r.starterKey!, r.id]));
  const bm = await invite("branch-manager@local.test", "branch_manager", "branch", seed.branchA.id);
  branchMgr = bm.call;
  branchMgrToken = bm.token;
  brandMgr = (await invite("brand-manager@local.test", "brand_manager", "brand", seed.brandId)).call;
  staff = (await invite("staff@local.test", "staff", "branch", seed.branchA.id)).call;
  // Simple dishes (no sizes) so the card price is the base price.
  const all = await accounts.owner<{ id: string; price: number | null; optionGroups: { kind: string }[] }[]>("GET", `/branches/${seed.branchA.id}/products`);
  dishes = all.filter((p) => p.price != null && !p.optionGroups.some((g) => g.kind === "size"));
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("branch price changes", () => {
  it("are held back until someone else approves them, then published", async () => {
    const dish = dishes[0]!;
    await branchMgr("PUT", `/branches/${seed.branchA.id}/products/${dish.id}`, { priceOverride: 77700 });

    const blocked = await raw(branchMgrToken, "POST", `/branches/${seed.branchA.id}/publish`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.needsApproval).toEqual(["price.branch"]);
    expect(blocked.body.changes!.map((c) => c.text).join("\n")).toMatch(/branch price .* → 777/);
    expect(livePrice(seed.branchA.id, dish.id)).toBe(dish.price);

    const before = mailer.sent.length;
    const req = await branchMgr<Request & { notified: number }>("POST", `/branches/${seed.branchA.id}/approval-requests`, { note: "New price list" });
    expect(req.status).toBe("pending");
    // The brand manager and both Owners are asked; the requester and staff are not.
    const asked = mailer.sent.slice(before).filter((m) => m.tag === "approval_requested").map((m) => m.to).sort();
    expect(asked).toEqual(["brand-manager@local.test", "owner1@local.test", "owner2@local.test"]);
    expect(mailer.last("brand-manager@local.test", "approval_requested")!.text).toContain("New price list");

    expect((await raw(branchMgrToken, "POST", `/approval-requests/${req.id}/approve`)).status).toBe(403);
    expect((await brandMgr<Request[]>("GET", "/approval-requests")).map((r) => r.id)).toContain(req.id);
    await brandMgr("POST", `/approval-requests/${req.id}/approve`);
    expect(mailer.last("branch-manager@local.test", "approval_approved")).toBeTruthy();

    const published = await branchMgr<{ approvalRequestId: string }>("POST", `/branches/${seed.branchA.id}/publish`);
    expect(published.approvalRequestId).toBe(req.id);
    expect(livePrice(seed.branchA.id, dish.id)).toBe(77700);
    const [pub] = await dbHandle.db.select().from(schema.publications).where(eq(schema.publications.approvalRequestId, req.id));
    expect(pub!.publishedBy).not.toBe(pub!.approvalRequestId);
  });

  it("need approving again if anything is edited after approval", async () => {
    const dish = dishes[1]!;
    await branchMgr("PUT", `/branches/${seed.branchA.id}/products/${dish.id}`, { priceOverride: 11100 });
    const req = await branchMgr<Request>("POST", `/branches/${seed.branchA.id}/approval-requests`);
    await brandMgr("POST", `/approval-requests/${req.id}/approve`);
    await branchMgr("PUT", `/branches/${seed.branchA.id}/products/${dish.id}`, { priceOverride: 99900 });
    expect((await raw(branchMgrToken, "POST", `/branches/${seed.branchA.id}/publish`)).status).toBe(409);
    expect(livePrice(seed.branchA.id, dish.id)).toBe(dish.price);

    // A pending request for an edited draft can't be approved either.
    const req2 = await branchMgr<Request>("POST", `/branches/${seed.branchA.id}/approval-requests`);
    expect(req2.id).not.toBe(req.id);
    await branchMgr("PUT", `/branches/${seed.branchA.id}/products/${dish.id}`, { priceOverride: 88800 });
    await expect(brandMgr("POST", `/approval-requests/${req2.id}/approve`)).rejects.toThrow(/edited after this request/);
    // The publish page is told why approval is needed again.
    type Pending = { approvalRequest: Request | null; lastRequest: (Request & { reason: string | null }) | null };
    let pending = await branchMgr<Pending>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(pending.approvalRequest).toBeNull();
    expect(pending.lastRequest).toMatchObject({ id: req2.id, status: "stale" });

    const req3 = await branchMgr<Request>("POST", `/branches/${seed.branchA.id}/approval-requests`);
    await brandMgr("POST", `/approval-requests/${req3.id}/reject`, { reason: "Too high" });
    expect(mailer.last("branch-manager@local.test", "approval_rejected")!.text).toContain("Too high");
    pending = await branchMgr<Pending>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(pending.lastRequest).toMatchObject({ id: req3.id, status: "rejected", reason: "Too high" });
    expect((await raw(branchMgrToken, "POST", `/branches/${seed.branchA.id}/publish`)).status).toBe(409);

    await branchMgr("PUT", `/branches/${seed.branchA.id}/products/${dish.id}`, { priceOverride: null });
    expect((await raw(branchMgrToken, "POST", `/branches/${seed.branchA.id}/publish`)).status).toBe(200);
  });

  it("can be switched to publish without approval for one branch by an Owner", async () => {
    const dish = dishes[2]!;
    expect((await raw(branchMgrToken, "PUT", "/team/approval-rules", { category: "price.branch", scopeType: "branch", scopeId: seed.branchA.id, required: false })).status).toBe(403);
    const rule = await accounts.owner<{ id: string }>("PUT", "/team/approval-rules", { category: "price.branch", scopeType: "branch", scopeId: seed.branchA.id, required: false });
    await branchMgr("PUT", `/branches/${seed.branchA.id}/products/${dish.id}`, { priceOverride: 12300 });
    expect((await raw(branchMgrToken, "POST", `/branches/${seed.branchA.id}/publish`)).status).toBe(200);
    expect(livePrice(seed.branchA.id, dish.id)).toBe(12300);
    await accounts.owner("DELETE", `/team/approval-rules/${rule.id}`);
    await branchMgr("PUT", `/branches/${seed.branchA.id}/products/${dish.id}`, { priceOverride: null });
    expect((await raw(branchMgrToken, "POST", `/branches/${seed.branchA.id}/publish`)).status).toBe(409);
    await accounts.owner("POST", `/branches/${seed.branchA.id}/publish`);
  });
});

describe("sold-out changes", () => {
  it("go live at once and leave a pending price change unpublished", async () => {
    const priced = dishes[3]!;
    const soldOut = dishes[4]!;
    await branchMgr("PUT", `/branches/${seed.branchA.id}/products/${priced.id}`, { priceOverride: 55500 });
    const req = await branchMgr<Request>("POST", `/branches/${seed.branchA.id}/approval-requests`);

    const res = await staff<{ publishedAvailability: string | null }>("PUT", `/branches/${seed.branchA.id}/products/${soldOut.id}`, { availability: "sold_out" });
    expect(res.publishedAvailability).toBeTruthy();
    expect(liveAvailability(seed.branchA.id, soldOut.id)).toBe("sold_out");
    expect(livePrice(seed.branchA.id, priced.id)).toBe(priced.price);
    const [pub] = await dbHandle.db.select().from(schema.publications).where(eq(schema.publications.id, res.publishedAvailability!));
    expect(pub!.kind).toBe("availability");

    // The pending request still matches the draft, so it can be approved and published.
    await brandMgr("POST", `/approval-requests/${req.id}/approve`);
    await branchMgr("POST", `/branches/${seed.branchA.id}/publish`);
    expect(livePrice(seed.branchA.id, priced.id)).toBe(55500);
    expect(liveAvailability(seed.branchA.id, soldOut.id)).toBe("sold_out");

    await staff("PUT", `/branches/${seed.branchA.id}/products/${soldOut.id}`, { availability: "available" });
    expect(liveAvailability(seed.branchA.id, soldOut.id)).toBe("available");
  });
});

describe("master price changes", () => {
  it("are published directly by an Owner, who may approve their own changes", async () => {
    const dish = dishes[5]!;
    await accounts.owner("PATCH", `/products/${dish.id}`, { price: 43200 });
    const result = await accounts.owner<{ selfApproved: boolean }>("POST", `/branches/${seed.branchB.id}/publish`);
    expect(result.selfApproved).toBe(true);
    expect(livePrice(seed.branchB.id, dish.id)).toBe(43200);
    const log = await accounts.owner<{ action: string; after: { selfApproved?: boolean } }[]>("GET", "/audit");
    expect(log.find((e) => e.action === "publish")!.after.selfApproved).toBe(true);
  });

  it("by a brand manager need someone else, such as an Owner", async () => {
    const dish = dishes[6]!;
    await brandMgr("PATCH", `/products/${dish.id}`, { price: 65400 });
    await expect(brandMgr("POST", `/branches/${seed.branchB.id}/publish`)).rejects.toThrow(/need approval/);
    const req = await brandMgr<Request>("POST", `/branches/${seed.branchB.id}/approval-requests`);
    expect(req.categories).toEqual(["price.master"]);
    await expect(brandMgr("POST", `/approval-requests/${req.id}/approve`)).rejects.toThrow(/someone else/);
    await accounts.owner("POST", `/approval-requests/${req.id}/approve`);
    await brandMgr("POST", `/branches/${seed.branchB.id}/publish`);
    expect(livePrice(seed.branchB.id, dish.id)).toBe(65400);
  });
});

describe("changes that need no approval", () => {
  it("publish straight away: catalog text by a brand manager", async () => {
    const dish = dishes[7]!;
    await brandMgr("PATCH", `/products/${dish.id}`, { descriptionEn: "Now with extra garlic" });
    const changes = await brandMgr<{ categories: string[]; needsApproval: string[] }>("GET", `/branches/${seed.branchB.id}/changes`);
    expect(changes.categories).toEqual(["catalog"]);
    expect(changes.needsApproval).toEqual([]);
    await brandMgr("POST", `/branches/${seed.branchB.id}/publish`);
    expect(store.liveSnapshot(seed.branchB.id)!.products[dish.id]!.description.en).toBe("Now with extra garlic");
  });

  it("refuse an approval request when nothing needs one", async () => {
    await expect(brandMgr("POST", `/branches/${seed.branchB.id}/approval-requests`)).rejects.toThrow(/Nothing here needs approval/);
  });
});
