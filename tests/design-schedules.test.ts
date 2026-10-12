import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import type { BrandDesign, MenuSnapshot } from "@menu/core";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { runDueDesignSchedules } from "../apps/api/src/design-schedules";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Scheduled designs (Menu Design spec section 57): the saved draft goes live on chosen branches at
 * a set time and, when it has an end, each branch goes back to the design it had before.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let store: ReturnType<typeof memoryStore>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let owner: ApiCall;
let ownerToken: string;
let marketingToken: string;

type Schedule = { id: string; name: string; status: string; version: number | null; reason: string; startAt: string; endAt: string | null; branchIds: string[] };
const raw = async (token: string, method: string, path: string, body?: unknown) => {
  const res = await api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const liveDesign = (branchId: string): BrandDesign => (store.liveSnapshot(branchId) as MenuSnapshot).brand.design!;
const design = () => owner<{ revision: number; design: { branding: { radius: number } } }>("GET", `/brands/${seed.brandId}/design`);
const setRadius = async (radius: number) => {
  const d = await design();
  await owner("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { radius } });
};
const schedules = async () => (await owner<{ schedules: Schedule[] }>("GET", `/brands/${seed.brandId}/design/schedules`)).schedules;
const hours = (h: number) => new Date(Date.now() + h * 3_600_000);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  ownerToken = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  const marketing = roles.find((r) => r.starterKey === "marketing")!.id;
  await owner("POST", "/team/members", { email: "marketing@local.test", name: "marketing", grants: [{ roleId: marketing, scopeType: "brand", scopeId: seed.brandId }] });
  marketingToken = await acceptInvite(api, tokenFromEmail(mailer, "marketing@local.test", "invite"), LOCAL_PASSWORD);
  void client;
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("scheduled designs", () => {
  const before = () => liveDesign(seed.branchA.id).branding.radius;
  let ramadan: Schedule;

  it("refuses times in the past or out of order, and people who can't publish the design", async () => {
    const path = `/brands/${seed.brandId}/design/schedules`;
    expect((await raw(ownerToken, "POST", path, { startAt: hours(-1).toISOString() })).status).toBe(400);
    expect((await raw(ownerToken, "POST", path, { startAt: hours(2).toISOString(), endAt: hours(1).toISOString() })).status).toBe(400);
    expect((await raw(ownerToken, "POST", path, { startAt: hours(1).toISOString(), branchIds: ["brn_missing"] })).status).toBe(404);
    expect((await raw(marketingToken, "POST", path, { startAt: hours(1).toISOString() })).status).toBe(403);
    expect(await schedules()).toEqual([]);
  });

  it("locks the saved draft and won't let two schedules overlap on a branch", async () => {
    await setRadius(3);
    ramadan = await owner<Schedule>("POST", `/brands/${seed.brandId}/design/schedules`, { name: "Ramadan theme", startAt: hours(1).toISOString(), endAt: hours(3).toISOString() });
    expect(ramadan).toMatchObject({ name: "Ramadan theme", status: "scheduled", branchIds: [seed.branchA.id, seed.branchB.id] });
    expect(ramadan).not.toHaveProperty("design");
    const clash = await raw(ownerToken, "POST", `/brands/${seed.brandId}/design/schedules`, { startAt: hours(2).toISOString(), branchIds: [seed.branchB.id] });
    expect(clash.status).toBe(409);
    expect(clash.body.error ?? clash.body.message).toMatch(/Ramadan theme/);
    // Editing the draft afterwards doesn't change what is scheduled.
    await setRadius(20);
  });

  it("goes live on its branches at the start, as a new design version", async () => {
    const was = before();
    expect(await runDueDesignSchedules(dbHandle.db, store, new Date())).toEqual([]);
    const ran = await runDueDesignSchedules(dbHandle.db, store, hours(1.1));
    expect(ran).toEqual([{ id: ramadan.id, status: "live", reason: "" }]);
    expect(liveDesign(seed.branchA.id).branding.radius).toBe(3);
    expect(liveDesign(seed.branchB.id).branding.radius).toBe(3);
    expect(was).not.toBe(3);
    const [s] = await schedules();
    expect(s).toMatchObject({ status: "live", version: 2 });
    // Running again at the same moment does nothing more.
    expect(await runDueDesignSchedules(dbHandle.db, store, hours(1.1))).toEqual([]);
  });

  it("takes each branch back at the end, keeping any design published since", async () => {
    // Branch B gets another design while Ramadan is live; going back would undo that.
    await setRadius(5);
    await owner("POST", `/brands/${seed.brandId}/design/release`, { branchIds: [seed.branchB.id] });
    const ran = await runDueDesignSchedules(dbHandle.db, store, hours(3.1));
    expect(ran).toEqual([{ id: ramadan.id, status: "done", reason: expect.stringMatching(/Kept the design published since on .*B/) }]);
    expect(liveDesign(seed.branchA.id).branding.radius).not.toBe(3);
    expect(liveDesign(seed.branchB.id).branding.radius).toBe(5);
  });

  it("can be cancelled before it starts, or ended early", async () => {
    const later = await owner<Schedule>("POST", `/brands/${seed.brandId}/design/schedules`, { startAt: hours(5).toISOString(), branchIds: [seed.branchA.id] });
    expect((await owner<Schedule>("POST", `/brands/${seed.brandId}/design/schedules/${later.id}/cancel`)).status).toBe("cancelled");
    expect(await runDueDesignSchedules(dbHandle.db, store, hours(6))).toEqual([]);

    const was = liveDesign(seed.branchA.id).branding.radius;
    await setRadius(7);
    const sale = await owner<Schedule>("POST", `/brands/${seed.brandId}/design/schedules`, { name: "Summer", startAt: new Date().toISOString(), endAt: hours(48).toISOString(), branchIds: [seed.branchA.id] });
    await runDueDesignSchedules(dbHandle.db, store, hours(0.1));
    expect(liveDesign(seed.branchA.id).branding.radius).toBe(7);
    const ended = await owner<Schedule>("POST", `/brands/${seed.brandId}/design/schedules/${sale.id}/cancel`);
    expect(ended.status).toBe("done");
    expect(liveDesign(seed.branchA.id).branding.radius).toBe(was);
    expect((await raw(ownerToken, "POST", `/brands/${seed.brandId}/design/schedules/${sale.id}/cancel`)).status).toBe(400);
    expect((await raw(marketingToken, "POST", `/brands/${seed.brandId}/design/schedules/${sale.id}/cancel`)).status).toBe(403);
  });

  it("fails rather than going live after its end has passed", async () => {
    const late = await owner<Schedule>("POST", `/brands/${seed.brandId}/design/schedules`, { startAt: hours(10).toISOString(), endAt: hours(11).toISOString(), branchIds: [seed.branchA.id] });
    const ran = await runDueDesignSchedules(dbHandle.db, store, hours(12));
    expect(ran).toEqual([{ id: late.id, status: "failed", reason: "Its end time passed before it could go live." }]);
  });
});
