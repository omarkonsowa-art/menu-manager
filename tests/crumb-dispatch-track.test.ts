import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { newId } from "@crumb/core";
import { customerDriverPosition, customerStatus, driverFirstName, etaRange, instructionsEditable, isDelayed, locationChange, timelineStep } from "@crumb/dispatch";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Customer tracking: links, what the customer may see at each step, and what they never see. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dispatcher: ApiCall;
let branchMgr: ApiCall;
let driverId: string;
const pos = { kind: "integration" as const, id: "foodics" };
const branch = { lat: 31.2357, lng: 29.9511 };
// Two customers about 2.5 km and 3 km from the branch.
const monaHome = { lat: 31.2567, lng: 29.9711 };
const samiHome = { lat: 31.2901, lng: 30.0112 };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", trackBaseUrl: "http://track.local/" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  const invite = async (email: string, key: string) => {
    await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roles.find((r) => r.starterKey === key)!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
    return client(api, await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD));
  };
  dispatcher = await invite("dispatcher@local.test", "dispatcher");
  branchMgr = await invite("branch-manager@local.test", "branch_manager");
  const locationId = newId("location");
  await dbHandle.db.insert(schema.coreLocations).values({ id: locationId, organizationId: accounts.orgId, nameEn: "Roushdy", nameAr: "رشدي", ...branch });
  await dbHandle.db.insert(schema.coreBranchLocations).values({ branchId: seed.branchA.id, locationId });
  await dbHandle.db.update(schema.branches).set({ phone: "03 123 4567" }).where(eq(schema.branches.id, seed.branchA.id));
  const staffId = newId("staff");
  await dbHandle.db.insert(schema.coreStaff).values({ id: staffId, organizationId: accounts.orgId, name: "Ahmed Mahmoud Ali", phone: "01001234567" });
  driverId = (await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", { staffId, homeBranchId: seed.branchA.id, capacityUnits: 3 })).id;
  await dispatcher("POST", `/dispatch/drivers/${driverId}/shifts`, { branchId: seed.branchA.id });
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
  notes: "VIP, kitchen: extra fast",
  customer: { name: "Mona Hassan", phone: "0100 765 4321" },
  address: { text: "12 Syria St, Roushdy", ...monaHome },
  items: [{ name: "Filetto", quantity: 2, unitPrice: 10000, options: [{ name: "Extra garlic", price: 0 }] }],
  ...o,
});

const taskFor = async (ref: string, o: Partial<OrderInput> = {}) => {
  const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, order(ref, o), pos);
  return (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!;
};
const versionOf = async (taskId: string) => (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, taskId)))[0]!.version;
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

