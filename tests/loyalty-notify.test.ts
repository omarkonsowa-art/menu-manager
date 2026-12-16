import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { programForBrand } from "../apps/api/src/loyalty-programs";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { DEFAULT_CONFIG } from "@crumb/loyalty";
import { schema, type Db } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { saveConfig } from "../apps/api/src/loyalty";
import type { ExpoMessage, PushSender } from "../apps/api/src/customer-push";
import type { AppEnv } from "../apps/api/src/env";
import {
  deliverLoyaltyPushes,
  loyaltyPushes,
  MAX_PUSHES_PER_DAY,
  NEXT_PUSH_KEY,
  notify,
  pushesMayBeDue,
  pushTime,
  rememberNextPush,
  remindExpiringTokens,
} from "../apps/api/src/loyalty-notify";
import { client, seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Loyalty notifications (spec 15): an inbox for everything, pushes only with consent, quiet hours and a daily cap. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let db: Db;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let programId: string;
const base = "/public/brands/seekh-mashwy";
const owner = { kind: "user" as const, id: "usr_owner" };
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

const sent: ExpoMessage[] = [];
const gone = new Set<string>();
const sender: PushSender = {
  async expo(messages) {
    sent.push(...messages);
    return messages.map((m) => (gone.has(m.to) ? { status: "error" as const, details: { error: "DeviceNotRegistered" } } : { status: "ok" as const }));
  },
  async liveActivity() {
    return "ok";
  },
};
const token = (s: string) => `ExponentPushToken[${s.padEnd(20, "x")}]`;

beforeAll(async () => {
  dbHandle = await createLocalDb();
  db = dbHandle.db;
  const mailer = new MemoryMailer();
  api = createApi({ db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", signIn: { testMode: true }, push: sender });
  accounts = await seedAccounts(api, db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  programId = (await programForBrand(db, seed.brandId))!;
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/loyalty`, { active: true });
  await saveConfig(db, programId, { enabled: true, config: DEFAULT_CONFIG }, owner);
});
afterAll(() => dbHandle.close());

let ref = 0;
const order = (phone: string, egp: number, at: string): OrderInput => ({
  source: "foodics",
  externalRef: `NT-${++ref}`,
  branchId: seed.branchA.id,
  channel: "pickup",
  state: "completed",
  placedAt: at,
  subtotal: egp * 100,
  discount: 0,
  deliveryFee: 0,
  total: egp * 100,
  paymentType: "card",
  customer: { name: "Guest", phone },
  items: [{ name: "Wrap", quantity: 1, unitPrice: egp * 100 }],
});
const ingest = (o: OrderInput) => ingestOrder(db, accounts.orgId, o, { kind: "integration", id: "foodics" });
const signIn = async (phone: string): Promise<{ me: ApiCall; customerId: string }> => {
  const guest = client(api);
  const start = await guest<{ testCode: string }>("POST", `${base}/sign-in`, { phone });
  const v = await guest<{ token: string; customer: { id: string } }>("POST", `${base}/sign-in/verify`, { phone, code: start.testCode });
  return { me: client(api, v.token), customerId: v.customer.id };
};
type Notice = { id: string; kind: string; title: { en: string; ar: string }; body: { en: string; ar: string }; data: Record<string, unknown>; read: boolean };
const inbox = (me: ApiCall) => me<{ unread: number; notifications: Notice[] }>("GET", `${base}/me/loyalty/notifications`);
const rows = (customerId: string) => db.select().from(schema.loyaltyNotifications).where(eq(schema.loyaltyNotifications.customerId, customerId));
// 2 PM Cairo: outside the default quiet hours (22:00 to 09:00).
const afternoon = (d: string) => `${d}T12:00:00Z`;

describe("quiet hours", () => {
  it("holds a push until they end, across midnight or not", () => {
    const tz = "Africa/Cairo";
    const night = { quietStart: 22 * 60, quietEnd: 9 * 60 };
    const noon = new Date("2026-12-13T10:00:00Z"); // 12:00 Cairo
    expect(pushTime(night, noon, tz)).toEqual(noon);
    expect(pushTime(night, new Date("2026-12-13T21:30:00Z"), tz).toISOString()).toBe("2026-12-14T07:00:00.000Z"); // 23:30 -> 09:00
    expect(pushTime(night, new Date("2026-12-14T03:15:00Z"), tz).toISOString()).toBe("2026-12-14T07:00:00.000Z"); // 05:15 -> 09:00
    expect(pushTime({ quietStart: 13 * 60, quietEnd: 15 * 60 }, noon, tz)).toEqual(noon);
    expect(pushTime({ quietStart: 11 * 60, quietEnd: 15 * 60 }, noon, tz).toISOString()).toBe("2026-12-13T13:00:00.000Z");
    expect(pushTime({ quietStart: 0, quietEnd: 0 }, new Date("2026-12-13T21:30:00Z"), tz).toISOString()).toBe("2026-12-13T21:30:00.000Z");
  });
});

describe("notifications", () => {
  it("checks what the app sends", async () => {
    const { me } = await signIn("01006660001");
    expect(await status(me("PUT", `${base}/me/loyalty/notification-prefs`, { quietStart: 1440 }))).toBe(400);
    expect(await status(me("PUT", `${base}/me/loyalty/notification-prefs`, { muted: ["streak"] }))).toBe(400);
    expect(await status(me("PUT", `${base}/me/loyalty/notification-prefs`, { push: true }))).toBe(400);
    expect(await status(me("POST", `${base}/me/loyalty/push`, { token: "not-a-token", platform: "ios" }))).toBe(400);
    expect(await status(me("POST", `${base}/me/loyalty/push`, { token: token("aaa"), platform: "web" }))).toBe(400);
    const p = await me<{ prefs: { push: boolean; muted: string[]; quietStart: number; quietEnd: number } }>("GET", `${base}/me/loyalty/notification-prefs`);
    expect(p.prefs).toEqual({ push: false, muted: [], quietStart: 1320, quietEnd: 540 });
    const saved = await me<{ prefs: { muted: string[]; quietStart: number } }>("PUT", `${base}/me/loyalty/notification-prefs`, { muted: ["level", "level"], quietStart: 23 * 60 });
    expect(saved.prefs).toMatchObject({ muted: ["level"], quietStart: 1380 });
    expect(await status(client(api)("GET", `${base}/me/loyalty/notifications`))).toBe(401);
  });

  it("puts tokens and a new level in the inbox, once, without pushing before consent", async () => {
    const { me, customerId } = await signIn("01006660002");
    await ingest(order("01006660002", 600, afternoon("2026-12-01")));
    const box = await inbox(me);
    // 600 points also finish the first passport stamp (6 pieces of 100).
    expect(box.notifications.map((n) => n.kind).sort()).toEqual(["level", "stamp", "tokens"]);
    const tokens = box.notifications.find((n) => n.kind === "tokens")!;
    expect(tokens.title.en).toBe("+42 tokens");
    expect(tokens.data).toMatchObject({ kind: "tokens", link: "/rewards" });
    expect(box.notifications.find((n) => n.kind === "level")!.title.en).toBe("Level 2");
    expect(box.unread).toBe(3);
    expect((await rows(customerId)).every((r) => r.push === "off")).toBe(true);
    // Read one, then all.
    await me("POST", `${base}/me/loyalty/notifications/read`, { ids: [tokens.id] });
    expect((await inbox(me)).unread).toBe(2);
    await me("POST", `${base}/me/loyalty/notifications/read`, { all: true });
    expect((await inbox(me)).unread).toBe(0);
    // The same dedupe key never makes a second notice.
    expect(await notify(db, programId, customerId, "level", "level:2", { n: 2 })).toBe(false);
    expect(await rows(customerId)).toHaveLength(3);
  });

  it("says a new rank instead of the level when an order crosses one", async () => {
    const { me } = await signIn("01006660003");
    await ingest(order("01006660003", 26_000, afternoon("2026-12-02")));
    const box = await inbox(me);
    const kinds = box.notifications.map((n) => n.kind);
    expect(kinds).toContain("rank");
    expect(kinds).not.toContain("level");
    expect(box.notifications.find((n) => n.kind === "rank")!.title).toEqual({ en: "You're Regular now", ar: "بقيت زبون دايم" });
  });

  it("tells about badges and challenges", async () => {
    await accounts.owner("POST", "/loyalty/achievements", { name: { en: "First bite", ar: "أول لقمة" }, description: { en: "Your first order.", ar: "أول طلب ليك." }, icon: "star", rule: { kind: "orders", target: 1 }, xpReward: 25, status: "published" });
    await accounts.owner("POST", "/loyalty/challenges", { name: { en: "One order", ar: "طلب واحد" }, description: { en: "", ar: "" }, steps: [{ kind: "orders", target: 1 }], xpReward: 10, status: "published" });
    const { me } = await signIn("01006660004");
    await ingest(order("01006660004", 100, afternoon("2026-12-03")));
    const box = await inbox(me);
    const badge = box.notifications.find((n) => n.kind === "badge")!;
    expect(badge.title).toEqual({ en: "New badge: First bite", ar: "شارة جديدة: أول لقمة" });
    expect(badge.body.en).toBe("Your first order. +25 XP.");
    expect(box.notifications.find((n) => n.kind === "challenge")!.title.en).toBe("Challenge done: One order");
  });

  it("pushes only after the guest allows it, in their language, and not muted kinds", async () => {
    const { me, customerId } = await signIn("01006660005");
    await me("POST", `${base}/me/loyalty/push`, { token: token("phone5"), platform: "ios", lang: "en" });
    await me("PUT", `${base}/me/loyalty/notification-prefs`, { muted: ["level"] });
    const now = new Date("2026-12-04T12:00:00Z");
    await notify(db, programId, customerId, "tokens", "t:1", { n: 7, total: 7 }, now);
    await notify(db, programId, customerId, "level", "l:1", { n: 3 }, now);
    const byKey = Object.fromEntries((await rows(customerId)).map((r) => [r.dedupeKey, r.push]));
    expect(byKey).toMatchObject({ "t:1": "pending", "l:1": "off" });
    sent.length = 0;
    expect(await deliverLoyaltyPushes(db, sender, now, [customerId])).toEqual({ sent: 1, capped: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: token("phone5"), title: "+7 tokens", channelId: "rewards" });
    expect(sent[0]!.data).toMatchObject({ type: "loyalty", kind: "tokens" });
    // Sending again finds nothing.
    expect(await deliverLoyaltyPushes(db, sender, now, [customerId])).toEqual({ sent: 0, capped: 0 });
  });

  it("holds pushes in quiet hours and tells the timer when", async () => {
    const { me, customerId } = await signIn("01006660006");
    await me("POST", `${base}/me/loyalty/push`, { token: token("phone6"), platform: "android" });
    const late = new Date("2026-12-04T21:00:00Z"); // 23:00 Cairo
    await notify(db, programId, customerId, "tokens", "t:late", { n: 7 }, late);
    const [row] = await rows(customerId);
    expect(row!.sendAfter?.toISOString()).toBe("2026-12-05T07:00:00.000Z");
    expect(await deliverLoyaltyPushes(db, sender, late, [customerId])).toEqual({ sent: 0, capped: 0 });
    const store = memoryStore();
    expect(await pushesMayBeDue(store.kv, late)).toBe(true); // KV doesn't know yet
    await rememberNextPush(db, store.kv);
    expect(await store.kv.get(NEXT_PUSH_KEY)).toBe("2026-12-05T07:00:00.000Z");
    expect(await pushesMayBeDue(store.kv, late)).toBe(false);
    const morning = new Date("2026-12-05T07:00:00Z");
    expect(await pushesMayBeDue(store.kv, morning)).toBe(true);
    sent.length = 0;
    expect((await deliverLoyaltyPushes(db, sender, morning)).sent).toBe(1);
    expect(sent[0]!.title).toBe("⁦+7⁩ توكنز"); // Arabic unless the phone said en
    await rememberNextPush(db, store.kv);
    expect(await store.kv.get(NEXT_PUSH_KEY)).toBe("none");
    expect(await pushesMayBeDue(store.kv, morning)).toBe(false);
  });

  it(`sends at most ${MAX_PUSHES_PER_DAY} pushes a day; the rest stay in the inbox`, async () => {
    const { me, customerId } = await signIn("01006660007");
    await me("POST", `${base}/me/loyalty/push`, { token: token("phone7"), platform: "ios" });
    const now = new Date("2026-12-06T12:00:00Z");
    for (let i = 1; i <= 5; i++) await notify(db, programId, customerId, "level", `cap:${i}`, { n: i }, new Date(now.getTime() + i));
    expect(await deliverLoyaltyPushes(db, sender, new Date(now.getTime() + 10), [customerId])).toEqual({ sent: 3, capped: 2 });
    const later = new Date(now.getTime() + 3600_000);
    await notify(db, programId, customerId, "level", "cap:6", { n: 6 }, later);
    expect(await deliverLoyaltyPushes(db, sender, later, [customerId])).toEqual({ sent: 0, capped: 1 });
    // The next day there is room again.
    const tomorrow = new Date(now.getTime() + 25 * 3600_000);
    await notify(db, programId, customerId, "level", "cap:7", { n: 7 }, tomorrow);
    expect(await deliverLoyaltyPushes(db, sender, tomorrow, [customerId])).toEqual({ sent: 1, capped: 0 });
    expect((await inbox(me)).notifications.filter((n) => n.data.kind === "level")).toHaveLength(7);
  });

  it("forgets a phone the push service says is gone, and stops when the guest turns pushes off", async () => {
    const { me, customerId } = await signIn("01006660008");
    await me("POST", `${base}/me/loyalty/push`, { token: token("old8"), platform: "ios" });
    await me("POST", `${base}/me/loyalty/push`, { token: token("new8"), platform: "ios" });
    gone.add(token("old8"));
    const now = new Date("2026-12-07T12:00:00Z");
    await notify(db, programId, customerId, "tokens", "g:1", { n: 7 }, now);
    expect((await deliverLoyaltyPushes(db, sender, now, [customerId])).sent).toBe(1);
    const devices = await db.select().from(schema.coreCustomerDevices).where(eq(schema.coreCustomerDevices.customerId, customerId));
    expect(Object.fromEntries(devices.map((d) => [d.token, d.disabledAt !== null]))).toEqual({ [token("old8")]: true, [token("new8")]: false });
    // Off: what was waiting stays in the inbox only.
    const late = new Date("2026-12-07T21:00:00Z");
    await notify(db, programId, customerId, "tokens", "g:2", { n: 7 }, late);
    const off = await me<{ prefs: { push: boolean } }>("POST", `${base}/me/loyalty/push/off`, { token: token("new8") });
    expect(off.prefs.push).toBe(false);
    const [waiting] = await db.select().from(schema.loyaltyNotifications).where(and(eq(schema.loyaltyNotifications.customerId, customerId), eq(schema.loyaltyNotifications.dedupeKey, "g:2")));
    expect(waiting!.push).toBe("off");
    await notify(db, programId, customerId, "tokens", "g:3", { n: 7 }, now);
    expect((await rows(customerId)).find((r) => r.dedupeKey === "g:3")!.push).toBe("off");
  });

  it("reminds once about tokens expiring in the next two weeks", async () => {
    const { me, customerId } = await signIn("01006660009");
    await ingest(order("01006660009", 300, afternoon("2026-12-09")));
    const [lot] = await db.select().from(schema.loyaltyTokenLots).where(eq(schema.loyaltyTokenLots.customerId, customerId));
    const soon = new Date(lot!.expiresAt!.getTime() - 10 * 86_400_000);
    expect(await remindExpiringTokens(db, soon)).toBeGreaterThan(0);
    const box = await inbox(me);
    const n = box.notifications.find((x) => x.kind === "expiring")!;
    expect(n.title.en).toMatch(/^21 tokens expire on \d+ [A-Z][a-z]+$/);
    expect(n.body.en).not.toMatch(/streak|lose|hurry/i);
    expect(await remindExpiringTokens(db, soon)).toBe(0);
  });

  it("sends a change's pushes after it commits, and never fails the change", async () => {
    const { me, customerId } = await signIn("01006660010");
    await me("POST", `${base}/me/loyalty/push`, { token: token("phone10"), platform: "ios", lang: "en" });
    const store = memoryStore();
    const failing: PushSender = { ...sender, expo: () => Promise.reject(new Error("push service down")) };
    const make = (push: PushSender) => {
      const app = new Hono<AppEnv>();
      app.use(loyaltyPushes(db, push, store.kv));
      app.post("/x/:key", async (c) => {
        await db.transaction((tx) => notify(tx as unknown as Db, programId, customerId, "level", c.req.param("key"), { n: 9 }, new Date("2026-12-08T12:00:00Z")));
        return c.json({ ok: true });
      });
      return app;
    };
    sent.length = 0;
    expect((await make(sender).request("/x/mw:1", { method: "POST" })).status).toBe(200);
    expect(sent.map((m) => m.title)).toEqual(["Level 9"]);
    expect(await store.kv.get(NEXT_PUSH_KEY)).toBe("none");
    expect((await make(failing).request("/x/mw:2", { method: "POST" })).status).toBe(200);
  });
});
