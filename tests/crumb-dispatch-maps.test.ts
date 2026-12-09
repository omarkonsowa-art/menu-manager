import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { estimateTravel, haversineMeters, straightLineMaps, withFallback, type MapsProvider } from "@crumb/dispatch";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { mapboxMaps } from "../apps/api/src/dispatch-mapbox";
import { googleMaps, mapsFromEnv } from "../apps/api/src/dispatch-maps";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Crumb Dispatch maps: straight-line estimates, the Google provider, fallback, and the console routes. */
const roushdy = { lat: 31.2286, lng: 29.9617 };
const smouha = { lat: 31.2156, lng: 29.9425 };

type Call = { url: string; init?: RequestInit };
const fakeFetch = (answer: (call: Call) => unknown, status = 200) => {
  const calls: Call[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(answer({ url, init })), { status });
  }) as unknown as typeof fetch;
  return { calls, impl };
};

describe("straight-line estimates", () => {
  it("measure the great circle and turn it into road time per vehicle", () => {
    const m = haversineMeters(roushdy, smouha);
    expect(m).toBeGreaterThan(2_000);
    expect(m).toBeLessThan(2_600);
    const bike = estimateTravel(roushdy, smouha, "motorbike");
    expect(bike.source).toBe("estimate");
    expect(estimateTravel(roushdy, smouha, "on_foot").seconds).toBeGreaterThan(bike.seconds);
  });

  it("sum route legs in the order given", async () => {
    const r = await straightLineMaps.route([roushdy, smouha, roushdy], "car");
    expect(r!.legs).toHaveLength(2);
    expect(r!.seconds).toBe(r!.legs[0]!.seconds + r!.legs[1]!.seconds);
    expect(await straightLineMaps.route([roushdy], "car")).toBeNull();
  });
});

