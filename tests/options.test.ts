import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import type { SnapshotProduct } from "@menu/core";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { checkOptionGroups } from "../apps/api/src/routes/options";
import { defaultSelection, groupNote, reconcileLine, selectionNames, selectionProblem, toggleOption, unitPrice } from "../apps/guest/src/view";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Sizes and modifier groups (PRD section 4): the brand edits a dish's sizes, choices and extras
 * with minimum and maximum picks; a branch marks single options sold out or hidden; the guest
 * page shows the limits and only lets complete choices onto the Order (section 7).
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let store: ReturnType<typeof memoryStore>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let owner: ApiCall;
const tokens: Record<string, string> = {};
type Group = { id: string; kind: string; name: { en: string; ar: string }; min?: number; max?: number; options: { id: string; name: { en: string; ar: string }; price: number }[] };
type Product = { id: string; name: { en: string }; price: number | null; optionGroups: Group[] };

type Res = { status: number; body: Record<string, any> };
const raw = async (who: string, method: string, path: string, body?: unknown): Promise<Res> => {
  const res = await api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[who]}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const products = () => owner<{ products: Product[] }>("GET", `/brands/${seed.brandId}/catalog`).then((c) => c.products);
const live = (pid: string) => store.liveSnapshot(seed.branchA.id)!.products[pid]!;

let dish: Product;
let sized: Product;

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  tokens.owner = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  const roleIds = Object.fromEntries(roles.filter((r) => r.starterKey).map((r) => [r.starterKey!, r.id]));
  for (const [email, role] of [["staff@local.test", "staff"], ["branch@local.test", "branch_manager"]] as const) {
    await owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roleIds[role], scopeType: "branch", scopeId: seed.branchA.id }] });
    tokens[role] = await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD);
  }
  const all = await products();
  dish = all.find((p) => !p.optionGroups.length && p.price !== null)!;
  sized = all.find((p) => p.optionGroups.some((g) => g.kind === "size" && g.options.length >= 2))!;
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("checking a dish's groups", () => {
  const group = (x: Record<string, unknown>) => ({ kind: "choice", nameEn: "Sides", nameAr: "", options: [{ nameEn: "Rice", nameAr: "رز", price: 0 }], ...x });
  it("explains every problem in plain language", () => {
    expect(() => checkOptionGroups([group({ min: 2, max: 1 })])).toThrow("Sides: the minimum (2) is more than the maximum (1)");
    expect(() => checkOptionGroups([group({ min: 2, max: 3 })])).toThrow("Sides: guests must choose 2, but only 1 option is offered");
    expect(() => checkOptionGroups([group({ kind: "size" }), group({ kind: "size", nameEn: "Size 2" })])).toThrow("only one group of sizes");
    expect(() => checkOptionGroups([group({ options: [] })])).toThrow("add at least one option");
    expect(() => checkOptionGroups([group({ options: [{ nameEn: "Rice", nameAr: "", price: 1.5 }] })])).toThrow("whole number of piastres");
    expect(() => checkOptionGroups([group({ nameEn: "", nameAr: "" })])).toThrow("give it a name");
  });
  it("drops limits sent for sizes", () => {
    expect(checkOptionGroups([group({ kind: "size", min: 2, max: 5 })])[0]).toMatchObject({ min: null, max: null });
  });
});

