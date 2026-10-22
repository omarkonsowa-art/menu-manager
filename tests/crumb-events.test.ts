import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import type { MenuSnapshot } from "@menu/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Core step 3: each branch publication writes MENU_PUBLISHED, PRICE_CHANGED and AVAILABILITY_CHANGED to core.events. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let store: ReturnType<typeof memoryStore>;
let owner: ApiCall;
let orgId: string;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;

beforeAll(async () => {
  dbHandle = await createLocalDb();
  store = memoryStore();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  orgId = accounts.orgId;
  seed = await seedSeekhMashwy(owner, xlsx);
});
afterAll(() => dbHandle.close());

const eventsOf = (branchId: string) => dbHandle.db.select().from(schema.coreEvents).where(eq(schema.coreEvents.branchId, branchId));

describe("Crumb event log", () => {
  it("records publishes, price changes and availability changes of a branch", async () => {
    const branchId = seed.branchA.id;
    await owner("POST", `/branches/${branchId}/publish`);
    const first = await eventsOf(branchId);
    expect(first.some((e) => e.type === "MENU_PUBLISHED")).toBe(true);
    expect(first.every((e) => e.organizationId === orgId && e.source === "menu" && e.brandId === seed.brandId)).toBe(true);

    const live = store.liveSnapshot(branchId) as MenuSnapshot;
    const [priced, other] = Object.values(live.products).filter((p) => p.displayPrice !== null && !p.priceIsFrom && p.availability === "available");
    await owner("PUT", `/branches/${branchId}/products/${priced!.id}`, { priceOverride: priced!.displayPrice! + 500 });
    await owner("PUT", `/branches/${branchId}/products/${other!.id}`, { availability: "sold_out" });
    await owner("POST", `/branches/${branchId}/publish`);

    const all = await eventsOf(branchId);
    const fresh = all.filter((e) => !first.some((f) => f.id === e.id));
    // Sold out goes live at once as its own availability release; the price waits for the full publish.
    expect(fresh.filter((e) => e.type === "MENU_PUBLISHED").map((e) => (e.metadata as { kind: string }).kind).sort()).toEqual(["availability", "full"]);
    expect(fresh.filter((e) => e.type === "PRICE_CHANGED")).toEqual([
      expect.objectContaining({ entityId: priced!.id, before: { price: priced!.displayPrice }, after: { price: priced!.displayPrice! + 500 }, actorKind: "user" }),
    ]);
    expect(fresh.filter((e) => e.type === "AVAILABILITY_CHANGED")).toEqual([
      expect.objectContaining({ entityId: other!.id, before: { availability: "available" }, after: { availability: "sold_out" } }),
    ]);
    expect(fresh.every((e) => e.relayedAt === null)).toBe(true);
  });

  it("records nothing when a publish changes nothing", async () => {
    const before = (await eventsOf(seed.branchA.id)).length;
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    expect(await eventsOf(seed.branchA.id)).toHaveLength(before);
  });

  it("keeps other branches' events apart", async () => {
    const rows = await dbHandle.db.select().from(schema.coreEvents).where(and(eq(schema.coreEvents.branchId, seed.branchB.id), eq(schema.coreEvents.type, "PRICE_CHANGED")));
    expect(rows).toHaveLength(0);
  });
});
