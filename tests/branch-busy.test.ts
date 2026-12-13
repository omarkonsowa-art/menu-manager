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

/** Busy mode: a swamped branch pauses online orders for a while, or asks for more time on new ones. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let guest: ApiCall;
let staff: ApiCall;
let dish: { product: SnapshotProduct; picks: string[] };

type Busy = { pausedUntil: string | null; extraMinutes: number; extraUntil: string | null };
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);
const message = (p: Promise<unknown>) => p.then(() => "", (e: { message: string }) => e.message);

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
  await accounts.owner("PUT", `/orders/online/${seed.branchA.id}`, { on: true });
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email: "pass@local.test", name: "pass", grants: [{ roleId: roles.find((r) => r.starterKey === "staff")!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
  staff = client(api, await acceptInvite(api, tokenFromEmail(mailer, "pass@local.test", "invite"), LOCAL_PASSWORD));
});
afterAll(() => dbHandle.close());

const guestOrder = (phone: string, lang = "en") => ({
  qr: seed.branchA.qrToken,
  lang,
  channel: "pickup",
  customer: { name: "Salma", phone },
  items: [{ itemId: dish.product.id, quantity: 1, optionIds: dish.picks }],
});
const busyPath = () => `/prep/branches/${seed.branchA.id}/busy`;

describe("Busy mode", () => {
  it("starts off, and only the branch's people can change it", async () => {
    expect(await staff<Busy>("GET", busyPath())).toEqual({ pausedUntil: null, extraMinutes: 0, extraUntil: null });
    expect(await status(staff("PUT", `/prep/branches/${seed.branchB.id}/busy`, { pauseMinutes: 15 }))).toBe(403);
    expect(await status(staff("PUT", busyPath(), { pauseMinutes: 20 }))).toBe(400);
    expect(await status(staff("PUT", busyPath(), { extraMinutes: 500 }))).toBe(400);
  });

  it("pauses online orders, tells guests when to come back, and takes them again on resume", async () => {
    expect(await status(guest("POST", "/public/orders", guestOrder("0100 000 0001")))).toBe(200);
    const paused = await staff<Busy>("PUT", busyPath(), { pauseMinutes: 30 });
    expect(new Date(paused.pausedUntil!).getTime() - Date.now()).toBeGreaterThan(29 * 60_000);
    expect(await message(guest("POST", "/public/orders/quote", guestOrder("0100 000 0002")))).toMatch(/The kitchen is busy right now\. Try again in (30|29) min$/);
    expect(await message(guest("POST", "/public/orders", guestOrder("0100 000 0002", "ar")))).toMatch(/المطبخ مشغول الآن\. حاول مرة أخرى بعد \d+ دقيقة$/);
    // Staff still take phone orders while online orders are paused.
    expect(await status(staff("GET", `/prep/branches/${seed.branchA.id}/orders`))).toBe(200);
    const board = await staff<{ busy: Busy }>("GET", `/prep/branches/${seed.branchA.id}/orders`);
    expect(board.busy.pausedUntil).toBe(paused.pausedUntil);
    expect(await staff<Busy>("PUT", busyPath(), { pauseMinutes: 0 })).toMatchObject({ pausedUntil: null });
    expect(await status(guest("POST", "/public/orders", guestOrder("0100 000 0003")))).toBe(200);
  });

  it("stops by itself when the time is up", async () => {
    await staff("PUT", busyPath(), { pauseMinutes: 15, extraMinutes: 20 });
    await dbHandle.db.update(schema.coreSettings).set({ until: new Date(Date.now() - 1000) }).where(eq(schema.coreSettings.scopeId, seed.branchA.id));
    expect(await staff<Busy>("GET", busyPath())).toEqual({ pausedUntil: null, extraMinutes: 0, extraUntil: null });
  });

  it("adds the extra minutes to new delivery orders' ready time", async () => {
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
    const take = async () => {
      const o = await accounts.owner<{ id: string; placedAt: string }>("POST", "/orders", { source: "phone", branchId: seed.branchA.id, channel: "delivery", customer: { name: "Mona", phone: "0100 555 1234" }, address: { text: "12 Syria St" }, items: [{ itemId: dish.product.id, quantity: 1, optionIds: dish.picks }], deliveryFee: 1000 });
      const [task] = await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, o.id));
      return (task!.predictedReadyAt!.getTime() - new Date(o.placedAt).getTime()) / 60_000;
    };
    const usual = await take();
    const busy = await staff<Busy>("PUT", busyPath(), { extraMinutes: 20, extraForMinutes: 45 });
    expect(busy.extraMinutes).toBe(20);
    expect(new Date(busy.extraUntil!).getTime() - Date.now()).toBeGreaterThan(44 * 60_000);
    expect(Math.round((await take()) - usual)).toBe(20);
    await staff("PUT", busyPath(), { extraMinutes: 0 });
    expect(Math.round(await take())).toBe(Math.round(usual));
  });
});
