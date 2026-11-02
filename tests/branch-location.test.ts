import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { straightLineMaps, type MapsProvider } from "@crumb/dispatch";
import { createLocalDb } from "@menu/db/local";
import { schema } from "@menu/db";
import { createApi } from "../apps/api/src/app";
import { branchPoints } from "../apps/api/src/dispatch-recommend";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** A branch's address and pickup pin (Core locations), set from the Branches page and read by Dispatch. */
const roushdy = { lat: 31.2286, lng: 29.9617 };

describe("branch location", () => {
  const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
  let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
  let api: ReturnType<typeof createApi>;
  let mailer: MemoryMailer;
  let accounts: Awaited<ReturnType<typeof seedAccounts>>;
  let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
  const searched: string[] = [];
  const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

  beforeAll(async () => {
    dbHandle = await createLocalDb();
    mailer = new MemoryMailer();
    const provider: MapsProvider = {
      ...straightLineMaps,
      name: "mapbox",
      geocode: async (address) => (searched.push(address), address === "nowhere" ? null : { ...roushdy, address: "Roushdy, Alexandria" }),
    };
    api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", maps: { provider, browserKey: "pk.test" } });
    accounts = await seedAccounts(api, dbHandle.db, mailer);
    seed = await seedSeekhMashwy(accounts.owner, xlsx);
  });
  afterAll(() => dbHandle.close());

  const invite = async (email: string, roleKey: string): Promise<ApiCall> => {
    const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
    await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roles.find((r) => r.starterKey === roleKey)!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
    return client(api, await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD));
  };

  it("starts unpinned, then a save creates the Core location Dispatch reads", async () => {
    const path = `/branches/${seed.branchA.id}/location`;
    expect(await accounts.owner("GET", path)).toEqual({ address: null, lat: null, lng: null, sharedWith: 0, mapKey: "pk.test" });
    expect((await branchPoints(dbHandle.db, [seed.branchA.id])).has(seed.branchA.id)).toBe(false);

    expect(await accounts.owner("PUT", path, { address: " 14 Syria St ", ...roushdy })).toEqual({ address: "14 Syria St", ...roushdy, sharedWith: 0 });
    expect((await branchPoints(dbHandle.db, [seed.branchA.id])).get(seed.branchA.id)).toEqual(roushdy);

    // Moving the pin updates the same location instead of adding another.
    await accounts.owner("PUT", path, { address: null, lat: 31.2, lng: 29.9 });
    expect(await accounts.owner("GET", path)).toMatchObject({ address: null, lat: 31.2, lng: 29.9 });
    expect(await dbHandle.db.select().from(schema.coreLocations)).toHaveLength(1);
  });

  it("rejects points off the map", async () => {
    const path = `/branches/${seed.branchA.id}/location`;
    expect(await status(accounts.owner("PUT", path, { lat: 200, lng: 0 }))).toBe(400);
    expect(await status(accounts.owner("PUT", path, { address: "x" }))).toBe(400);
    expect(await status(accounts.owner("PUT", path, { lat: "abc", lng: 1 }))).toBe(400);
    // Strings and empty values are not coordinates, even when Number() would turn them into 0.
    expect(await status(accounts.owner("PUT", path, { lat: "", lng: "" }))).toBe(400);
    expect(await status(accounts.owner("PUT", path, { lat: "31.2", lng: 29.9 }))).toBe(400);
  });

  it("searches addresses through the maps provider", async () => {
    const path = `/branches/${seed.branchA.id}/location/search`;
    expect(await accounts.owner("POST", path, { address: "Roushdy" })).toEqual({ result: { ...roushdy, address: "Roushdy, Alexandria" } });
    expect(await accounts.owner("POST", path, { address: "nowhere" })).toEqual({ result: null });
    expect(await status(accounts.owner("POST", path, { address: " " }))).toBe(400);
    expect(searched).toEqual(["Roushdy", "nowhere"]);
  });

  it("needs branch management rights", async () => {
    const waiter = await invite("location-staff@local.test", "staff");
    expect(await status(waiter("GET", `/branches/${seed.branchA.id}/location`))).toBe(403);
    expect(await status(waiter("PUT", `/branches/${seed.branchA.id}/location`, roushdy))).toBe(403);
  });
});
