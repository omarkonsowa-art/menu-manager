import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Temporary support access (permissions plan, section 7; AC15 "Platform support is read-only"). */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

type Grant = { id: string; status: string; expiresAt: string; adminEmail: string; scopeName: string };
type Entry = { action: string; actor: string; actorKind: string; organizationId: string; entityId: string; after: { method: string; path: string } | null };

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let helperToken: string;
let helperId: string;
let otherAdminToken: string;
let brandMgr: ApiCall;

/** A raw request as a platform admin in support mode for the organization. */
const support = (token: string, method = "GET", path: string, body?: unknown, orgId = accounts.orgId) =>
  api.request(`/api${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "x-support-org": orgId, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const status = async (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 500);

const newAdmin = async (email: string) => {
  const created = await accounts.admin<{ id: string }>("POST", "/platform/admins", { email, name: email.split("@")[0], platformRole: "platform_admin" });
  return { id: created.id, token: await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD) };
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  ({ id: helperId, token: helperToken } = await newAdmin("helper@platform.test"));
  ({ token: otherAdminToken } = await newAdmin("other@platform.test"));
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  const brandManager = roles.find((r) => r.starterKey === "brand_manager")!;
  await accounts.owner("POST", "/team/members", { email: "bm@local.test", name: "bm", grants: [{ roleId: brandManager.id, scopeType: "brand", scopeId: seed.brandId }] });
  brandMgr = client(api, await acceptInvite(api, tokenFromEmail(mailer, "bm@local.test", "invite"), LOCAL_PASSWORD));
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("opening support", () => {
  it("lets only Owners open it", async () => {
    expect(await status(brandMgr("POST", "/team/support", { email: "helper@platform.test" }))).toBe(403);
    expect(await status(brandMgr("GET", "/team/support"))).toBe(403);
  });

  it("only names active platform admins", async () => {
    expect(await status(accounts.owner("POST", "/team/support", { email: "bm@local.test" }))).toBe(404);
    expect(await status(accounts.owner("POST", "/team/support", { email: "nobody@platform.test" }))).toBe(404);
  });

  it("caps the window at 14 days", async () => {
    expect(await status(accounts.owner("POST", "/team/support", { email: "helper@platform.test", days: 15 }))).toBe(400);
    expect(await status(accounts.owner("POST", "/team/support", { email: "helper@platform.test", expiresAt: new Date(Date.now() + 20 * 86400_000).toISOString() }))).toBe(400);
    expect(await status(accounts.owner("POST", "/team/support", { email: "helper@platform.test", expiresAt: new Date(Date.now() - 1000).toISOString() }))).toBe(400);
  });

  it("defaults to 3 days, shows on the team page and in the admin's console", async () => {
    const g = await accounts.owner<Grant>("POST", "/team/support", { email: "helper@platform.test", note: "Prices look wrong" });
    const days = (new Date(g.expiresAt).getTime() - Date.now()) / 86400_000;
    expect(days).toBeGreaterThan(2.99);
    expect(days).toBeLessThanOrEqual(3);
    const list = await accounts.owner<Grant[]>("GET", "/team/support");
    expect(list[0]).toMatchObject({ id: g.id, status: "active", adminEmail: "helper@platform.test", scopeName: "All brands" });
    const mine = await client(api, helperToken)<{ organizationId: string }[]>("GET", "/platform/support");
    expect(mine.map((m) => m.organizationId)).toEqual([accounts.orgId]);
    expect(await client(api, otherAdminToken)<unknown[]>("GET", "/platform/support")).toEqual([]);
    const log = await accounts.owner<Entry[]>("GET", "/audit?action=support.open");
    expect(log[0]?.entityId).toBe(g.id);
  });
});

describe("reading under support", () => {
  it("reads the organization's data", async () => {
    const catalog = await support(helperToken, "GET", `/brands/${seed.brandId}/catalog`);
    expect(catalog.status).toBe(200);
    expect(((await catalog.json()) as { products: unknown[] }).products.length).toBeGreaterThan(0);
    expect((await support(helperToken, "GET", "/brands")).status).toBe(200);
    expect((await support(helperToken, "GET", `/branches/${seed.branchA.id}/products`)).status).toBe(200);
    expect((await support(helperToken, "GET", "/audit")).status).toBe(200);
    const me = (await (await support(helperToken, "GET", "/auth/me")).json()) as { user: { kind: string }; capabilities: string[]; support: { orgId: string } };
    expect(me.user.kind).toBe("platform");
    expect(me.support.orgId).toBe(accounts.orgId);
    expect(me.capabilities).not.toContain("catalog.edit");
  });

  it("refuses every write, approval and publish", async () => {
    const dish = (await accounts.owner<{ id: string }[]>("GET", `/branches/${seed.branchA.id}/products`))[0]!;
    const writes: [string, string, unknown?][] = [
      ["POST", "/brands", { slug: "x", nameEn: "X", nameAr: "X" }],
      ["PATCH", `/products/${dish.id}`, { price: 1 }],
      ["PUT", `/branches/${seed.branchA.id}/products/${dish.id}`, { availability: "sold_out" }],
      ["POST", `/branches/${seed.branchA.id}/publish`, {}],
      ["POST", `/brands/${seed.brandId}/publish`, {}],
      ["POST", "/approval-requests/any/approve", {}],
      ["DELETE", "/team/grants/any"],
      ["POST", "/team/support", { email: "other@platform.test" }],
      ["POST", "/auth/change-password", { currentPassword: LOCAL_PASSWORD, newPassword: "something-else-123" }],
    ];
    for (const [method, path, body] of writes) {
      const res = await support(helperToken, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    const [product] = await dbHandle.db.select().from(schema.products).where(eq(schema.products.id, dish.id));
    expect(product?.price).not.toBe(1);
  });

  it("doesn't see screens outside its read capabilities", async () => {
    expect((await support(helperToken, "GET", "/team/members")).status).toBe(403);
    expect((await support(helperToken, "GET", "/team/support")).status).toBe(403);
  });

  it("records every read against the platform admin, never a restaurant person", async () => {
    const log = await accounts.owner<Entry[]>("GET", "/audit?action=support.read&limit=500");
    const read = log.find((e) => e.after?.path === `/api/brands/${seed.brandId}/catalog`);
    expect(read).toMatchObject({ actor: helperId, actorKind: "platform", organizationId: accounts.orgId });
    expect(read?.after?.method).toBe("GET");
  });

  it("gives a platform admin without a grant nothing", async () => {
    expect((await support(otherAdminToken, "GET", `/brands/${seed.brandId}/catalog`)).status).toBe(403);
    expect((await support(otherAdminToken, "GET", "/audit")).status).toBe(403);
    // Without the header, platform accounts still can't read restaurant data.
    expect(await status(client(api, helperToken)("GET", `/brands/${seed.brandId}/catalog`))).toBe(403);
    // And a grant for one organization opens no other.
    expect((await support(helperToken, "GET", "/brands", undefined, "org_nope")).status).toBe(403);
  });
});

describe("ending support", () => {
  it("stops working when it expires", async () => {
    const g = await accounts.owner<Grant>("POST", "/team/support", { email: "other@platform.test", days: 1 });
    expect((await support(otherAdminToken, "GET", "/brands")).status).toBe(200);
    await dbHandle.db.update(schema.supportGrants).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.supportGrants.id, g.id));
    expect((await support(otherAdminToken, "GET", "/brands")).status).toBe(403);
    const list = await accounts.owner<Grant[]>("GET", "/team/support");
    expect(list.find((x) => x.id === g.id)?.status).toBe("expired");
  });

  it("stops working when revoked, and the revoke is audited", async () => {
    const [active] = (await accounts.owner<Grant[]>("GET", "/team/support")).filter((x) => x.status === "active" && x.adminEmail === "helper@platform.test");
    expect(await status(brandMgr("POST", `/team/support/${active!.id}/revoke`))).toBe(403);
    await accounts.owner("POST", `/team/support/${active!.id}/revoke`);
    expect((await support(helperToken, "GET", "/brands")).status).toBe(403);
    expect(await client(api, helperToken)<unknown[]>("GET", "/platform/support")).toEqual([]);
    const log = await accounts.owner<Entry[]>("GET", "/audit?action=support.revoke");
    expect(log[0]?.entityId).toBe(active!.id);
  });

  it("can be limited to one brand", async () => {
    const other = await accounts.owner<{ id: string }>("POST", "/brands", { slug: "mabroom", nameEn: "Mabroom", nameAr: "مبروم" });
    await accounts.owner("POST", "/team/support", { email: "helper@platform.test", scopeType: "brand", scopeId: seed.brandId });
    expect((await support(helperToken, "GET", `/brands/${seed.brandId}/catalog`)).status).toBe(200);
    expect((await support(helperToken, "GET", `/brands/${other.id}/catalog`)).status).toBe(403);
  });
});
