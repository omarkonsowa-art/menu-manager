import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * A multi-branch publish confirmation that went out of date (audit retest P2 #4): the person opened
 * the confirmation, then a draft was cleared or published in another tab. The server publishes only
 * the drafts the confirmation showed; otherwise nothing goes out and it names the branches that changed.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let owner: ApiCall;
let token: string;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;

type Pending = { changes: unknown[]; changeHash: string; livePublicationId: string | null };
const pending = (branchId: string) => owner<Pending>("GET", `/branches/${branchId}/changes`);
/** What the confirmation shows for these branches, as the page sends it back. */
const shown = async (ids: string[]) => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await pending(id)] as const)).then((all) => all.map(([id, p]) => [id, { changeHash: p.changeHash, livePublicationId: p.livePublicationId }])));
const publishAll = (body: unknown) =>
  api.request(`/api/brands/${seed.brandId}/publish`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
const liveOf = async (branchId: string) => (await dbHandle.db.select({ pub: schema.branches.livePublicationId }).from(schema.branches).where(eq(schema.branches.id, branchId)))[0]!.pub;

const editBoth = async (bump: number) => {
  for (const b of [seed.branchA, seed.branchB]) {
    const products = await owner<{ id: string; price: number | null; optionGroups: unknown[] }[]>("GET", `/branches/${b.id}/products`);
    const dish = products.find((p) => p.price != null && !p.optionGroups.length)!;
    await owner("PUT", `/branches/${b.id}/products/${dish.id}`, { priceOverride: dish.price! + bump });
  }
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  token = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("an out-of-date multi-branch publish confirmation", () => {
  const ids = () => [seed.branchA.id, seed.branchB.id];

  it("publishes nothing when a draft was cleared after the confirmation opened, and names that branch", async () => {
    await editBoth(300);
    const expect_ = await shown(ids());
    const [a0, b0] = [await liveOf(seed.branchA.id), await liveOf(seed.branchB.id)];
    // Another tab throws away Branch B's draft.
    await owner("POST", `/branches/${seed.branchB.id}/discard`);
    const res = await publishAll({ branchIds: ids(), expect: expect_ });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; changed: { branchId: string; name: string }[] };
    expect(body.changed.map((x) => x.branchId)).toEqual([seed.branchB.id]);
    expect(body.changed[0]!.name).toContain("Test Branch B");
    expect(body.error).toContain("Nothing was published");
    // Branch A didn't go out on its own either, and its draft still waits.
    expect(await liveOf(seed.branchA.id)).toBe(a0);
    expect(await liveOf(seed.branchB.id)).toBe(b0);
    expect((await pending(seed.branchA.id)).changes.length).toBeGreaterThan(0);
  });

  it("publishes once the refreshed confirmation is confirmed", async () => {
    const a0 = await liveOf(seed.branchA.id);
    // The page reloads: Branch B has nothing to publish now, so only Branch A is left selected.
    expect((await pending(seed.branchB.id)).changes).toEqual([]);
    const res = await publishAll({ branchIds: [seed.branchA.id], expect: await shown([seed.branchA.id]) });
    expect(res.status).toBe(200);
    expect(await liveOf(seed.branchA.id)).not.toBe(a0);
  });

  it("also catches a draft edited, or a branch published, from another tab", async () => {
    await editBoth(40);
    let expect_ = await shown(ids());
    await editBoth(5);
    let res = await publishAll({ branchIds: ids(), expect: expect_ });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { changed: { branchId: string }[] }).changed.map((x) => x.branchId).sort()).toEqual(ids().sort());

    expect_ = await shown(ids());
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    res = await publishAll({ branchIds: ids(), expect: expect_ });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { changed: { branchId: string }[] }).changed.map((x) => x.branchId)).toEqual([seed.branchA.id]);
  });

  it("still publishes without an expectation (scripts and older pages)", async () => {
    const res = await publishAll({ branchIds: ids() });
    expect(res.status).toBe(200);
  });
});
