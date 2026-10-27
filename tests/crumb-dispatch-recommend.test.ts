import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { newId } from "@crumb/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Dispatch recommendations over HTTP: ranked drivers, two-order batches and stop sequencing. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dispatcher: ApiCall;
const drivers: Record<string, string> = {};
let onRun: string;
const pos = { kind: "integration" as const, id: "foodics" };
const branch = { lat: 31.22, lng: 29.95 };
const east1 = { lat: 31.226, lng: 29.965 };
const east2 = { lat: 31.23, lng: 29.975 };
const west = { lat: 31.2, lng: 29.91 };

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

const taskAt = async (externalRef: string, point: { lat: number; lng: number } | null, o: Partial<OrderInput> = {}) => {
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
    customer: { name: `Guest ${externalRef}`, phone: `0100 000 ${externalRef.replace(/\D/g, "").padStart(4, "0")}` },
    address: { text: `${externalRef} street`, lat: point?.lat ?? null, lng: point?.lng ?? null },
    items: [{ name: "Filetto", quantity: 1, unitPrice: 20000 }],
    ...o,
  };
  const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, input, pos);
  return (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!;
};

const addDriver = async (name: string, at: { lat: number; lng: number } | null) => {
  const staffId = newId("staff");
  await dbHandle.db.insert(schema.coreStaff).values({ id: staffId, organizationId: accounts.orgId, name });
  const id = (await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", { staffId, homeBranchId: seed.branchA.id })).id;
  await dispatcher("POST", `/dispatch/drivers/${id}/shifts`, { branchId: seed.branchA.id });
  if (at) await dispatcher("POST", `/dispatch/drivers/${id}/locations`, { points: [{ ...at, recordedAt: new Date().toISOString() }] });
  drivers[name] = id;
  return id;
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
  const locationId = newId("location");
  await dbHandle.db.insert(schema.coreLocations).values({ id: locationId, organizationId: accounts.orgId, nameEn: "Roushdy", nameAr: "رشدي", ...branch });
  await dbHandle.db.insert(schema.coreBranchLocations).values({ branchId: seed.branchA.id, locationId });
});
afterAll(() => dbHandle.close());

type Recommendation = { candidates: { driverId: string; name: string; recommended: boolean; runId: string | null; taskIds: string[]; positives: { code: string }[] }[]; excluded: { driverId: string; name: string; reason: string }[] };

