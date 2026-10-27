import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { kitSwatches, readBrandKit, type BrandKit } from "@menu/core";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** The brand kit (Branding page): palettes and fonts kept per brand for Menu Design to pick from. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let owner: ApiCall;
let ownerToken: string;
let branchToken: string;

const raw = async (token: string, method: string, path: string, body?: unknown) => {
  const res = await api.request(`/api${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, any>,
  };
};

const KIT: BrandKit = {
  palettes: [
    {
      id: "core",
      name: " Core colours ",
      colors: [
        { name: "Charcoal", hex: "#211c18" },
        { name: "Ember", hex: "#D2643A" },
      ],
    },
  ],
  fonts: {
    display: "playfair-display",
    body: "inter",
    displayAr: "reem-kufi",
    bodyAr: null,
  },
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({
    db: dbHandle.db,
    store: memoryStore(),
    guestBaseUrl: "http://menu.local",
    mailer,
    appBaseUrl: "http://app.local",
  });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  ownerToken = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  const manager = roles.find((r) => r.starterKey === "branch_manager")!.id;
  await owner("POST", "/team/members", {
    email: "branchkit@local.test",
    name: "branch",
    grants: [{ roleId: manager, scopeType: "branch", scopeId: seed.branchA.id }],
  });
  branchToken = await acceptInvite(api, tokenFromEmail(mailer, "branchkit@local.test", "invite"), LOCAL_PASSWORD);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("reading a brand kit", () => {
  it("trims names, upper-cases colours and keeps Arabic roles to Arabic fonts", () => {
    const read = readBrandKit(KIT);
    expect(read.kit?.palettes[0]).toEqual({
      id: "core",
      name: "Core colours",
      colors: [
        { name: "Charcoal", hex: "#211C18" },
        { name: "Ember", hex: "#D2643A" },
      ],
    });
    expect(readBrandKit({ ...KIT, fonts: { bodyAr: "inter" } }).problems).toEqual(["Inter has no Arabic letters"]);
    expect(readBrandKit({ ...KIT, fonts: { display: "reem-kufi" } }).kit?.fonts.display).toBe("reem-kufi");
    expect(readBrandKit({ ...KIT, fonts: { bodyAr: "comic-sans" } }).problems).toEqual(['Unknown font "comic-sans"']);
    expect(
      readBrandKit({
        palettes: [{ id: "a", name: "A", colors: [{ name: "x", hex: "red" }] }],
        fonts: {},
      }).problems,
    ).toEqual(['Colors must look like "#D2643A"']);
    expect(readBrandKit({ palettes: [{ id: "a", name: "", colors: [] }], fonts: {} }).problems).toEqual(["Every palette needs a name"]);
  });

  it("offers each colour once to colour pickers", () => {
    const kit = readBrandKit({
      ...KIT,
      palettes: [
        ...KIT.palettes,
        {
          id: "b",
          name: "Night",
          colors: [
            { name: "Ember again", hex: "#d2643a" },
            { name: "Gold", hex: "#C9A24B" },
          ],
        },
      ],
    }).kit!;
    expect(kitSwatches(kit).map((s) => `${s.palette}: ${s.hex}`)).toEqual(["Core colours: #211C18", "Core colours: #D2643A", "Night: #C9A24B"]);
  });
});

describe("the brand kit API", () => {
  it("starts empty, and only people who edit branding can save it", async () => {
    const empty = await raw(ownerToken, "GET", `/brands/${seed.brandId}/brand-kit`);
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({
      kit: { palettes: [], fonts: { display: null, body: null } },
      canEdit: true,
    });
    const branch = await raw(branchToken, "GET", `/brands/${seed.brandId}/brand-kit`);
    expect(branch.body.canEdit).toBe(false);
    expect((await raw(branchToken, "PUT", `/brands/${seed.brandId}/brand-kit`, KIT)).status).toBe(403);
  });

  it("saves the kit, refuses a bad one, and says which logos the design uses", async () => {
    expect(
      (
        await raw(ownerToken, "PUT", `/brands/${seed.brandId}/brand-kit`, {
          ...KIT,
          fonts: { display: "nope" },
        })
      ).status,
    ).toBe(400);
    const saved = await raw(ownerToken, "PUT", `/brands/${seed.brandId}/brand-kit`, KIT);
    expect(saved.status).toBe(200);
    const got = await raw(ownerToken, "GET", `/brands/${seed.brandId}/brand-kit`);
    expect(got.body.kit.palettes[0].colors[0]).toEqual({
      name: "Charcoal",
      hex: "#211C18",
    });
    expect(got.body.kit.fonts).toEqual({
      display: "playfair-display",
      body: "inter",
      displayAr: "reem-kufi",
      bodyAr: null,
    });
    expect(got.body.logosInUse).toHaveProperty("main");
  });
});
