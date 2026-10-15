import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, tokenFromEmail } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Feature suggestions: sent from Your account with an importance, read by super admins in the console. */
type Mine = { id: string; title: string; importance: string; createdAt: string };
type Row = Mine & { details: string; senderEmail: string; senderName: string; organizationName: string | null };

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let platformAdmin: ReturnType<typeof client>;

const status = async (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 500);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  await accounts.admin("POST", "/platform/admins", { email: "helper@platform.test", name: "helper", platformRole: "platform_admin" });
  platformAdmin = client(api, await acceptInvite(api, tokenFromEmail(mailer, "helper@platform.test", "invite"), LOCAL_PASSWORD));
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("feature suggestions", () => {
  it("checks the title and importance", async () => {
    expect(await status(accounts.owner("POST", "/suggestions", { title: " ", importance: "low" }))).toBe(400);
    expect(await status(accounts.owner("POST", "/suggestions", { title: "x".repeat(121), importance: "low" }))).toBe(400);
    expect(await status(accounts.owner("POST", "/suggestions", { title: "Copy dishes", importance: "critical" }))).toBe(400);
    expect(await status(accounts.owner("POST", "/suggestions", { title: "Copy dishes" }))).toBe(400);
  });

  it("saves who sent it and shows the sender what they sent", async () => {
    await accounts.owner("POST", "/suggestions", { title: "Copy dishes between brands", details: "  Same dish in two brands.  ", importance: "medium" });
    await accounts.owner("POST", "/suggestions", { title: "Print QR posters", importance: "urgent" });
    const mine = await accounts.owner<Mine[]>("GET", "/suggestions/mine");
    expect(mine.map((s) => s.title)).toEqual(["Print QR posters", "Copy dishes between brands"]);
    expect(await accounts.admin<Mine[]>("GET", "/suggestions/mine")).toEqual([]);
  });

  it("lists every suggestion for super admins only, most important first then newest", async () => {
    await accounts.admin("POST", "/suggestions", { title: "Low thing", importance: "low" });
    await accounts.owner("POST", "/suggestions", { title: "Another urgent one", importance: "urgent" });
    const rows = await accounts.admin<Row[]>("GET", "/platform/suggestions");
    expect(rows.map((r) => [r.importance, r.title])).toEqual([
      ["urgent", "Another urgent one"],
      ["urgent", "Print QR posters"],
      ["medium", "Copy dishes between brands"],
      ["low", "Low thing"],
    ]);
    const copy = rows.find((r) => r.title === "Copy dishes between brands")!;
    expect(copy).toMatchObject({ details: "Same dish in two brands.", senderEmail: "owner1@local.test", organizationName: "TFG & Mabroom" });
    expect(rows.find((r) => r.title === "Low thing")!.organizationName).toBeNull();

    expect(await status(accounts.owner("GET", "/platform/suggestions"))).toBe(403);
    expect(await status(platformAdmin("GET", "/platform/suggestions"))).toBe(403);
  });
});