describe("Dispatch recommendations", () => {
  it("rank on-shift drivers with fresh GPS for an order and leave out the rest with a reason", async () => {
    await addDriver("Ahmed", branch);
    await addDriver("Karim", west);
    await addDriver("Samy", null);
    const t = await taskAt("A-1", east1);
    onRun = t.id;
    const rec = await dispatcher<Recommendation>("GET", `/dispatch/tasks/${t.id}/recommendations`);
    expect(rec.candidates.map((c) => c.name)).toEqual(["Ahmed", "Karim"]);
    expect(rec.candidates[0]).toMatchObject({ recommended: true, runId: null, taskIds: [t.id] });
    expect(rec.excluded).toEqual([expect.objectContaining({ name: "Samy", reason: "gps_stale" })]);

    // Accepting is creating the run with the recommended driver and order.
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId: rec.candidates[0]!.driverId, taskIds: rec.candidates[0]!.taskIds });
    expect(await status(dispatcher("GET", `/dispatch/tasks/${t.id}/recommendations`))).toBe(409);
    // A second order the same way joins Ahmed's run, in the order that drops the nearer customer first.
    const next = await taskAt("A-2", east2);
    const again = await dispatcher<Recommendation>("GET", `/dispatch/tasks/${next.id}/recommendations`);
    expect(again.candidates[0]).toMatchObject({ name: "Ahmed", runId, taskIds: [t.id, next.id] });
    expect(again.candidates[0]!.positives.map((p) => p.code)).toContain("joins_run");
  });

  it("refuse orders Crumb can't place, and people at other branches", async () => {
    const lost = await taskAt("A-3", null);
    expect(await status(dispatcher("GET", `/dispatch/tasks/${lost.id}/recommendations`))).toBe(409);
    const elsewhere = await taskAt("A-4", east1, { branchId: seed.branchB.id });
    expect(await status(dispatcher("GET", `/dispatch/tasks/${elsewhere.id}/recommendations`))).toBe(403);
    expect(await status(dispatcher("GET", `/dispatch/branches/${seed.branchB.id}/batches`))).toBe(403);
  });

  it("propose two waiting orders on one corridor as a batch, following the branch's batch settings", async () => {
    const a = await taskAt("B-1", { lat: 31.225, lng: 29.963 });
    const b = await taskAt("B-2", { lat: 31.229, lng: 29.973 });
    await taskAt("B-3", west);
    type Batches = { proposals: { taskIds: string[]; savingMinutes: number; name: string }[]; unplaced: string[] };
    const batches = await dispatcher<Batches>("GET", `/dispatch/branches/${seed.branchA.id}/batches`);
    const pair = batches.proposals.find((p) => p.taskIds.includes(a.id) && p.taskIds.includes(b.id));
    // Ahmed's run already has an order, so the pair goes to the free driver.
    expect(pair).toMatchObject({ name: "Karim" });
    expect(pair!.savingMinutes).toBeGreaterThan(0);
    expect(batches.proposals.flatMap((p) => p.taskIds)).not.toContain(onRun);
    // Orders without coordinates are listed apart rather than guessed.
    expect(batches.unplaced).toHaveLength(1);

    await accounts.owner("PUT", "/dispatch/settings", { key: "dispatch.batch_max", level: "branch", scopeId: seed.branchA.id, value: 1 });
    expect((await dispatcher<Batches>("GET", `/dispatch/branches/${seed.branchA.id}/batches`)).proposals).toEqual([]);
    await accounts.owner("PUT", "/dispatch/settings", { key: "dispatch.batch_max", level: "branch", scopeId: seed.branchA.id, clear: true });
  });

  it("recommend a stop order for a planned run that the stops route accepts as is", async () => {
    const near = await taskAt("S-1", east1);
    const far = await taskAt("S-2", east2);
    // Planned far-first on purpose.
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId: drivers.Karim, taskIds: [far.id, near.id] });
    type Sequence = { version: number; changed: boolean; current: { stopIds: string[]; drivingMinutes: number }; recommended: { stopIds: string[]; drivingMinutes: number } };
    const seq = await dispatcher<Sequence>("GET", `/dispatch/runs/${runId}/sequence`);
    expect(seq.changed).toBe(true);
    expect(seq.recommended.drivingMinutes).toBeLessThan(seq.current.drivingMinutes);
    await dispatcher("PUT", `/dispatch/runs/${runId}/stops`, { stopIds: seq.recommended.stopIds, version: seq.version });
    const after = await dispatcher<{ stops: { kind: string; deliveryTaskId: string | null }[] }>("GET", `/dispatch/runs/${runId}`);
    expect(after.stops.map((s) => s.deliveryTaskId)).toEqual([null, near.id, far.id]);
    expect((await dispatcher<Sequence>("GET", `/dispatch/runs/${runId}/sequence`)).changed).toBe(false);
  });

  it("score the dispatcher's own stop order before it's saved, and refuse one that drops off before the pickup", async () => {
    const near = await taskAt("P-1", east1);
    const far = await taskAt("P-2", east2);
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId: drivers.Karim, taskIds: [near.id, far.id] });
    const { stops } = await dispatcher<{ stops: { id: string; kind: string; deliveryTaskId: string | null }[] }>("GET", `/dispatch/runs/${runId}`);
    const pickup = stops.find((x) => x.kind === "pickup")!.id;
    const stopOf = (taskId: string) => stops.find((x) => x.deliveryTaskId === taskId)!.id;
    type Leg = { stopIds: string[]; drivingMinutes: number; tasks: Record<string, { marginMinutes: number }> };
    type Sequence = { current: Leg; recommended: Leg; proposed: Leg | null };
    expect((await dispatcher<Sequence>("GET", `/dispatch/runs/${runId}/sequence`)).proposed).toBeNull();
    const farFirst = [pickup, stopOf(far.id), stopOf(near.id)];
    const seq = await dispatcher<Sequence>("GET", `/dispatch/runs/${runId}/sequence?stopIds=${farFirst.join(",")}`);
    expect(seq.proposed!.stopIds).toEqual(farFirst);
    expect(seq.proposed!.drivingMinutes).toBeGreaterThan(seq.recommended.drivingMinutes);
    // Going far first leaves the near customer waiting longer.
    expect(seq.proposed!.tasks[near.id]!.marginMinutes).toBeLessThan(seq.current.tasks[near.id]!.marginMinutes);
    expect(await status(dispatcher("GET", `/dispatch/runs/${runId}/sequence?stopIds=${[stopOf(near.id), pickup, stopOf(far.id)].join(",")}`))).toBe(409);
    expect(await status(dispatcher("GET", `/dispatch/runs/${runId}/sequence?stopIds=${pickup}`))).toBe(400);
  });
});