describe("editing sizes and extras", () => {
  it("adds groups with limits, which reach guests on the next publish", async () => {
    const saved = await owner<Group[]>("PUT", `/products/${dish.id}/option-groups`, {
      groups: [
        { kind: "choice", nameEn: "Sides", nameAr: "أطباق جانبية", min: 2, max: 2, options: [
          { nameEn: "Rice", nameAr: "رز", price: 0 },
          { nameEn: "Salad", nameAr: "سلطة", price: 0 },
          { nameEn: "Fries", nameAr: "بطاطس", price: 1500 },
        ] },
        { kind: "extra", nameEn: "Extras", nameAr: "إضافات", max: 3, options: [
          { nameEn: "Tahini", nameAr: "طحينة", price: 1000 },
          { nameEn: "Pickles", nameAr: "مخلل", price: 500 },
        ] },
      ],
    });
    expect(saved.map((g) => [g.kind, g.min, g.max, g.options.length])).toEqual([["choice", 2, 2, 3], ["extra", undefined, 3, 2]]);
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    const p = live(dish.id);
    expect(p.optionGroups.map((g) => [g.name.en, g.min, g.max])).toEqual([["Sides", 2, 2], ["Extras", undefined, 3]]);
    expect(p.displayPrice).toBe(dish.price);
  });

  it("refuses limits that guests couldn't meet, and leaves the dish as it was", async () => {
    const before = (await products()).find((p) => p.id === dish.id)!;
    const r = await raw("owner", "PUT", `/products/${dish.id}/option-groups`, {
      groups: [{ kind: "choice", nameEn: "Sides", nameAr: "", min: 4, max: 2, options: [{ nameEn: "Rice", nameAr: "", price: 0 }] }],
    });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("the minimum (4) is more than the maximum (2)");
    expect((await products()).find((p) => p.id === dish.id)!.optionGroups).toEqual(before.optionGroups);
  });

  it("renames and reorders while keeping option ids, so branch prices survive", async () => {
    const g = (await products()).find((p) => p.id === sized.id)!.optionGroups.find((x) => x.kind === "size")!;
    const [first, second] = g.options;
    await owner("PUT", `/branches/${seed.branchA.id}/options/${first!.id}/price`, { price: first!.price + 500 });
    const saved = await owner<Group[]>("PUT", `/products/${sized.id}/option-groups`, {
      groups: (await products()).find((p) => p.id === sized.id)!.optionGroups.map((x) => ({
        id: x.id,
        kind: x.kind,
        nameEn: x.name.en,
        nameAr: x.name.ar,
        options: (x.id === g.id ? [second!, { ...first!, name: { ...first!.name, en: `${first!.name.en} (renamed)` } }, ...x.options.slice(2)] : x.options).map((o) => ({ id: o.id, nameEn: o.name.en, nameAr: o.name.ar, price: o.price })),
      })),
    });
    const size = saved.find((x) => x.kind === "size")!;
    expect(size.options[0]!.id).toBe(second!.id);
    expect(size.options[1]).toMatchObject({ id: first!.id, name: { en: `${first!.name.en} (renamed)` } });
    const branch = await owner<{ id: string; optionPriceOverrides: Record<string, number> }[]>("GET", `/branches/${seed.branchA.id}/products`);
    expect(branch.find((p) => p.id === sized.id)!.optionPriceOverrides[first!.id]).toBe(first!.price + 500);
  });

  it("needs catalog.edit for names and limits; branch roles can't change them", async () => {
    const r = await raw("branch_manager", "PUT", `/products/${dish.id}/option-groups`, { groups: [] });
    expect(r.status).toBe(403);
    const other = await raw("owner", "PUT", `/products/${dish.id}/option-groups`, { groups: [{ id: "grp_nope", kind: "extra", nameEn: "X", nameAr: "", options: [{ nameEn: "Y", nameAr: "", price: 0 }] }] });
    expect(other.status).toBe(404);
  });
});

