import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { startGuest } from "../scripts/local-env";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";

/**
 * The guest's Order is a list to show the waiter, never a submitted order (audit P2 #4): it says
 * nothing is sent, and a table code puts its table on the list instead of a blank "Table ___".
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let guest: Awaited<ReturnType<typeof startGuest>>;
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;

const meta = async (token: string) => {
  const html = await (await guest.mf.dispatchFetch(`http://menu.local/m/${token}`, { headers: { "accept-language": "en" } })).text();
  return JSON.parse(html.match(/<script type="application\/json" id="menu-meta">([^<]+)<\/script>/)![1]!) as { qrId: string; table?: string };
};

beforeAll(async () => {
  guest = await startGuest();
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: guest.store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
});

afterAll(async () => {
  await guest?.mf.dispose();
  await dbHandle?.close().catch(() => {});
});

describe("the guest's Order and the table", () => {
  it("names the table of a table code, at once and without a publish", async () => {
    const r = await seed.call<{ created: { token: string }[] }>("POST", `/branches/${seed.branchA.id}/qr`, { table: "7" });
    const token = r.created[0]!.token;
    expect((await meta(token)).table).toBe("7");
    // A whole-branch code has no table.
    expect((await meta(seed.branchA.qrToken)).table).toBeUndefined();
    // Moving the card to another table follows; switching it off clears it.
    await seed.call("PATCH", `/qr/${token}`, { table: "Terrace 2" });
    expect((await meta(token)).table).toBe("Terrace 2");
    await seed.call("PATCH", `/qr/${token}`, { active: false });
    expect(await guest.store.kv.get(`qrtable:${token}`)).toBeNull();
  });

  it("says nothing is sent from the phone, in both languages", async () => {
    const script = await (await guest.mf.dispatchFetch(`http://menu.local/m/${seed.branchA.qrToken}`)).text();
    expect(script).not.toContain("Table ___");
    expect(script).toContain("Nothing is sent from your phone");
    // The client bundle may carry Arabic escaped as \uXXXX.
    const ar = "لا يُرسل شيء من هاتفك";
    const escaped = [...ar].map((ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
    expect(script.includes(ar) || script.toLowerCase().includes(escaped.replace(/\\u0020/g, " "))).toBe(true);
  });
});
