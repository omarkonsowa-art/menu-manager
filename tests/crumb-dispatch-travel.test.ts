import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { newId } from "@crumb/core";
import { straightLineMaps, type LatLng, type MapsProvider, type MatrixOptions } from "@crumb/dispatch";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Delivery predictions use one maps lookup per order (the snapshot), never one per console refresh. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dispatcher: ApiCall;
const pos = { kind: "integration" as const, id: "foodics" };
const branch = { lat: 31.2357, lng: 29.9511 };
const home = { lat: 31.2567, lng: 29.9711 };

/** Answers 20 minutes for every pair and records each request. */
const calls: { destinations: LatLng[]; opts?: MatrixOptions }[] = [];
let failing = false;
const fakeMaps: MapsProvider = {
  ...straightLineMaps,
  name: "google",
  async travelMatrix(origins, destinations, _vehicle, opts) {
    calls.push({ destinations, opts });
    if (failing) throw new Error("Google Routes answered 503");
    return origins.map(() => destinations.map(() => ({ seconds: 1200, meters: 4000, source: "road" as const })));
  },
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", trackBaseUrl: "http://track.local", maps: { provider: fakeMaps, browserKey: null } });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email: "dispatcher@local.test", name: "dispatcher", grants: [{ roleId: roles.find((r) => r.starterKey === "dispatcher")!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
  dispatcher = client(api, await acceptInvite(api, tokenFromEmail(mailer, "dispatcher@local.test", "invite"), LOCAL_PASSWORD));
  const locationId = newId("location");
  await dbHandle.db.insert(schema.coreLocations).values({ id: locationId, organizationId: accounts.orgId, nameEn: "Roushdy", nameAr: "رشدي", ...branch });
  await dbHandle.db.insert(schema.coreBranchLocations).values({ branchId: seed.branchA.id, locationId });
});
afterAll(() => dbHandle.close());

const order = (externalRef: string, o: Partial<OrderInput> = {}): OrderInput => ({
  source: "foodics",
  externalRef,
  branchId: seed.branchA.id,
  channel: "delivery",
  state: "accepted",
  placedAt: new Date().toISOString(),
  subtotal: 20000,
  deliveryFee: 1500,
  total: 21500,
  paymentType: "cash",
  customer: { name: "Mona", phone: "0100 123 4567" },
  address: { text: "12 Syria St, Roushdy", ...home },
  items: [{ name: "Filetto", quantity: 1, unitPrice: 20000 }],
  ...o,
});

const taskFor = async (ref: string, o: Partial<OrderInput> = {}) => {
  const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, order(ref, o), pos);
  return (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!;
};
const taskRow = async (id: string) => (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, id)))[0]!;
type Queue = { task: { id: string }; predictedDeliveryAt: string }[];
const queue = () => dispatcher<Queue>("GET", `/dispatch/branches/${seed.branchA.id}/tasks`);

describe("Travel snapshot", () => {
  it("looks each new order up once, without live traffic, and predicts delivery from it", async () => {
    const a = await taskFor("T-1");
    const b = await taskFor("T-2");
    const noPin = await taskFor("T-3", { address: { text: "Somewhere in Smouha" } });

    const first = await queue();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.destinations).toHaveLength(2);
    expect(calls[0]!.opts).toEqual({ traffic: false });
    expect(await taskRow(a.id)).toMatchObject({ travelSeconds: 1200, travelSource: "road", version: a.version });
    expect((await taskRow(noPin.id)).travelSource).toBeNull();

    // Ready (predicted) plus the 20 minute snapshot.
    const row = first.find((r) => r.task.id === b.id)!;
    const ready = Math.max(b.predictedReadyAt!.getTime(), Date.now());
    expect(Math.abs(new Date(row.predictedDeliveryAt).getTime() - (ready + 1200_000))).toBeLessThan(5_000);

    // Refreshing the console costs nothing more.
    await queue();
    await queue();
    expect(calls).toHaveLength(1);

    // Only the next new order gets a lookup.
    await taskFor("T-4");
    await queue();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.destinations).toHaveLength(1);
  });

  it("keeps the queue working when the lookup fails", async () => {
    failing = true;
    const t = await taskFor("T-5");
    expect((await queue()).some((r) => r.task.id === t.id)).toBe(true);
    expect((await taskRow(t.id)).travelSource).toBeNull();
    failing = false;
  });

  it("looks a corrected customer location up again, to the new point", async () => {
    const t = await taskFor("T-6");
    await queue();
    expect((await taskRow(t.id)).travelSource).toBe("road");

    const { url } = await dispatcher<{ url: string }>("POST", `/dispatch/tasks/${t.id}/tracking-links`);
    const moved = { lat: home.lat + 0.0005, lng: home.lng };
    const res = await api.request(`/api/track/${url.split("/").pop()}/location`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(moved) });
    expect(((await res.json()) as { outcome: string }).outcome).toBe("applied");
    expect(await taskRow(t.id)).toMatchObject({ travelSeconds: null, travelSource: null });

    const before = calls.length;
    await queue();
    expect(calls).toHaveLength(before + 1);
    expect(calls.at(-1)!.destinations).toEqual([moved]);
    expect((await taskRow(t.id)).travelSource).toBe("road");
  });
});
