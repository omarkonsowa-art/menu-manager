import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";
import { startGuest } from "../scripts/local-env";

/**
 * A suspended organization whose menus the platform took offline (PRD 18): guests who scan get a
 * branded "unavailable" page instead of the menu, and the menu data stops being served.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let guest: Awaited<ReturnType<typeof startGuest>>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;

const page = async (token: string, lang = "en") => {
  const res = await fetch(`${guest.url}/m/${token}?lang=${lang}`);
  return { status: res.status, html: await res.text() };
};
const menuJson = async (token: string, pub?: string) => (await fetch(`${guest.url}/m/${token}/menu.json${pub ? `?pub=${pub}` : ""}`)).status;
const publicationOf = (html: string) => JSON.parse(html.match(/<script type="application\/json" id="menu-meta">(.*?)<\/script>/)![1]!).publicationId as string;

const suspend = (hideMenu: boolean) => accounts.admin("POST", `/platform/organizations/${accounts.orgId}/suspend`, { reason: "Unpaid invoices", hideMenu });
const reactivate = () => accounts.admin("POST", `/platform/organizations/${accounts.orgId}/reactivate`, { reason: "Invoices paid" });

beforeAll(async () => {
  dbHandle = await createLocalDb();
  guest = await startGuest();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: guest.store, guestBaseUrl: guest.url, mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
});

afterAll(async () => {
  await guest?.mf.dispose();
  await dbHandle?.close().catch(() => {});
});

describe("suspended restaurant", () => {
  let pub: string;

  it("serves the menu normally before any suspension", async () => {
    const { status, html } = await page(seed.branchA.qrToken);
    expect(status).toBe(200);
    expect(html).toContain('id="menu-meta"');
    expect(html).toContain("data-product-id=");
    pub = publicationOf(html);
    expect(await menuJson(seed.branchA.qrToken)).toBe(200);
  });

  it("keeps the menu up when the suspension leaves it online", async () => {
    await suspend(false);
    const { status, html } = await page(seed.branchA.qrToken);
    expect(status).toBe(200);
    expect(html).toContain("data-product-id=");
    await reactivate();
  });

  it("shows a branded unavailable page in every branch, with no dishes or menu data", async () => {
    await suspend(true);
    for (const b of [seed.branchA, seed.branchB]) {
      const en = await page(b.qrToken, "en");
      expect(en.status).toBe(503);
      expect(en.html).toContain("Seekh Mashwy");
      expect(en.html).toContain("This menu is not available.");
      expect(en.html).toContain("هذه القائمة غير متاحة.");
      expect(en.html).not.toContain("data-product-id=");
      expect(en.html).not.toContain('id="menu-meta"');
      const ar = await page(b.qrToken, "ar");
      expect(ar.html).toContain('dir="rtl"');
      expect(ar.html).toContain("سيخ مشوي");
      expect(await menuJson(b.qrToken)).toBe(404);
      // Open pages polling for updates aren't told the menu is still current.
      expect((await fetch(`${guest.url}/m/${b.qrToken}/live`)).status).toBe(404);
    }
    expect(await menuJson(seed.branchA.qrToken, pub)).toBe(404);
  });

  it("brings the menu back on reactivation", async () => {
    await reactivate();
    const { status, html } = await page(seed.branchA.qrToken);
    expect(status).toBe(200);
    expect(html).toContain("data-product-id=");
    expect(await menuJson(seed.branchA.qrToken)).toBe(200);
    expect(await menuJson(seed.branchA.qrToken, pub)).toBe(200);
    expect((await fetch(`${guest.url}/m/${seed.branchA.qrToken}/live`)).status).toBe(200);
  });
});
