import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Discard all changes: a branch's unpublished draft goes back to what guests see now. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let owner: ApiCall;
let mailer: MemoryMailer;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
type Product = { id: string; price: number | null; active: boolean; priceOverride: number | null; availability: string };
type Pending = { changes: { category: string; text: string }[] };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  seed = await seedSeekhMashwy(owner, xlsx);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("discard unpublished changes", () => {
  it("puts the branch's own dishes and prices back, keeps sold-outs, and leaves master edits", async () => {
    const b = seed.branchA.id;
    const before = await owner<Product[]>("GET", `/branches/${b}/products`);
    const [a, c, d, m] = before.filter((p) => p.active && p.price != null);
    await owner("PUT", `/branches/${b}/products/${a!.id}`, { priceOverride: 77700 });
    await owner("PUT", `/branches/${b}/products/${c!.id}`, { active: false });
    await owner("PUT", `/branches/${b}/products/${d!.id}`, { availability: "sold_out" });
    await owner("PATCH", `/products/${m!.id}`, { price: m!.price! + 1000 });
    expect((await owner<Pending>("GET", `/branches/${b}/changes`)).changes.length).toBeGreaterThanOrEqual(3);

    const r = await owner<{ remaining: number; restoredFrom: string }>("POST", `/branches/${b}/discard`);
    expect(r.remaining).toBe(1);
    const left = await owner<Pending>("GET", `/branches/${b}/changes`);
    expect(left.changes).toEqual([expect.objectContaining({ category: "price.master" })]);

    const after = new Map((await owner<Product[]>("GET", `/branches/${b}/products`)).map((p) => [p.id, p]));
    expect(after.get(a!.id)!.priceOverride).toBeNull();
    expect(after.get(c!.id)!.active).toBe(true);
    expect(after.get(d!.id)!.availability).toBe("sold_out");
  });

  it("needs the permission to go back to a version", async () => {
    const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
    const staffRole = roles.find((r) => r.starterKey === "staff")!.id;
    await owner("POST", "/team/members", { email: "staff@local.test", name: "staff", grants: [{ roleId: staffRole, scopeType: "branch", scopeId: seed.branchA.id }] });
    const token = await acceptInvite(api, tokenFromEmail(mailer, "staff@local.test", "invite"), LOCAL_PASSWORD);
    const res = await api.request(`/api/branches/${seed.branchA.id}/discard`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(403);
  });
});