describe("branch availability of options", () => {
  const groupsOf = async () => (await products()).find((p) => p.id === dish.id)!.optionGroups;

  it("staff mark one side sold out and guests see it at once, greyed but listed", async () => {
    const fries = (await groupsOf())[0]!.options[2]!;
    const r = await raw("staff", "PUT", `/branches/${seed.branchA.id}/options/${fries.id}/availability`, { availability: "sold_out" });
    expect(r.status).toBe(200);
    expect(r.body.publishedAvailability).toBeTruthy();
    const opt = live(dish.id).optionGroups[0]!.options.find((o) => o.id === fries.id)!;
    expect(opt.availability).toBe("sold_out");
    // Branch B is untouched.
    expect(store.liveSnapshot(seed.branchB.id)!.products[dish.id]).toBeTruthy();
    const branch = await owner<{ id: string; optionAvailability: Record<string, string> }[]>("GET", `/branches/${seed.branchA.id}/products`);
    expect(branch.find((p) => p.id === dish.id)!.optionAvailability).toEqual({ [fries.id]: "sold_out" });
  });

  it("refuses to hide an option when a required group would be left short", async () => {
    const [rice, salad] = (await groupsOf())[0]!.options;
    // Rice and the sold-out fries still make two (sold out is temporary, so it still counts).
    expect((await raw("staff", "PUT", `/branches/${seed.branchA.id}/options/${salad!.id}/availability`, { availability: "hidden" })).status).toBe(200);
    const r = await raw("staff", "PUT", `/branches/${seed.branchA.id}/options/${rice!.id}/availability`, { availability: "hidden" });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("guests must choose 2");
    await raw("staff", "PUT", `/branches/${seed.branchA.id}/options/${salad!.id}/availability`, { availability: "available" });
  });

  it("hides an extra from the guest menu, and brings it back", async () => {
    const pickles = (await groupsOf())[1]!.options[1]!;
    await raw("staff", "PUT", `/branches/${seed.branchA.id}/options/${pickles.id}/availability`, { availability: "hidden" });
    expect(live(dish.id).optionGroups[1]!.options.map((o) => o.id)).not.toContain(pickles.id);
    await raw("staff", "PUT", `/branches/${seed.branchA.id}/options/${pickles.id}/availability`, { availability: "available" });
    expect(live(dish.id).optionGroups[1]!.options.map((o) => o.id)).toContain(pickles.id);
  });

  it("marks a sold-out size, and the from price moves to sizes guests can have", async () => {
    const size = live(sized.id).optionGroups.find((g) => g.kind === "size")!;
    const cheapest = size.options.reduce((a, b) => (b.price < a.price ? b : a));
    await raw("staff", "PUT", `/branches/${seed.branchA.id}/options/${cheapest.id}/availability`, { availability: "sold_out" });
    const p = live(sized.id);
    const open = p.optionGroups.find((g) => g.kind === "size")!.options.filter((o) => !o.availability);
    expect(p.displayPrice).toBe(Math.min(...open.map((o) => o.price)));
    expect(defaultSelection(p)[size.id]).not.toContain(cheapest.id);
  });
});

describe("guest choices on the Order", () => {
  const product = (): SnapshotProduct => live(dish.id);
  const now = { displayPrice: null, priceIsFrom: false, wasPrice: null, optionPrices: {}, promotionIds: [] };

  it("shows the limits beside each group", () => {
    const [sides, extras] = product().optionGroups;
    expect(groupNote(sides!, "en")).toBe("Choose 2 · Required");
    expect(groupNote(extras!, "en")).toBe("Choose up to 3");
    expect(groupNote(sides!, "ar")).toBe("اختر 2 · مطلوب");
  });

  it("asks for the missing picks, refuses sold-out ones and stops at the maximum", () => {
    const p = product();
    const [sides, extras] = p.optionGroups;
    const [rice, salad, fries] = sides!.options;
    let sel = defaultSelection(p);
    expect(sel[sides!.id]).toEqual([]);
    expect(selectionProblem(p, sel, "en")).toBe("Choose 2 more: Sides");
    sel = { ...sel, [sides!.id]: toggleOption(sides!, sel[sides!.id]!, fries!.id) };
    expect(sel[sides!.id]).toEqual([]);
    sel = { ...sel, [sides!.id]: toggleOption(sides!, toggleOption(sides!, [], rice!.id), salad!.id) };
    expect(sel[sides!.id]).toEqual([rice!.id, salad!.id]);
    expect(selectionProblem(p, sel, "en")).toBeNull();
    // A third pick past the maximum of 2 changes nothing.
    expect(toggleOption(sides!, sel[sides!.id]!, fries!.id)).toEqual(sel[sides!.id]);
    const tahini = extras!.options[0]!;
    sel = { ...sel, [extras!.id]: toggleOption(extras!, [], tahini.id) };
    expect(unitPrice(p, sel, { ...now, displayPrice: p.displayPrice, base: p.displayPrice })).toBe(p.displayPrice! + tahini.price);
    expect(selectionNames(p, sel, "en")).toEqual(["Rice", "Salad", "Tahini"]);
  });

  it("keeps a saved pick that sold out, marked, instead of swapping it", () => {
    const p = product();
    const sides = p.optionGroups[0]!;
    const fries = sides.options[2]!;
    const line = reconcileLine({ pid: p.id, qty: 1, sel: { [sides.id]: [sides.options[0]!.id, fries.id] } }, store.liveSnapshot(seed.branchA.id)!)!;
    expect(line.sel[sides.id]).toEqual([sides.options[0]!.id, fries.id]);
    expect(selectionNames(p, line.sel, "en")).toContain("Fries (Sold out)");
    expect(selectionProblem(p, line.sel, "en")).toBe("A choice is sold out");
  });
});
