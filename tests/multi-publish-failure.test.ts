import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { keys } from "@menu/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Publishing several branches together is all or nothing, also when publishing itself fails part way
 * (audit P2 #5): a storage or database error on the second branch puts the first back to what guests
 * saw, tells nobody it went live, names the failed branch, and a retry publishes both.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let owner: ApiCall;
let token: string;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let mailer: MemoryMailer;
const base = memoryStore();
/** Snapshot writes for this branch fail while set: R2 down for that write. */
let failFor: string | null = null;
/** Fails once, right after the guest pointer moved: the write that follows (the database) is what broke. */
let failAfterPointer: string | null = null;
const store = {
  ...base,
  r2: { ...base.r2, put: async (k: string, v: string | Uint8Array, o?: { httpMetadata?: { contentType?: string } }) => {
    if (failFor && k.startsWith(keys.snapshot(failFor, "").replace(/\.json$/, ""))) throw new Error("R2 is unavailable");
    return base.r2.put(k, v as string, o);
  } },
  kv: { ...base.kv, put: async (k: string, v: string) => {
    await base.kv.put(k, v);
    if (failAfterPointer && k === keys.live(failAfterPointer)) {
      failAfterPointer = null;
      throw new Error("connection reset");
    }
  } },
};

const raw = async (path: string, body: unknown) =>
  api.request(`/api${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });

const live = async (branchId: string) => {
  const [b] = await dbHandle.db.select({ pub: schema.branches.livePublicationId }).from(schema.branches).where(eq(schema.branches.id, branchId));
  return { db: b!.pub, kv: await base.kv.get(keys.live(branchId)), guest: base.liveSnapshot(branchId)?.publicationId ?? null };
};

const editBoth = async (bump: number) => {
  for (const b of [seed.branchA, seed.branchB]) {
    const products = await owner<{ id: string; price: number | null; optionGroups: unknown[] }[]>("GET", `/branches/${b.id}/products`);
    const dish = products.find((p) => p.price != null && !p.optionGroups.length)!;
    await owner("PUT", `/branches/${b.id}/products/${dish.id}`, { priceOverride: dish.price! + bump });
  }
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  token = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("publishing several branches when one fails part way", () => {
  it("puts the branches that went out back, and names the one that failed", async () => {
    await editBoth(500);
    const [a0, b0] = [await live(seed.branchA.id), await live(seed.branchB.id)];
    failFor = seed.branchB.id;
    const res = await raw(`/brands/${seed.brandId}/publish`, { branchIds: [seed.branchA.id, seed.branchB.id] });
    failFor = null;
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string; failed: { branchId: string; name: string }; reverted: string[] };
    expect(body.failed.branchId).toBe(seed.branchB.id);
    expect(body.error).toContain("nothing was published");
    expect(body.reverted).toEqual([expect.stringContaining("Test Branch A")]);
    // Every selected branch shows guests exactly what it did before, in the database, KV and the menu.
    expect(await live(seed.branchA.id)).toEqual(a0);
    expect(await live(seed.branchB.id)).toEqual(b0);
    // The drafts are still waiting.
    expect((await owner<{ changes: unknown[] }>("GET", `/branches/${seed.branchA.id}/changes`)).changes.length).toBeGreaterThan(0);
  });

  it("also puts back a branch that failed after its guest pointer moved", async () => {
    const [a0, b0] = [await live(seed.branchA.id), await live(seed.branchB.id)];
    failAfterPointer = seed.branchB.id;
    const res = await raw(`/brands/${seed.brandId}/publish`, { branchIds: [seed.branchA.id, seed.branchB.id] });
    failAfterPointer = null;
    expect(res.status).toBe(500);
    expect(await live(seed.branchA.id)).toEqual(a0);
    expect(await live(seed.branchB.id)).toEqual(b0);
  });

  it("names a branch it couldn't put back when the outage hits that too", async () => {
    let down = true;
    const put = store.kv.put;
    store.kv.put = async (k: string, v: string) => {
      if (down && k === keys.live(seed.branchB.id)) throw new Error("KV is unavailable");
      return put(k, v);
    };
    try {
      const res = await raw(`/brands/${seed.brandId}/publish`, { branchIds: [seed.branchA.id, seed.branchB.id] });
      expect(res.status).toBe(500);
      const body = (await res.json()) as { error: string; stuck: string[] };
      expect(body.stuck).toEqual([expect.stringContaining("Test Branch B")]);
      expect(body.error).toContain("couldn't be put back");
    } finally {
      down = false;
      store.kv.put = put;
    }
  });

  it("publishes both on retry", async () => {
    const [a0, b0] = [await live(seed.branchA.id), await live(seed.branchB.id)];
    const r = await owner<{ results: { branchId: string; unchanged: boolean; publicationId: string }[] }>("POST", `/brands/${seed.brandId}/publish`, { branchIds: [seed.branchA.id, seed.branchB.id] });
    expect(r.results.map((x) => x.unchanged)).toEqual([false, false]);
    const [a1, b1] = [await live(seed.branchA.id), await live(seed.branchB.id)];
    expect(a1.guest).not.toBe(a0.guest);
    expect(b1.guest).not.toBe(b0.guest);
    expect(a1.db).toBe(a1.guest);
    expect(b1.db).toBe(b1.guest);
  });
});

describe("the staging failure switch", () => {
  let testApi: ReturnType<typeof createApi>;
  const rawTest = async (path: string, body: unknown, on = testApi) =>
    on.request(`/api${path}`, { method: path.endsWith("failure-test") ? "GET" : "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, ...(path.endsWith("failure-test") ? {} : { body: JSON.stringify(body) }) });

  beforeAll(() => {
    testApi = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", publishFailureTest: true });
  });

  it("is only offered where it is switched on", async () => {
    expect(await (await rawTest("/publish/failure-test", null)).json()).toEqual({ available: true });
    expect(await (await rawTest("/publish/failure-test", null, api)).json()).toEqual({ available: false });
  });

  it("puts every branch back, the last one too, after it went live and then failed", async () => {
    await editBoth(70);
    const [a0, b0] = [await live(seed.branchA.id), await live(seed.branchB.id)];
    const sent = mailer.sent.length;
    const res = await rawTest(`/brands/${seed.brandId}/publish`, { branchIds: [seed.branchA.id, seed.branchB.id], failureTest: true });
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string; failed: { branchId: string; message: string }; reverted: string[]; stuck: string[] };
    expect(body.failed.branchId).toBe(seed.branchB.id);
    expect(body.failed.message).toContain("on purpose");
    expect(body.reverted).toEqual([expect.stringContaining("Test Branch A")]);
    expect(body.stuck).toEqual([]);
    expect((body as unknown as { revertedIds: string[] }).revertedIds).toEqual([seed.branchA.id]);
    // Database, KV pointer and the guest menu all show what they did before, for both branches.
    expect(await live(seed.branchA.id)).toEqual(a0);
    expect(await live(seed.branchB.id)).toEqual(b0);
    // Nobody was told a branch went live, and both drafts still wait.
    expect(mailer.sent.length).toBe(sent);
    for (const b of [seed.branchA, seed.branchB]) expect((await owner<{ changes: unknown[] }>("GET", `/branches/${b.id}/changes`)).changes.length).toBeGreaterThan(0);
    // Each branch's activity log records the putting back.
    const reverts = await dbHandle.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "publish.reverted"));
    expect(new Set(reverts.filter((r) => (r.after as { failedBranchId?: string })?.failedBranchId === seed.branchB.id).map((r) => r.entityId))).toEqual(new Set([seed.branchA.id, seed.branchB.id]));
  });

  it("ignores the switch where it is off, and the retry publishes both", async () => {
    const [a0, b0] = [await live(seed.branchA.id), await live(seed.branchB.id)];
    const res = await raw(`/brands/${seed.brandId}/publish`, { branchIds: [seed.branchA.id, seed.branchB.id], failureTest: true });
    expect(res.status).toBe(200);
    const [a1, b1] = [await live(seed.branchA.id), await live(seed.branchB.id)];
    expect(a1.guest).not.toBe(a0.guest);
    expect(b1.guest).not.toBe(b0.guest);
  });
});

describe("the staging failure switch's guard", () => {
  it("stays off on production's address whatever the flag says", async () => {
    const { stagingFlagOn } = await import("../apps/api/src/dispatch-test-data");
    expect(stagingFlagOn("on", "https://admin-test.crumblabs.app")).toBe(true);
    expect(stagingFlagOn("on", "https://admin.crumblabs.app")).toBe(false);
    expect(stagingFlagOn(undefined, "https://admin-test.crumblabs.app")).toBe(false);
  });
});