describe("Google provider", () => {
  it("asks the route matrix with traffic and reads seconds and meters", async () => {
    const f = fakeFetch(() => [
      { originIndex: 0, destinationIndex: 0, duration: "412s", distanceMeters: 2900, condition: "ROUTE_EXISTS" },
      { originIndex: 0, destinationIndex: 1, condition: "ROUTE_NOT_FOUND" },
    ]);
    const times = await googleMaps("k", f.impl).travelMatrix([roushdy], [smouha, roushdy], "motorbike");
    expect(times).toEqual([[{ seconds: 412, meters: 2900, source: "traffic" }, null]]);
    const sent = JSON.parse(f.calls[0]!.init!.body as string);
    expect(f.calls[0]!.url).toContain("computeRouteMatrix");
    expect((f.calls[0]!.init!.headers as Record<string, string>)["x-goog-api-key"]).toBe("k");
    expect(sent.routingPreference).toBe("TRAFFIC_AWARE");
    expect(sent.origins[0].waypoint.location.latLng).toEqual({ latitude: roushdy.lat, longitude: roushdy.lng });
  });

  it("leaves out live traffic when asked, which Google bills at its lower rate", async () => {
    const f = fakeFetch(() => [{ originIndex: 0, destinationIndex: 0, duration: "600s", distanceMeters: 3000, condition: "ROUTE_EXISTS" }]);
    const times = await googleMaps("k", f.impl).travelMatrix([roushdy], [smouha], "motorbike", { traffic: false });
    expect(times).toEqual([[{ seconds: 600, meters: 3000, source: "road" }]]);
    expect(JSON.parse(f.calls[0]!.init!.body as string).routingPreference).toBeUndefined();
  });

  it("never lets Google reorder a run's stops", async () => {
    const f = fakeFetch(() => ({ routes: [{ duration: "900s", distanceMeters: 5000, polyline: { encodedPolyline: "abc" }, legs: [{ duration: "400s", distanceMeters: 2000 }, { duration: "500s", distanceMeters: 3000 }] }] }));
    const r = await googleMaps("k", f.impl).route([roushdy, smouha, roushdy], "car");
    expect(r).toEqual({ seconds: 900, meters: 5000, source: "traffic", polyline: "abc", legs: [{ seconds: 400, meters: 2000 }, { seconds: 500, meters: 3000 }] });
    const sent = JSON.parse(f.calls[0]!.init!.body as string);
    expect(sent.optimizeWaypointOrder).toBe(false);
    expect(sent.intermediates).toHaveLength(1);
  });

  it("geocodes addresses and treats no match as null", async () => {
    const hit = fakeFetch(() => ({ status: "OK", results: [{ formatted_address: "Roushdy, Alexandria", geometry: { location: roushdy } }] }));
    expect(await googleMaps("k", hit.impl).geocode("Roushdy", { region: "eg" })).toEqual({ ...roushdy, address: "Roushdy, Alexandria" });
    expect(hit.calls[0]!.url).toContain("region=eg");
    const none = fakeFetch(() => ({ status: "ZERO_RESULTS", results: [] }));
    expect(await googleMaps("k", none.impl).geocode("nowhere")).toBeNull();
  });

  it("falls back to estimates when Google fails or has no answer, so dispatch keeps moving", async () => {
    const errors: unknown[] = [];
    const down = withFallback(googleMaps("k", fakeFetch(() => ({}), 503).impl), (e) => errors.push(e));
    const t = (await down.travelMatrix([roushdy], [smouha], "motorbike"))[0]?.[0];
    expect(t!.source).toBe("estimate");
    expect((await down.route([roushdy, smouha], "car"))!.source).toBe("estimate");
    expect(errors).toHaveLength(2);

    const partial: MapsProvider = { ...straightLineMaps, name: "google", travelMatrix: async () => [[null]] };
    expect((await withFallback(partial).travelMatrix([roushdy], [smouha], "car"))[0]![0]!.source).toBe("estimate");
  });

  it("use Mapbox for travel and addresses, with Google swappable for addresses", async () => {
    expect(mapsFromEnv({}).provider.name).toBe("estimate");
    expect(mapsFromEnv({}).browserKey).toBeNull();
    const answer = ({ url }: Call) =>
      url.includes("geocode/v6") ? { type: "FeatureCollection", features: [{ geometry: { coordinates: [roushdy.lng, roushdy.lat] }, properties: { full_address: "Roushdy, Alexandria" } }] }
      : url.includes("mapbox") ? { code: "Ok", durations: [[300]], distances: [[2500]] }
      : { status: "OK", results: [{ formatted_address: "Roushdy", geometry: { location: roushdy } }] };
    const f = fakeFetch(answer);
    const on = mapsFromEnv({ MAPBOX_TOKEN: "mb", MAPBOX_PUBLIC_TOKEN: "pk.b", GOOGLE_MAPS_API_KEY: "g" }, f.impl);
    expect(on.provider.name).toBe("mapbox");
    expect(on.browserKey).toBe("pk.b");
    expect((await on.provider.travelMatrix([roushdy], [smouha], "car", { traffic: false }))[0]![0]!.source).toBe("road");
    expect(await on.provider.geocode("Roushdy")).toEqual({ ...roushdy, address: "Roushdy, Alexandria" });
    expect(f.calls.map((c) => new URL(c.url).host)).toEqual(["api.mapbox.com", "api.mapbox.com"]);

    // MAPS_GEOCODER=google switches only address search back to Google.
    const g = fakeFetch(answer);
    const swapped = mapsFromEnv({ MAPBOX_TOKEN: "mb", GOOGLE_MAPS_API_KEY: "g", MAPS_GEOCODER: "google" }, g.impl);
    expect(await swapped.provider.geocode("Roushdy")).toMatchObject(roushdy);
    expect(new URL(g.calls[0]!.url).host).toBe("maps.googleapis.com");
    // Google alone geocodes but never answers travel times.
    expect(mapsFromEnv({ GOOGLE_MAPS_API_KEY: "g" }).provider.name).toBe("estimate");
  });
});

