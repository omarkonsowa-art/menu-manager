import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Milestone 1 of Mabroom delivery: staff find a caller by phone, with saved addresses and recent orders. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
const pos = { kind: "integration" as const, id: "foodics" };

type Lookup = {
  customer: { id: string; name: string | null; phone: string | null } | null;
  addresses: { text: string; lastUsedAt: string | null }[];
  orders: { number: string; branchId: string; items: { name: string; quantity: number }[] }[];
  orderCount: number;
};

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  const order = (externalRef: string, o: Partial<OrderInput>): OrderInput => ({
    source: "foodics", externalRef, branchId: seed.branchA.id, channel: "delivery", state: "accepted", placedAt: "2026-12-01T19:00:00Z",
    subtotal: 20000, total: 20000, paymentType: "cash", customer: { name: "Mona", phone: "0100 123 4567" }, items: [{ name: "Filetto", quantity: 2, unitPrice: 10000 }], ...o,
  });
  await ingestOrder(dbHandle.db, accounts.orgId, order("F-1", { address: { text: "12 Syria St" }, placedAt: "2026-12-01T19:00:00Z" }), pos);
  await ingestOrder(dbHandle.db, accounts.orgId, order("F-2", { address: { text: "Office, 5 Fouad St" }, placedAt: "2026-12-05T13:00:00Z" }), pos);
  await ingestOrder(dbHandle.db, accounts.orgId, order("F-3", { branchId: seed.branchB.id, address: { text: "12 Syria St" }, placedAt: "2026-12-03T19:00:00Z" }), pos);
});
afterAll(() => dbHandle.close());

describe("Customer lookup", () => {
  it("finds the caller however the number is typed, with the latest-used address first", async () => {
    const r = await accounts.owner<Lookup>("GET", `/customers/lookup?phone=${encodeURIComponent("+20 100 123 4567")}`);
    expect(r.customer).toMatchObject({ name: "Mona", phone: "0100 123 4567" });
    expect(r.addresses.map((a) => a.text)).toEqual(["Office, 5 Fouad St", "12 Syria St"]);
    expect(r.orders.map((o) => o.number)).toEqual(["F-2", "F-3", "F-1"]);
    expect(r.orders[0]!.items).toEqual([expect.objectContaining({ name: "Filetto", quantity: 2 })]);
    expect(r.orderCount).toBe(3);
  });

  it("answers an empty result for a new caller and refuses a partial number", async () => {
    expect(await accounts.owner<Lookup>("GET", "/customers/lookup?phone=01009999999")).toEqual({ customer: null, addresses: [], orders: [], orderCount: 0 });
    expect(await status(accounts.owner("GET", "/customers/lookup?phone=0100"))).toBe(400);
  });

  it("needs customers.view, and shows only orders at branches the person can see", async () => {
    const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
    await accounts.owner("POST", "/team/members", { email: "staff@local.test", name: "staff", grants: [{ roleId: roles.find((r) => r.starterKey === "staff")!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
    const staff = client(api, await acceptInvite(api, tokenFromEmail(mailer, "staff@local.test", "invite"), LOCAL_PASSWORD));
    expect(await status(staff("GET", "/customers/lookup?phone=01001234567"))).toBe(403);

    const role = await accounts.owner<{ id: string }>("POST", "/team/roles", { name: "Call centre", capabilities: ["customers.view"] });
    await accounts.owner("POST", "/team/members", { email: "calls@local.test", name: "calls", grants: [{ roleId: role.id, scopeType: "branch", scopeId: seed.branchA.id }] });
    const calls = client(api, await acceptInvite(api, tokenFromEmail(mailer, "calls@local.test", "invite"), LOCAL_PASSWORD));
    const r = await calls<Lookup>("GET", "/customers/lookup?phone=01001234567");
    expect(r.orders.map((o) => o.number)).toEqual(["F-2", "F-1"]);
    expect(r.orderCount).toBe(3);
  });
});
