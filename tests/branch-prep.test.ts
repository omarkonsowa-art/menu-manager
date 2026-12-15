import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { groupLimits, menuAt, type SnapshotProduct } from "@menu/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Branch order receiving: the branch sees every incoming order with its lines and moves it along. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dish: { product: SnapshotProduct; picks: string[] };

type Board = {
  branch: { id: string; nameEn: string };
  orders: {
    id: string;
    number: string;
    channel: string;
    state: string;
    items: { name: string; quantity: number; options: string[]; notes: string | null }[];
    customer: { name: string | null } | null;
    prep: { state: string; version: number; readyAt: string | null; on: string };
    delivery: { deliveryState: string } | null;
  }[];
  truncated: boolean;
};

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  const store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  const snap = store.liveSnapshot(seed.branchA.id)!;
  const offered = new Set(menuAt(snap, new Date()).categories.flatMap((c) => c.productIds));
  const product = Object.values(snap.products).find((p) => offered.has(p.id) && p.availability === "available")!;
  dish = { product, picks: product.optionGroups.flatMap((g) => g.options.filter((o) => o.availability !== "sold_out").slice(0, groupLimits(g).min).map((o) => o.id)) };
});
afterAll(() => dbHandle.close());

const invite = async (email: string, roleKey: string, branchId = seed.branchA.id) => {
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roles.find((r) => r.starterKey === roleKey)!.id, scopeType: "branch", scopeId: branchId }] });
  return client(api, await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD));
};

const order = (o: Record<string, unknown> = {}) =>
  accounts.owner<{ id: string; number: string }>("POST", "/orders", {
    source: "whatsapp",
    branchId: seed.branchA.id,
    channel: "pickup",
    customer: { name: "Hoda", phone: "0100 555 8888" },
    address: null,
    items: [{ itemId: dish.product.id, quantity: 2, optionIds: dish.picks, notes: "Extra tahini" }],
    ...o,
  });

describe("Branch order receiving", () => {
  let staff: ApiCall;
  const board = (who: ApiCall = staff) => who<Board>("GET", `/prep/branches/${seed.branchA.id}/orders`);
  const act = (id: string, action: string, version: number, who: ApiCall = staff) => who<{ version: number }>("POST", `/prep/orders/${id}`, { action, version });

  it("gives branch staff the board, and only for their branch", async () => {
    staff = await invite("kitchen@local.test", "staff");
    await order();
    const b = await board();
    expect(b.branch).toMatchObject({ id: seed.branchA.id, nameEn: expect.any(String) });
    expect(b.orders.length).toBeGreaterThan(0);
    expect(await status(staff("GET", `/prep/branches/${seed.branchB.id}/orders`))).toBe(403);
    const marketing = await invite("marketing@local.test", "marketing");
    expect(await status(marketing("GET", `/prep/branches/${seed.branchA.id}/orders`))).toBe(403);
  });

  it("takes a pickup order from queued to handed over, and completes it", async () => {
    const o = await order();
    const shown = (await board()).orders.find((x) => x.id === o.id)!;
    expect(shown).toMatchObject({ number: o.number, channel: "pickup", state: "accepted", customer: { name: "Hoda" }, prep: { state: "queued", version: 0, on: "branch" }, delivery: null });
    expect(shown.items).toEqual([{ id: expect.any(String), name: dish.product.name.en, quantity: 2, options: expect.any(Array), notes: "Extra tahini" }]);

    expect(await status(act(o.id, "HAND_OFF", 0))).toBe(409);
    const started = await act(o.id, "START_PREPARATION", 0);
    expect(await status(act(o.id, "MARK_READY", 0))).toBe(409); // someone else moved it first
    const ready = await act(o.id, "MARK_READY", started.version);
    let now = (await board()).orders.find((x) => x.id === o.id)!;
    expect(now.prep).toMatchObject({ state: "ready", version: ready.version });
    expect(now.prep.readyAt).not.toBeNull();
    await act(o.id, "HAND_OFF", ready.version);
    now = (await board()).orders.find((x) => x.id === o.id)!;
    expect(now).toMatchObject({ state: "completed", prep: { state: "handed_off" } });
    expect(await status(act(o.id, "START_PREPARATION", now.prep.version))).toBe(409);
    expect(await status(act(o.id, "COOK_IT", now.prep.version))).toBe(400);
  });

  it("shows a cancelled order as cancelled and won't prepare it", async () => {
    const o = await order();
    await accounts.owner("POST", `/orders/${o.id}/cancel`, {});
    expect((await board()).orders.find((x) => x.id === o.id)).toMatchObject({ state: "cancelled", prep: { state: "cancelled" } });
    expect(await status(act(o.id, "START_PREPARATION", 0))).toBe(409);
  });

  it("moves a delivery order's kitchen state on its Dispatch task, and leaves the hand-over to the driver", async () => {
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
    const o = await order({ source: "phone", channel: "delivery", address: { text: "12 Syria St", area: "Roushdy" }, deliveryFee: 1500 });
    const shown = (await board()).orders.find((x) => x.id === o.id)!;
    expect(shown).toMatchObject({ area: "Roushdy", prep: { state: "queued", on: "dispatch" }, delivery: { deliveryState: "planning" } });
    const started = await act(o.id, "START_PREPARATION", shown.prep.version);
    const [task] = await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, o.id));
    expect(task).toMatchObject({ kitchenState: "preparing", version: started.version });
    const ready = await act(o.id, "MARK_READY", started.version);
    expect(await status(act(o.id, "HAND_OFF", ready.version))).toBe(409);
    expect(await status(act(o.id, "MARK_READY", 0))).toBe(409);
  });

  it("tops up existing staff roles with the right to receive orders, once, keeping what they had", async () => {
    const { roles } = schema;
    const all = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
    const staffRole = all.find((r) => r.starterKey === "staff")!;
    await dbHandle.db.update(roles).set({ capabilities: ["availability.submit"] }).where(eq(roles.id, staffRole.id));
    const file = readFileSync(fileURLToPath(new URL("../packages/db/migrations/0043_order_prep.sql", import.meta.url)), "utf8");
    const topUp = file.split("--> statement-breakpoint").at(-1)!;
    await dbHandle.db.execute(sql.raw(topUp));
    await dbHandle.db.execute(sql.raw(topUp)); // twice changes nothing more
    const [after] = await dbHandle.db.select().from(roles).where(eq(roles.id, staffRole.id));
    expect(after!.capabilities).toEqual(["availability.submit", "orders.prepare"]);
  });

  it("gives Owners the right to receive orders even when nobody opened Team & Roles", async () => {
    const { roles } = schema;
    const all = await dbHandle.db.select().from(roles);
    const owner = all.find((r) => r.starterKey === "owner")!;
    const without = owner.capabilities.filter((c) => c !== "orders.prepare");
    await dbHandle.db.update(roles).set({ capabilities: without }).where(eq(roles.id, owner.id));
    const file = readFileSync(fileURLToPath(new URL("../packages/db/migrations/0045_owner_orders_prepare.sql", import.meta.url)), "utf8");
    await dbHandle.db.execute(sql.raw(file));
    await dbHandle.db.execute(sql.raw(file)); // twice changes nothing more
    const [after] = await dbHandle.db.select().from(roles).where(eq(roles.id, owner.id));
    expect(after!.capabilities).toEqual([...without, "orders.prepare"]);
  });
});
