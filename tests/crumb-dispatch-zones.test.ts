import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { insidePolygon, matchZone, priceDelivery, zoneCovers, zoneProblem, type Zone } from "@crumb/dispatch";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { quoteDelivery } from "../apps/api/src/dispatch-zones";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Delivery zones and fees: which zone covers a pin, what delivery costs there, and who may change them. */

// Alexandria: two branches about 5.6 km apart along the corniche.
const roushdy = { lat: 31.2265, lng: 29.9497 };
const smouha = { lat: 31.2156, lng: 29.9406 };
const sidiGaber = { lat: 31.2196, lng: 29.9425 }; // ~1 km from Roushdy, ~0.5 km from Smouha
const montaza = { lat: 31.2885, lng: 30.0156 }; // ~9 km out
const square = [
  { lat: 31.2, lng: 29.9 },
  { lat: 31.2, lng: 30.0 },
  { lat: 31.25, lng: 30.0 },
  { lat: 31.25, lng: 29.9 },
];

const zone = (z: Partial<Zone>): Zone => ({ id: "dzn_x", branchId: "brn_a", nameEn: "Z", nameAr: "م", kind: "radius", radiusM: 3000, polygon: null, deliveryFee: 1500, minOrder: 0, freeOver: null, sort: 0, active: true, ...z });

describe("delivery zone rules", () => {
  it("tests circles against the branch pin and polygons against their corners", () => {
    expect(insidePolygon(sidiGaber, square)).toBe(true);
    expect(insidePolygon(montaza, square)).toBe(false);
    expect(zoneCovers(zone({ radiusM: 2000 }), sidiGaber, roushdy)).toBe(true);
    expect(zoneCovers(zone({ radiusM: 500 }), sidiGaber, roushdy)).toBe(false);
    // A circle needs the branch's pin.
    expect(zoneCovers(zone({ radiusM: 50_000 }), sidiGaber, null)).toBe(false);
    expect(zoneCovers(zone({ kind: "polygon", radiusM: null, polygon: square }), sidiGaber, null)).toBe(true);
  });

  it("prices rings by distance: the smaller circle wins unless sort says otherwise", () => {
    const near = zone({ id: "dzn_near", radiusM: 3000, deliveryFee: 1000 });
    const far = zone({ id: "dzn_far", radiusM: 10_000, deliveryFee: 2500 });
    const pins = new Map([["brn_a", roushdy]]);
    expect(matchZone([far, near], pins, sidiGaber)?.zone.id).toBe("dzn_near");
    expect(matchZone([far, near], pins, montaza)?.zone.id).toBe("dzn_far");
    expect(matchZone([far, { ...near, active: false }], pins, sidiGaber)?.zone.id).toBe("dzn_far");
    expect(matchZone([{ ...far, sort: -1 }, near], pins, sidiGaber)?.zone.id).toBe("dzn_far");
    expect(matchZone([near], pins, montaza)).toBeNull();
  });

  it("across branches picks the nearest branch that covers the pin", () => {
    const zones = [zone({ id: "dzn_a", branchId: "brn_a", radiusM: 5000 }), zone({ id: "dzn_b", branchId: "brn_b", radiusM: 5000 })];
    const pins = new Map([["brn_a", roushdy], ["brn_b", smouha]]);
    const m = matchZone(zones, pins, sidiGaber)!;
    expect(m.branchId).toBe("brn_b");
    expect(m.distanceM).toBeGreaterThan(300);
    expect(m.distanceM).toBeLessThan(700);
  });

  it("applies the minimum and free delivery to a subtotal", () => {
    const z = { deliveryFee: 1500, minOrder: 10000, freeOver: 30000 };
    expect(priceDelivery(z)).toEqual({ deliveryFee: 1500, minOrder: 10000, shortBy: 0 });
    expect(priceDelivery(z, 8000)).toEqual({ deliveryFee: 1500, minOrder: 10000, shortBy: 2000 });
    expect(priceDelivery(z, 30000)).toEqual({ deliveryFee: 0, minOrder: 10000, shortBy: 0 });
  });

  it("rejects shapes and amounts that can't be right", () => {
    expect(zoneProblem({ kind: "radius", radiusM: 3000, deliveryFee: 1500, minOrder: 0 })).toBeNull();
    expect(zoneProblem({ kind: "radius", radiusM: 20, deliveryFee: 1500, minOrder: 0 })).toMatch(/radius/);
    expect(zoneProblem({ kind: "polygon", polygon: square.slice(0, 2), deliveryFee: 1500, minOrder: 0 })).toMatch(/3 points/);
    expect(zoneProblem({ kind: "polygon", polygon: [...square.slice(0, 3), { lat: 200, lng: 0 }], deliveryFee: 1500, minOrder: 0 })).toMatch(/valid/);
    expect(zoneProblem({ kind: "radius", radiusM: 3000, deliveryFee: 15.5, minOrder: 0 })).toMatch(/fee/);
    expect(zoneProblem({ kind: "radius", radiusM: 3000, deliveryFee: 1500, minOrder: -1 })).toMatch(/minimum/);
    expect(zoneProblem({ kind: "circle" as never, deliveryFee: 1500, minOrder: 0 })).toMatch(/kind/);
  });
});

