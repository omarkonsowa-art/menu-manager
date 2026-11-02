import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import type { PosImportPreview } from "@menu/importer";
import { createApi } from "../apps/api/src/app";
import { branchNameFromList } from "../apps/api/src/pos";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Deyafa price list codes into a brand that has no branches yet: a code can make its branch from the
 * list's name, the same place's Talabat and Breadfast codes follow, and codes left unmatched are matched
 * on the next import once a branch with that name exists.
 */
const deyafa = readFileSync(fileURLToPath(new URL("./deyafa-pos-test.xls", import.meta.url)));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let owner: ApiCall;
let brandId: string;
let job: { id: string; preview: PosImportPreview };

const upload = () => {
  const form = new FormData();
  form.set("file", new File([deyafa], "اخر الاسعار.xls"));
  return owner<typeof job>("POST", `/brands/${brandId}/imports`, form);
};
const lists = () => Object.fromEntries(job.preview.lists.map((l) => [l.listId, l.branchId]));

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  owner = (await seedAccounts(api, dbHandle.db, mailer)).owner;
  brandId = (await owner<{ id: string }>("POST", "/brands", { slug: "seekh-empty", nameEn: "Seekh Mashwy", nameAr: "سيخ مشوي" })).id;
});

afterAll(async () => {
  await dbHandle?.close();
});

describe("Deyafa codes into a brand without branches", () => {
  it("names a branch from its list, without the brand and channel words", () => {
    expect(branchNameFromList("سيخ مشوي الدقي", "سيخ مشوي")).toBe("الدقي");
    expect(branchNameFromList("طلبات سيخ مشوي جليم باي", "سيخ مشوي")).toBe("جليم باي");
    expect(branchNameFromList("المظ", "سيخ مشوي")).toBe("المظ");
  });

  it("leaves every code unmatched when there are no branches", async () => {
    job = await upload();
    expect(Object.values(lists()).every((b) => b === null)).toBe(true);
  });

  it("makes a branch from a code, and the same place's delivery codes follow", async () => {
    const one = job.preview.lists.find((l) => l.listId === "1")!;
    job = await owner<typeof job>("PUT", `/imports/${job.id}/pos-lists`, { lists: [{ listId: "1", branchId: null, channel: one.channel, newBranch: true }] });
    const made = (await owner<{ id: string; nameAr: string; nameEn: string }[]>("GET", `/brands/${brandId}/branches`))[0]!;
    expect(made).toMatchObject({ nameAr: "الفرع التجريبي أ", nameEn: "الفرع التجريبي أ" });
    // Code 3 is Talabat at the same place; code 2's place has no branch yet.
    expect(lists()).toMatchObject({ "1": made.id, "3": made.id, "2": null, "4": null });
    expect(job.preview.items.find((i) => i.code === "201001")!.prices.dine_in).toEqual({ [made.id]: 8000 });
  });

  it("matches codes left unmatched once a branch with their name is added", async () => {
    const b = await owner<{ id: string }>("POST", `/brands/${brandId}/branches`, { slug: "b", nameEn: "B", nameAr: "الفرع التجريبي ب" });
    job = await upload();
    expect(lists()).toMatchObject({ "2": b.id, "4": b.id });
    // Another brand's code stays for a person.
    expect(lists()["5"]).toBeNull();
  });
});
