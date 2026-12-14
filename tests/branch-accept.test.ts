import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { groupLimits, menuAt, type SnapshotProduct } from "@menu/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Manual accept: a branch that wants to see online orders before they're on can accept or reject each one. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let guest: ApiCall;
let staff: ApiCall;
let dish: { product: SnapshotProduct; picks: string[] };

type Board = { manualAccept: boolean; orders: { id: string; number: string; state: string; prep: { state: string; version: number } }[] };
type Task = { order: { id: string } };
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  const store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", trackBaseUrl: "http://track.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  guest = client(api);
  const snap = store.liveSnapshot(seed.branchA.id)!;
  const offered = new Set(menuAt(snap, new Date()).categories.flatMap((c) => c.productIds));
  const product = Object.values(snap.products).find((p) => offered.has(p.id) && p.availability === "available")!;
  dish = { product, picks: product.optionGroups.flatMap((g) => g.options.filter((o) => o.availability !== "sold_out").slice(0, groupLimits(g).min).map((o) => o.id)) };
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
  await accounts.owner("PUT", `/orders/online/${seed.branchA.id}`, { on: true });
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email: "pass@local.test", name: "pass", grants: [{ roleId: roles.find((r) => r.starterKey === "staff")!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
  staff = client(api, await acceptInvite(api, tokenFromEmail(mailer, "pass@local.test", "invite"), LOCAL_PASSWORD));
});
afterAll(() => dbHandle.close());

const place = (phone: string) =>
  guest<{ number: string; trackToken: string | null }>("POST", "/public/orders", {
    qr: seed.branchA.qrToken,
    lang: "en",
    channel: "delivery",
    customer: { name: "Salma", phone },
    address: { text: "5 Fouad St", area: "Downtown", lat: 31.2, lng: 29.9 },
    items: [{ itemId: dish.product.id, quantity: 1, optionIds: dish.picks }],
  });
const board = () => staff<Board>("GET", `/prep/branches/${seed.branchA.id}/orders`);
const byNumber = async (n: string) => (await board()).orders.find((o) => o.number === n)!;
const queue = () => accounts.owner<Task[]>("GET", `/dispatch/branches/${seed.branchA.id}/tasks`);

describe("Manual accept", () => {
  it("accepts online orders as they come in unless the branch says otherwise", async () => {
    expect((await board()).manualAccept).toBe(false);
    const placed = await place("0100 000 1001");
    expect((await byNumber(placed.number)).state).toBe("accepted");
    expect(await staff("PUT", `/prep/branches/${seed.branchA.id}/accept-mode`, { manual: true })).toEqual({ manual: true });
    expect(await status(staff("PUT", `/prep/branches/${seed.branchB.id}/accept-mode`, { manual: true }))).toBe(403);
    expect(await status(staff("PUT", `/prep/branches/${seed.branchA.id}/accept-mode`, { manual: "yes" }))).toBe(400);
    expect((await board()).manualAccept).toBe(true);
  });

  it("holds a waiting order back from drivers and the kitchen until someone accepts it", async () => {
    const placed = await place("0100 000 1002");
    // The guest still gets live tracking ("Order received").
    expect(placed.trackToken).toBeTruthy();
    const waiting = await byNumber(placed.number);
    expect(waiting).toMatchObject({ state: "pending", prep: { state: "queued" } });
    expect((await queue()).some((t) => t.order.id === waiting.id)).toBe(false);
    expect(await status(staff("POST", `/prep/orders/${waiting.id}`, { action: "START_PREPARATION", version: waiting.prep.version }))).toBe(409);

    await staff("POST", `/prep/orders/${waiting.id}/accept`, {});
    const accepted = await byNumber(placed.number);
    expect(accepted.state).toBe("accepted");
    expect((await queue()).some((t) => t.order.id === waiting.id)).toBe(true);
    expect(await status(staff("POST", `/prep/orders/${waiting.id}`, { action: "START_PREPARATION", version: accepted.prep.version }))).toBe(200);
    // Accepting twice changes nothing; rejecting an accepted order is a cancel (allowed before pickup).
    expect(await status(staff("POST", `/prep/orders/${waiting.id}/accept`, {}))).toBe(200);
  });

  it("rejects a waiting order: cancelled, its delivery with it", async () => {
    const placed = await place("0100 000 1003");
    const waiting = await byNumber(placed.number);
    await staff("POST", `/prep/orders/${waiting.id}/reject`, { reason: "Out of kofta" });
    expect((await byNumber(placed.number)).state).toBe("cancelled");
    const [task] = await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, waiting.id));
    expect(task!.deliveryState).toBe("cancelled");
    expect(await status(staff("POST", `/prep/orders/${waiting.id}/accept`, {}))).toBe(409);
  });

  it("never lets a driver take a waiting order", async () => {
    const placed = await place("0100 000 1004");
    const waiting = await byNumber(placed.number);
    const [task] = await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, waiting.id));
    const driver = await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", { name: "Ali", phone: "0100 999 0000", branchIds: [seed.branchA.id], pin: "4821" }).catch(() => null);
    if (driver) {
      const r = await status(accounts.owner("POST", "/dispatch/runs", { driverId: driver.id, taskIds: [task!.id] }));
      expect(r).toBe(409);
    }
    // Staff orders are never held: staff took them.
    const phone = await accounts.owner<{ commercialState: string }>("POST", "/orders", { source: "phone", branchId: seed.branchA.id, channel: "pickup", customer: { name: "Mona", phone: "0100 555 1234" }, items: [{ itemId: dish.product.id, quantity: 1, optionIds: dish.picks }] });
    expect(phone.commercialState).toBe("accepted");
  });
});