/** What the customer's phone gets: no cookie, no session, only the link. */
async function customerSends(url: string, method: string, path: string, body: unknown) {
  const token = new URL(url).pathname.split("/").pop()!;
  const res = await api.request(`/api/track/${token}/${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
async function customer(url: string, query = "") {
  const token = new URL(url).pathname.split("/").pop()!;
  const res = await api.request(`/api/track/${token}${query}`);
  return { status: res.status, headers: res.headers, json: (await res.json()) as Record<string, any>, raw: "" };
}
const linkFor = async (taskId: string) => (await dispatcher<{ url: string }>("POST", `/dispatch/tasks/${taskId}/tracking-links`)).url;
const gps = (point: { lat: number; lng: number }) => dispatcher("POST", `/dispatch/drivers/${driverId}/locations`, { points: [{ ...point, recordedAt: new Date().toISOString() }] });

describe("Customer tracking rules", () => {
  it("map internal states to the customer's simple story, never showing soft assignments", () => {
    expect(customerStatus({ deliveryState: "planning", kitchenState: "queued" }, 30)).toBe("confirmed");
    expect(customerStatus({ deliveryState: "planning", kitchenState: "preparing" }, 30)).toBe("preparing");
    expect(customerStatus({ deliveryState: "planning", kitchenState: "ready" }, 30)).toBe("ready");
    expect(customerStatus({ deliveryState: "assigned", kitchenState: "ready" }, 30)).toBe("driver_assigned");
    expect(customerStatus({ deliveryState: "picked_up", kitchenState: "handed_off" }, 12)).toBe("on_the_way");
    expect(customerStatus({ deliveryState: "picked_up", kitchenState: "handed_off" }, 4)).toBe("arriving");
    expect(customerStatus({ deliveryState: "at_customer", kitchenState: "handed_off" }, null)).toBe("arrived");
    expect(timelineStep("ready")).toBe(1);
    expect(timelineStep("delivered")).toBe(4);
  });

  it("give ranges that narrow as more is known and don't jitter far out", () => {
    const now = new Date("2026-10-25T19:00:00Z");
    const at = (m: number) => new Date(now.getTime() + m * 60_000);
    const before = etaRange("before_assignment", at(40), now);
    expect([before.earliest.toISOString(), before.latest.toISOString()]).toEqual(["2026-10-25T19:35:00.000Z", "2026-10-25T19:45:00.000Z"]);
    // A minute of noise far out lands on the same 5-minute marks.
    expect(etaRange("before_assignment", at(41), now)).toEqual(before);
    const near = etaRange("picked_up", at(4), now);
    expect((near.latest.getTime() - near.earliest.getTime()) / 60_000).toBeLessThanOrEqual(3);
    const stale = etaRange("picked_up", at(4), now, true);
    expect(stale.latest.getTime() - stale.earliest.getTime()).toBeGreaterThan(near.latest.getTime() - near.earliest.getTime());
    expect(isDelayed(at(50), at(40), 8)).toBe(true);
    expect(isDelayed(at(47), at(40), 8)).toBe(false);
  });

  it("show the driver about 100 m off until close, and only their first name", () => {
    expect(customerDriverPosition({ lat: 31.23456, lng: 29.95678 }, monaHome)).toEqual({ lat: 31.235, lng: 29.957, approximate: true });
    expect(customerDriverPosition({ lat: 31.2561, lng: 29.9705 }, monaHome)).toEqual({ lat: 31.2561, lng: 29.9705, approximate: false });
    expect(driverFirstName("  Ahmed Mahmoud Ali ")).toBe("Ahmed");
    expect(driverFirstName("")).toBeNull();
  });
});

describe("Customer tracking", () => {
  it("issues links only to dispatchers, as opaque tokens", async () => {
    const t = await taskFor("T-1");
    expect(await status(branchMgr("POST", `/dispatch/tasks/${t.id}/tracking-links`))).toBe(403);
    const { url } = await dispatcher<{ url: string }>("POST", `/dispatch/tasks/${t.id}/tracking-links`);
    expect(url).toMatch(/^http:\/\/track\.local\/t\/[A-Za-z0-9_-]{43}$/);
    expect(url).not.toContain(t.id);
    const [row] = await dbHandle.db.select().from(schema.dispatchTrackingLinks).where(eq(schema.dispatchTrackingLinks.deliveryTaskId, t.id));
    expect(row!.tokenHash).not.toBe(url.split("/").pop());

    expect((await api.request("/api/track/nope")).status).toBe(404);
    expect((await api.request("/api/track/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).status).toBe(404);
  });

  it("follows one order from confirmed to delivered, with only what the customer may see", async () => {
    const mona = await taskFor("T-2");
    const sami = await taskFor("T-3", { customer: { name: "Sami Fathy", phone: "0122 000 1111" }, address: { text: "7 Abu Qir St", ...samiHome }, paymentType: "online" });
    const monaUrl = await linkFor(mona.id);
    const samiUrl = await linkFor(sami.id);

    let v = await customer(monaUrl);
    expect(v.status).toBe(200);
    expect(v.headers.get("cache-control")).toBe("no-store");
    expect(v.json).toMatchObject({ status: "confirmed", step: 0, driver: null, map: null, order: { number: "T-2", total: 21500, payment: { kind: "cash", amountDue: 21500 }, items: [{ name: "Filetto", quantity: 2, options: ["Extra garlic"] }] }, branch: { phone: "03 123 4567" } });
    expect(v.json.eta.earliest < v.json.eta.latest).toBe(true);

    // A planned (soft) run is invisible to the customer.
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: [mona.id, sami.id] });
    v = await customer(monaUrl);
    expect(v.json).toMatchObject({ status: "confirmed", driver: null });

    await dispatcher("POST", `/dispatch/tasks/${mona.id}/kitchen`, { action: "START_PREPARATION", version: await versionOf(mona.id) });
    expect((await customer(monaUrl)).json.status).toBe("preparing");

    const run = await dispatcher<{ run: { version: number } }>("GET", `/dispatch/runs/${runId}`);
    await dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: run.run.version });
    v = await customer(monaUrl);
    expect(v.json).toMatchObject({ status: "driver_assigned", step: 2, driver: { firstName: "Ahmed", vehicle: "motorbike", phone: null }, map: null });

    // Both picked up; Mona is the first drop-off.
    for (const t of [mona, sami]) {
      await dispatcher("POST", `/dispatch/tasks/${t.id}/kitchen`, { action: "MARK_READY", version: await versionOf(t.id) });
      await dispatcher("POST", `/dispatch/tasks/${t.id}/actions`, { action: "PICK_UP", version: await versionOf(t.id) });
    }
    await gps(branch);
    v = await customer(monaUrl);
    expect(v.json).toMatchObject({ status: "on_the_way", step: 3, notices: [], map: { driver: { approximate: true }, destination: monaHome } });
    const s = await customer(samiUrl);
    // Sami waits for Mona's stop: told so, with no map (it would show where Mona lives).
    expect(s.json).toMatchObject({ status: "on_the_way", notices: ["other_delivery_first"], map: null, order: { payment: { kind: "paid" } } });
    expect(Date.parse(s.json.eta.earliest)).toBeGreaterThan(Date.parse(v.json.eta.earliest));

    // Nothing internal leaves: no ids, other customers, notes, staff names or SLA.
    for (const page of [v, s]) {
      const raw = JSON.stringify(page.json);
      for (const secret of [mona.id, sami.id, runId, driverId, mona.orderId, "Mahmoud", "01001234567", "VIP", "sla", "slaTarget", "codAmount", "version"]) expect(raw).not.toContain(secret);
    }
    expect(JSON.stringify(s.json)).not.toContain(String(monaHome.lat));
    expect(JSON.stringify(s.json)).not.toContain("Mona");
    expect(JSON.stringify(v.json)).not.toContain("Sami");

    // Close by, the position is exact and the status is "arriving".
    await gps({ lat: 31.2561, lng: 29.9705 });
    v = await customer(monaUrl);
    expect(v.json).toMatchObject({ status: "arriving", map: { driver: { lat: 31.2561, lng: 29.9705, approximate: false } } });

    // Calling the driver is the restaurant's choice, and only once the food is on the way.
    await accounts.owner("PUT", "/dispatch/settings", { key: "dispatch.track_driver_calls", level: "branch", scopeId: seed.branchA.id, value: true });
    expect((await customer(monaUrl)).json.driver.phone).toBe("01001234567");

    // An unreachable customer is told the driver is trying to reach them.
    await dispatcher("POST", "/dispatch/exceptions", { category: "customer_unreachable", deliveryTaskId: mona.id });
    expect((await customer(monaUrl)).json.notices).toContain("driver_trying_to_reach_you");

    await dispatcher("POST", `/dispatch/tasks/${mona.id}/actions`, { action: "COMPLETE_DELIVERY", version: await versionOf(mona.id) });
    v = await customer(monaUrl);
    expect(v.json).toMatchObject({ status: "delivered", step: 4, eta: null, driver: null, map: null, notices: [] });
    expect(v.json.deliveredAt).toBeTruthy();

    // With Mona done, Sami's map comes on.
    expect((await customer(samiUrl)).json).toMatchObject({ notices: [], map: { destination: samiHome } });

    // Opens are counted; reloads after a live update aren't.
    await customer(monaUrl, "?reload=1");
    const [link] = await dbHandle.db.select().from(schema.dispatchTrackingLinks).where(eq(schema.dispatchTrackingLinks.deliveryTaskId, mona.id));
    expect(link!.opens).toBe(9);
    expect(link!.firstOpenedAt).toBeTruthy();
  });

  it("stops working when revoked, or some days after the order ends", async () => {
    const t = await taskFor("T-4");
    const url = await linkFor(t.id);
    expect((await customer(url)).status).toBe(200);
    expect(await dispatcher("POST", `/dispatch/tasks/${t.id}/tracking-links/revoke`)).toEqual({ revoked: 1 });
    expect((await customer(url)).status).toBe(410);

    const done = await taskFor("T-5");
    const later = await linkFor(done.id);
    await dbHandle.db.update(schema.dispatchDeliveryTasks).set({ deliveryState: "delivered", deliveredAt: new Date(Date.now() - 6 * 86_400_000) }).where(eq(schema.dispatchDeliveryTasks.id, done.id));
    expect((await customer(later)).status).toBe(200);
    await dbHandle.db.update(schema.dispatchDeliveryTasks).set({ deliveredAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(schema.dispatchDeliveryTasks.id, done.id));
    const gone = await customer(later);
    expect(gone.status).toBe(410);
    expect(gone.json.error).toBe("This tracking link has expired");
    // No new links for finished orders.
    expect(await status(dispatcher("POST", `/dispatch/tasks/${done.id}/tracking-links`))).toBe(409);
  });

  it("says when the order runs late against the promise made at acceptance", async () => {
    const t = await taskFor("T-6", { placedAt: new Date(Date.now() - 60 * 60_000).toISOString() });
    const v = await customer(await linkFor(t.id));
    expect(v.json.notices).toContain("delayed");
  });

  it("opens the order's own live topic, never another", async () => {
    const t = await taskFor("T-7");
    const url = await linkFor(t.id);
    const token = url.split("/").pop()!;
    expect((await api.request(`/api/track/${token}/live`)).status).toBe(426);
    expect((await api.request(`/api/track/${token}/live`, { headers: { upgrade: "websocket" } })).status).toBe(503);
    const connected: string[] = [];
    const withLive = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", live: { publish: async () => {}, connect: async (topic) => (connected.push(topic), new Response(null, { status: 200 })) } });
    await withLive.request(`/api/track/${token}/live`, { headers: { upgrade: "websocket" } });
    expect(connected).toEqual([`track:${t.id}`]);
  });
});

describe("Customer corrections", () => {
  it("apply small moves at once and leave big ones to the dispatcher", () => {
    expect(locationChange("planning", null, monaHome, 150)).toEqual({ outcome: "applied", metersMoved: null });
    expect(locationChange("picked_up", monaHome, { lat: 31.2571, lng: 29.9712 }, 150).outcome).toBe("applied");
    expect(locationChange("picked_up", monaHome, samiHome, 150)).toEqual({ outcome: "pending", metersMoved: expect.any(Number) });
    expect(locationChange("delivered", monaHome, samiHome, 150).outcome).toBe("refused");
    expect(instructionsEditable("assigned")).toBe(true);
    expect(instructionsEditable("picked_up")).toBe(false);
  });

  it("let the customer fix the location and add instructions, with big moves approved by a dispatcher", async () => {
    const noPin = await taskFor("C-1", { address: { text: "Near the mosque, Roushdy" } });
    const url = await linkFor(noPin.id);
    let v = await customer(url);
    // No usable point: the customer is asked for one before the driver leaves.
    expect(v.json.notices).toContain("share_location");
    expect(v.json.can).toEqual({ shareLocation: true, editInstructions: true, sayComing: false });

    expect((await customerSends(url, "POST", "location", { lat: 200, lng: 0 })).status).toBe(400);
    let r = await customerSends(url, "POST", "location", { ...monaHome, accuracyM: 12 });
    expect(r.json.outcome).toBe("applied");
    expect(r.json.view.notices).not.toContain("share_location");

    // A few meters: applied without asking anyone.
    r = await customerSends(url, "POST", "location", { lat: monaHome.lat + 0.0003, lng: monaHome.lng });
    expect(r.json.outcome).toBe("applied");

    // Kilometers away: waits for the dispatcher, and the old point stays in use.
    r = await customerSends(url, "POST", "location", samiHome);
    expect(r.json.outcome).toBe("pending");
    expect(r.json.view.notices).toContain("confirming_location");
    const [task] = await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, noPin.id));
    expect(task!.dropoffLat).toBeCloseTo(monaHome.lat + 0.0003, 6);

    const pending = await dispatcher<{ id: number; deliveryTaskId: string; metersMoved: number }[]>("GET", `/dispatch/branches/${seed.branchA.id}/location-updates`);
    expect(pending).toEqual([expect.objectContaining({ deliveryTaskId: noPin.id, metersMoved: expect.any(Number) })]);
    expect(await status(branchMgr("POST", `/dispatch/location-updates/${pending[0]!.id}/actions`, { action: "APPROVE" }))).toBe(403);
    expect(await dispatcher("POST", `/dispatch/location-updates/${pending[0]!.id}/actions`, { action: "APPROVE" })).toMatchObject({ state: "approved" });
    expect(await status(dispatcher("POST", `/dispatch/location-updates/${pending[0]!.id}/actions`, { action: "REJECT" }))).toBe(409);
    const [moved] = await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, noPin.id));
    expect([moved!.dropoffLat, moved!.dropoffLng]).toEqual([samiHome.lat, samiHome.lng]);
    const [audited] = await dbHandle.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "dispatch.location.approve"));
    expect(audited?.entityId).toBe(noPin.id);

    // A newer far move replaces one still waiting; rejecting keeps the point.
    await customerSends(url, "POST", "location", monaHome);
    await customerSends(url, "POST", "location", branch);
    const waiting = await dispatcher<{ id: number }[]>("GET", `/dispatch/branches/${seed.branchA.id}/location-updates`);
    expect(waiting).toHaveLength(1);
    await dispatcher("POST", `/dispatch/location-updates/${waiting[0]!.id}/actions`, { action: "REJECT", reason: "Outside the zone" });
    expect((await customer(url)).json.notices).not.toContain("confirming_location");

    // Instructions before pickup, trimmed; the dispatcher's queue shows them.
    const saved = await customerSends(url, "PUT", "instructions", { floor: " 3 ", apartment: "12", landmark: "Green gate   next to the pharmacy", callOnArrival: true, extra: "ignored" });
    expect(saved.json.instructions).toEqual({ floor: "3", apartment: "12", landmark: "Green gate next to the pharmacy", callOnArrival: true });
    const queue = await dispatcher<{ task: { id: string; instructions: unknown } }[]>("GET", `/dispatch/branches/${seed.branchA.id}/tasks`);
    expect(queue.find((x) => x.task.id === noPin.id)!.task.instructions).toEqual(saved.json.instructions);
    expect((await customerSends(url, "PUT", "instructions", { floor: 3 })).status).toBe(400);
  });

  it("let the customer answer a driver who can't reach them, and stop instructions after pickup", async () => {
    const t = await taskFor("C-2");
    const url = await linkFor(t.id);
    expect((await customerSends(url, "POST", "coming", {})).status).toBe(409);
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: [t.id] });
    const run = await dispatcher<{ run: { version: number } }>("GET", `/dispatch/runs/${runId}`);
    await dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: run.run.version });
    await dispatcher("POST", `/dispatch/tasks/${t.id}/kitchen`, { action: "MARK_READY", version: await versionOf(t.id) });
    await dispatcher("POST", `/dispatch/tasks/${t.id}/actions`, { action: "PICK_UP", version: await versionOf(t.id) });
    expect((await customerSends(url, "PUT", "instructions", { floor: "2" })).status).toBe(409);

    await dispatcher("POST", "/dispatch/exceptions", { category: "customer_unreachable", deliveryTaskId: t.id });
    expect((await customer(url)).json.can.sayComing).toBe(true);
    const v = await customerSends(url, "POST", "coming", {});
    expect(v.json.notices).toContain("coming");
    expect(v.json.notices).not.toContain("driver_trying_to_reach_you");
    const queue = await dispatcher<{ task: { id: string; customerComingAt: string | null } }[]>("GET", `/dispatch/branches/${seed.branchA.id}/tasks`);
    expect(queue.find((x) => x.task.id === t.id)!.task.customerComingAt).toBeTruthy();
  });

  it("caps how many locations one order takes, and respects a restaurant that turns editing off", async () => {
    const t = await taskFor("C-3");
    const url = await linkFor(t.id);
    for (let i = 0; i < 10; i++) expect((await customerSends(url, "POST", "location", { lat: monaHome.lat + i * 0.0001, lng: monaHome.lng })).status).toBe(200);
    expect((await customerSends(url, "POST", "location", monaHome)).status).toBe(409);

    await accounts.owner("PUT", "/dispatch/settings", { key: "dispatch.track_location_editing", level: "branch", scopeId: seed.branchA.id, value: false });
    const other = await linkFor((await taskFor("C-4")).id);
    expect((await customer(other)).json.can).toEqual({ shareLocation: false, editInstructions: false, sayComing: false });
    expect((await customerSends(other, "PUT", "instructions", { floor: "1" })).status).toBe(409);
    await accounts.owner("PUT", "/dispatch/settings", { key: "dispatch.track_location_editing", level: "branch", scopeId: seed.branchA.id, value: true });
  });
});
