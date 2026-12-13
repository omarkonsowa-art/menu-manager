import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Core step 4: capabilities and starter roles follow the Crumb modules an organization has. */
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let api: ReturnType<typeof createApi>;

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
});
afterAll(() => dbHandle.close());

type Role = { starterKey: string | null; capabilities: string[]; name: string };
const call = async (token: string, method: string, path: string, body?: unknown) =>
  api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
const owner = () => accounts.owners[0]!.token;
const capabilityKeys = async () => ((await (await call(owner(), "GET", "/team/capabilities")).json()) as { key: string }[]).map((c) => c.key);
const roles = async () => (await (await call(owner(), "GET", "/team/roles")).json()) as Role[];

describe("Crumb modules", () => {
  it("starts organizations on Crumb Menu only", async () => {
    expect(await (await call(accounts.adminToken, "GET", `/platform/organizations/${accounts.orgId}/modules`)).json()).toEqual({ modules: ["menu"] });
    const keys = await capabilityKeys();
    expect(keys).toContain("catalog.edit");
    expect(keys.some((k) => k.startsWith("dispatch."))).toBe(false);
    expect((await roles()).some((r) => r.starterKey === "dispatcher")).toBe(false);
    const res = await call(owner(), "POST", "/team/roles", { name: "Night dispatch", capabilities: ["dispatch.view"] });
    expect(res.status).toBe(400);
  });

  it("adds Dispatch roles and Owner rights when the platform switches Dispatch on, and takes them off again", async () => {
    const on = await call(accounts.adminToken, "PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
    expect(await on.json()).toEqual({ modules: expect.arrayContaining(["menu", "dispatch"]) });
    expect(await capabilityKeys()).toContain("dispatch.assign");
    const all = await roles();
    expect(all.find((r) => r.starterKey === "dispatcher")!.capabilities).toEqual(["dispatch.view", "dispatch.assign", "dispatch.batch", "orders.take", "orders.prepare", "customers.view"]);
    expect(all.find((r) => r.starterKey === "owner")!.capabilities).toEqual(expect.arrayContaining(["catalog.edit", "dispatch.policy.edit"]));
    expect((await call(owner(), "POST", "/team/roles", { name: "Night dispatch", capabilities: ["dispatch.view"] })).status).toBe(201);

    await call(accounts.adminToken, "PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: false });
    expect((await capabilityKeys()).some((k) => k.startsWith("dispatch."))).toBe(false);
    const ownerRole = (await roles()).find((r) => r.starterKey === "owner")!;
    expect(ownerRole.capabilities.some((k) => k.startsWith("dispatch."))).toBe(false);
    expect(ownerRole.capabilities).toContain("catalog.edit");
  });

  it("only lets platform accounts switch modules, and only real ones", async () => {
    expect((await call(owner(), "PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true })).status).toBe(403);
    expect((await call(accounts.adminToken, "PUT", `/platform/organizations/${accounts.orgId}/modules/core`, { active: false })).status).toBe(400);
    expect((await call(accounts.adminToken, "PUT", `/platform/organizations/${accounts.orgId}/modules/teleport`, { active: true })).status).toBe(400);
  });
});