const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dispatcher: ApiCall;

const invite = async (email: string, roleKey: string) => {
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roles.find((r) => r.starterKey === roleKey)!.id, scopeType: "brand", scopeId: seed.brandId }] });
  return client(api, await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD));
};
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
  dispatcher = await invite("dispatcher@local.test", "dispatcher");
  await accounts.owner("PUT", `/branches/${seed.branchA.id}/location`, { address: null, ...roushdy });
  await accounts.owner("PUT", `/branches/${seed.branchB.id}/location`, { address: null, ...smouha });
});
afterAll(() => dbHandle.close());

type Quote = { deliverable: boolean; branchId: string | null; zone: { id: string; nameAr: string } | null; deliveryFee: number | null; minOrder: number | null; shortBy: number; freeOver: number | null };
const quote = (who: ApiCall, q: string) => who<Quote>("GET", `/dispatch/delivery-quote?${q}`);

describe("delivery zones over HTTP", () => {
  let nearId: string;

  it("only dispatch.policy.edit sets zones; dispatchers and order takers read them", async () => {
    // Before any zone: 200, not deliverable, and hasZones false so staff fall back to a typed fee.
    expect(await quote(dispatcher, `branchId=${seed.branchA.id}&lat=${sidiGaber.lat}&lng=${sidiGaber.lng}`)).toMatchObject({ hasZones: false, deliverable: false });
    const path = `/dispatch/branches/${seed.branchA.id}/zones`;
    const near = { nameEn: "Roushdy 3 km", nameAr: "رشدي ٣ كم", kind: "radius", radiusM: 3000, deliveryFee: 1500, minOrder: 10000, freeOver: 40000 };
    expect(await status(dispatcher("POST", path, near))).toBe(403);
    expect(await status(accounts.owner("POST", path, { ...near, nameAr: "" }))).toBe(400);
    expect(await status(accounts.owner("POST", path, { ...near, radiusM: 10 }))).toBe(400);
    expect(await status(accounts.owner("POST", "/dispatch/branches/brn_elsewhere/zones", near))).toBe(404);
    const created = await accounts.owner<{ id: string; version: number; polygon: unknown }>("POST", path, near);
    nearId = created.id;
    expect(created).toMatchObject({ version: 1, polygon: null });
    await accounts.owner("POST", path, { nameEn: "City", nameAr: "المدينة", kind: "polygon", polygon: square, deliveryFee: 3000, minOrder: 15000, sort: 5 });
    expect((await dispatcher<{ nameEn: string }[]>("GET", path)).map((z) => z.nameEn)).toEqual(["Roushdy 3 km", "City"]);
    const [entry] = await dbHandle.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "dispatch.zone.create"));
    expect(entry).toBeDefined();
  });

  it("quotes the fee, minimum and free delivery for a pin", async () => {
    expect(await quote(dispatcher, `branchId=${seed.branchA.id}&lat=${sidiGaber.lat}&lng=${sidiGaber.lng}&subtotal=8000`)).toMatchObject({
      hasZones: true,
      deliverable: true,
      branchId: seed.branchA.id,
      zone: { id: nearId, nameAr: "رشدي ٣ كم" },
      deliveryFee: 1500,
      minOrder: 10000,
      shortBy: 2000,
      freeOver: 40000,
    });
    expect((await quote(dispatcher, `branchId=${seed.branchA.id}&lat=${sidiGaber.lat}&lng=${sidiGaber.lng}&subtotal=40000`)).deliveryFee).toBe(0);
    // Outside the circle but inside the drawn city polygon (sorted after the circle).
    const edge = { lat: 31.205, lng: 29.99 };
    expect(await quote(dispatcher, `branchId=${seed.branchA.id}&lat=${edge.lat}&lng=${edge.lng}`)).toMatchObject({ deliverable: true, deliveryFee: 3000, minOrder: 15000 });
    expect(await quote(dispatcher, `branchId=${seed.branchA.id}&lat=${montaza.lat}&lng=${montaza.lng}`)).toMatchObject({ hasZones: true, deliverable: false, deliveryFee: null });
    expect(await status(quote(dispatcher, `branchId=${seed.branchA.id}&lat=x&lng=1`))).toBe(400);
    expect(await status(quote(dispatcher, `lat=1&lng=1`))).toBe(400);
  });

  it("picks the nearest covering branch for a brand-wide quote", async () => {
    await accounts.owner("POST", `/dispatch/branches/${seed.branchB.id}/zones`, { nameEn: "Smouha 2 km", nameAr: "سموحة ٢ كم", kind: "radius", radiusM: 2000, deliveryFee: 1000, minOrder: 0 });
    expect(await quote(dispatcher, `brandId=${seed.brandId}&lat=${sidiGaber.lat}&lng=${sidiGaber.lng}`)).toMatchObject({ branchId: seed.branchB.id, deliveryFee: 1000 });
    // A branch with no zones delivers nowhere.
    expect((await quoteDelivery(dbHandle.db, accounts.orgId, { branchIds: [], point: sidiGaber })).deliverable).toBe(false);
  });

  it("updates with the version last read, switches zones off and deletes them", async () => {
    const zones = await accounts.owner<{ id: string; version: number; nameEn: string; nameAr: string; kind: string; radiusM: number; deliveryFee: number; minOrder: number; freeOver: number | null }[]>("GET", `/dispatch/branches/${seed.branchA.id}/zones`);
    const near = zones.find((z) => z.id === nearId)!;
    const changed = await accounts.owner<{ version: number }>("PUT", `/dispatch/zones/${nearId}`, { ...near, deliveryFee: 2000 });
    expect(changed.version).toBe(2);
    expect(await status(accounts.owner("PUT", `/dispatch/zones/${nearId}`, { ...near, deliveryFee: 2500 }))).toBe(409);
    expect(await status(dispatcher("PUT", `/dispatch/zones/${nearId}`, { ...near, version: 2 }))).toBe(403);
    await accounts.owner("PUT", `/dispatch/zones/${nearId}`, { ...near, version: 2, active: false });
    expect((await quote(dispatcher, `branchId=${seed.branchA.id}&lat=${sidiGaber.lat}&lng=${sidiGaber.lng}`)).deliveryFee).toBe(3000);
    // Dispatchers open and close zones on the day, but can't change their setup.
    const closed = await dispatcher<{ active: boolean; version: number }>("POST", `/dispatch/zones/${nearId}/active`, { active: true });
    expect(closed.active).toBe(true);
    expect((await quote(dispatcher, `branchId=${seed.branchA.id}&lat=${sidiGaber.lat}&lng=${sidiGaber.lng}`)).deliveryFee).toBe(1500);
    expect(await status(dispatcher("POST", `/dispatch/zones/${nearId}/active`, { active: "no" }))).toBe(400);
    expect(await status(accounts.owner("PUT", `/dispatch/zones/${nearId}`, { ...near, version: 3 }))).toBe(409);
    const [opened] = await dbHandle.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "dispatch.zone.open"));
    expect(opened).toBeDefined();
    await accounts.owner("DELETE", `/dispatch/zones/${nearId}`);
    expect(await status(accounts.owner("PUT", `/dispatch/zones/${nearId}`, { ...near, version: 3 }))).toBe(404);
  });
});
