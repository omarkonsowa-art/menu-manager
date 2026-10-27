import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** The Dispatcher Console's search over HTTP: an open order by its number, the customer's phone, name, area or address. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dispatcher: ApiCall;
const pos = { kind: "integration" as const, id: "foodics" };

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

const taskAt = async (externalRef: string, customer: { name: string; phone: string }, address: { text: string; area?: string }) => {
  const input: OrderInput = {
    source: "foodics",
    externalRef,
    branchId: seed.branchA.id,
    channel: "delivery",
    state: "accepted",
    placedAt: new Date().toISOString(),
    subtotal: 20000,
    deliveryFee: 1500,
    total: 21500,
    paymentType: "card",
    customer,
    address,
    items: [{ name: "Filetto", quantity: 1, unitPrice: 20000 }],
  };
  const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, input, pos);
  return (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!;
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email: "dispatcher@local.test", name: "dispatcher", grants: [{ roleId: roles.find((r) => r.starterKey === "dispatcher")!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
  dispatcher = client(api, await acceptInvite(api, tokenFromEmail(mailer, "dispatcher@local.test", "invite"), LOCAL_PASSWORD));
});
afterAll(() => dbHandle.close());

type Hit = { taskId: string; match: string; orderRef: string; customerName: string | null; area: string | null };
const search = (q: string, branchId = seed.branchA.id) => dispatcher<Hit[]>("GET", `/dispatch/branches/${branchId}/search?q=${encodeURIComponent(q)}`);

describe("Dispatch search", () => {
  it("finds an open order by its number, the customer's phone, name, area or address", async () => {
    const mona = await taskAt("S1521", { name: "Mona Adel", phone: "0100 123 4567" }, { text: "12 Fouad St", area: "Roushdy" });
    const hany = await taskAt("S1524", { name: "Hany Samir", phone: "+20 122 555 0199" }, { text: "3 Corniche Rd", area: "Stanley" });

    expect((await search("#S1521")).map((h) => [h.taskId, h.match])).toEqual([[mona.id, "order"]]);
    // The phone as the customer reads it out, with or without the 0 or the country code, or its last digits.
    for (const q of ["01001234567", "+20 100 123 4567", "4567"]) expect((await search(q)).map((h) => [h.taskId, h.match])).toEqual([[mona.id, "phone"]]);
    expect(await search("hany")).toEqual([{ taskId: hany.id, match: "name", orderRef: "S1524", customerName: "Hany Samir", area: "Stanley" }]);
    expect((await search("stan")).map((h) => [h.taskId, h.match])).toEqual([[hany.id, "area"]]);
    expect((await search("corniche")).map((h) => [h.taskId, h.match])).toEqual([[hany.id, "address"]]);
    // The phone number itself never comes back.
    expect(JSON.stringify(await search("Mona"))).not.toContain("1234567");
  });

  it("takes typed % and _ literally, ignores one letter, and leaves delivered orders out", async () => {
    const t = await taskAt("S1530", { name: "Omar_Test", phone: "0111 222 3333" }, { text: "Somewhere" });
    expect(await search("a%")).toEqual([]);
    expect(await search("O")).toEqual([]);
    expect((await search("omar_")).map((h) => h.taskId)).toEqual([t.id]);
    await dbHandle.db.update(schema.dispatchDeliveryTasks).set({ deliveryState: "delivered" }).where(eq(schema.dispatchDeliveryTasks.id, t.id));
    expect(await search("omar_")).toEqual([]);
  });

  it("needs dispatch access to the branch", async () => {
    expect(await status(search("Mona", seed.branchB.id))).toBe(403);
  });
});