describe("Dispatch map routes", () => {
  const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
  let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
  let api: ReturnType<typeof createApi>;
  let mailer: MemoryMailer;
  let accounts: Awaited<ReturnType<typeof seedAccounts>>;
  let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
  const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

  beforeAll(async () => {
    dbHandle = await createLocalDb();
    mailer = new MemoryMailer();
    api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
    accounts = await seedAccounts(api, dbHandle.db, mailer);
    seed = await seedSeekhMashwy(accounts.owner, xlsx);
  });
  afterAll(() => dbHandle.close());

  const invite = async (email: string, roleKey: string): Promise<ApiCall> => {
    const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
    await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roles.find((r) => r.starterKey === roleKey)!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
    return client(api, await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD));
  };

  it("are off without Dispatch, and answer estimates without a maps key", async () => {
    const base = `/dispatch/branches/${seed.branchA.id}`;
    expect(await status(accounts.owner("GET", `${base}/map`))).toBe(404);
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
    const dispatcher = await invite("maps-dispatcher@local.test", "dispatcher");

    expect(await dispatcher("GET", `${base}/map`)).toMatchObject({ provider: "estimate", browserKey: null });
    const { times } = await dispatcher<{ times: { source: string; seconds: number }[][] }>("POST", `${base}/travel-times`, { origins: [roushdy], destinations: [smouha, roushdy] });
    expect(times[0]![0]!.source).toBe("estimate");
    expect(times[0]![1]!.seconds).toBe(0);
    expect(await dispatcher("POST", `${base}/geocode`, { address: "Roushdy" })).toEqual({ result: null });

    expect(await status(dispatcher("POST", `${base}/travel-times`, { origins: [{ lat: 200, lng: 0 }], destinations: [smouha] }))).toBe(400);
    const many = Array.from({ length: 11 }, () => roushdy);
    expect(await status(dispatcher("POST", `${base}/travel-times`, { origins: many, destinations: many }))).toBe(400);
    expect(await status(dispatcher("POST", `${base}/travel-times`, { origins: [roushdy], destinations: [smouha], vehicle: "rocket" }))).toBe(400);
  });

  it("need dispatch rights on the branch", async () => {
    const waiter = await invite("maps-waiter@local.test", "branch_manager");
    const other = `/dispatch/branches/${seed.branchB.id}`;
    expect(await status(waiter("GET", `${other}/map`))).toBe(403);
  });

  it("let staff who take phone orders pin an address, and start the map at the branch", async () => {
    const base = `/dispatch/branches/${seed.branchA.id}`;
    await accounts.owner("PUT", `/branches/${seed.branchA.id}/location`, { address: "Roushdy", lat: roushdy.lat, lng: roushdy.lng });
    const role = await accounts.owner<{ id: string }>("POST", "/team/roles", { name: "Phone orders", capabilities: ["orders.take"] });
    await accounts.owner("POST", "/team/members", { email: "maps-taker@local.test", name: "taker", grants: [{ roleId: role.id, scopeType: "branch", scopeId: seed.branchA.id }] });
    const taker = client(api, await acceptInvite(api, tokenFromEmail(mailer, "maps-taker@local.test", "invite"), LOCAL_PASSWORD));

    expect(await taker("GET", `${base}/map`)).toEqual({ provider: "estimate", browserKey: null, branch: roushdy });
    expect(await taker("POST", `${base}/geocode`, { address: "Roushdy" })).toEqual({ result: null });
    // Travel times stay with dispatchers, and other branches stay closed.
    expect(await status(taker("POST", `${base}/travel-times`, { origins: [roushdy], destinations: [smouha] }))).toBe(403);
    expect(await status(taker("GET", `/dispatch/branches/${seed.branchB.id}/map`))).toBe(403);
    expect(await status(taker("POST", `/dispatch/branches/${seed.branchB.id}/geocode`, { address: "Roushdy" }))).toBe(403);
  });
});

describe("Mapbox provider", () => {
  it("asks the Matrix API from one origin, lng first, and reads seconds and meters", async () => {
    const f = fakeFetch(() => ({ code: "Ok", durations: [[412.4, null]], distances: [[2900.2, null]] }));
    const times = await mapboxMaps("mb", f.impl).travelMatrix([roushdy], [smouha, roushdy], "motorbike", { traffic: false });
    expect(times).toEqual([[{ seconds: 412, meters: 2900, source: "road" }, null]]);
    const url = new URL(f.calls[0]!.url);
    expect(url.pathname).toBe(`/directions-matrix/v1/mapbox/driving/${roushdy.lng.toFixed(6)},${roushdy.lat.toFixed(6)};${smouha.lng.toFixed(6)},${smouha.lat.toFixed(6)};${roushdy.lng.toFixed(6)},${roushdy.lat.toFixed(6)}`);
    expect(url.searchParams.get("sources")).toBe("0");
    expect(url.searchParams.get("destinations")).toBe("1;2");
    expect(url.searchParams.get("access_token")).toBe("mb");
  });

  it("splits big matrices under the coordinate caps: 24 per call without traffic, 9 with", async () => {
    const many = Array.from({ length: 30 }, () => smouha);
    const road = fakeFetch(({ url }) => ({ code: "Ok", durations: [new URL(url).searchParams.get("destinations")!.split(";").map(() => 60)] }));
    const r = await mapboxMaps("mb", road.impl).travelMatrix([roushdy], many, "car", { traffic: false });
    expect(road.calls).toHaveLength(2);
    expect(r[0]!.every((t) => t?.seconds === 60)).toBe(true);
    const live = fakeFetch(({ url }) => ({ code: "Ok", durations: [new URL(url).searchParams.get("destinations")!.split(";").map(() => 90)] }));
    const t = await mapboxMaps("mb", live.impl).travelMatrix([roushdy], many, "car");
    expect(live.calls).toHaveLength(4);
    expect(new URL(live.calls[0]!.url).pathname).toContain("/driving-traffic/");
    expect(t[0]![29]).toEqual({ seconds: 90, meters: 0, source: "traffic" });
  });

  it("routes through the stops in the order given", async () => {
    const f = fakeFetch(() => ({ code: "Ok", routes: [{ duration: 900, distance: 5000, geometry: "abc", legs: [{ duration: 400, distance: 2000 }, { duration: 500, distance: 3000 }] }] }));
    const r = await mapboxMaps("mb", f.impl).route([roushdy, smouha, roushdy], "bicycle");
    expect(r).toEqual({ seconds: 900, meters: 5000, source: "road", polyline: "abc", legs: [{ seconds: 400, meters: 2000 }, { seconds: 500, meters: 3000 }] });
    expect(new URL(f.calls[0]!.url).pathname).toContain("/directions/v5/mapbox/cycling/");
  });

  it("never puts the token in an error, and falls back to estimates", async () => {
    const down = mapboxMaps("secret-token", fakeFetch(() => ({ message: "Not Authorized" }), 401).impl);
    await expect(down.travelMatrix([roushdy], [smouha], "car")).rejects.toThrow(/^Mapbox answered 401$/);
    const t = (await withFallback(down).travelMatrix([roushdy], [smouha], "car"))[0]?.[0];
    expect(t!.source).toBe("estimate");
  });

  it("geocodes with permanent results, filtered by country, and treats no match as null", async () => {
    const f = fakeFetch(() => ({ type: "FeatureCollection", features: [{ geometry: { coordinates: [smouha.lng, smouha.lat] }, properties: { full_address: "Smouha, Alexandria, Egypt" } }] }));
    expect(await mapboxMaps("mb", f.impl).geocode("Smouha", { region: "eg", language: "ar" })).toEqual({ ...smouha, address: "Smouha, Alexandria, Egypt" });
    const url = new URL(f.calls[0]!.url);
    expect(url.pathname).toBe("/search/geocode/v6/forward");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ q: "Smouha", limit: "1", permanent: "true", country: "eg", language: "ar" });
    const none = fakeFetch(() => ({ type: "FeatureCollection", features: [] }));
    expect(await mapboxMaps("mb", none.impl).geocode("nowhere")).toBeNull();
    await expect(mapboxMaps("secret", fakeFetch(() => ({ message: "Forbidden" }), 403).impl).geocode("x")).rejects.toThrow(/^Mapbox Geocoding answered 403$/);
  });
});
