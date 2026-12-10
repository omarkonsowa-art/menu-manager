import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { mobileKey, startSignIn, type CodeSender } from "../apps/api/src/customer-auth";
import { client, seedAccounts, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Guest app phone sign-in: code, verify, account, sign out. Test mode returns the code; a sender sends it. */
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let guest: ApiCall;
let orgId: string;
const slug = "sign-in-brand";
const base = `/public/brands/${slug}`;

type Start = { channel: string; expiresIn: number; resendIn: number; testCode?: string };
type Verify = { token: string; customer: { id: string; name: string | null; phone: string; email: string | null }; isNew: boolean };
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);
const message = (p: Promise<unknown>) => p.then(() => "", (e: Error) => e.message);

/** Codes can be asked for again only after RESEND_SECONDS: move the last one back in time. */
const age = async (phoneKey: string, seconds = 60) => {
  const rows = await dbHandle.db.select().from(schema.coreCustomerCodes).where(and(eq(schema.coreCustomerCodes.organizationId, orgId), eq(schema.coreCustomerCodes.phoneKey, phoneKey)));
  for (const r of rows) await dbHandle.db.update(schema.coreCustomerCodes).set({ createdAt: new Date(r.createdAt.getTime() - seconds * 1000) }).where(eq(schema.coreCustomerCodes.id, r.id));
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", signIn: { testMode: true } });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  const brand = await accounts.owner<{ id: string }>("POST", "/brands", { slug, nameEn: "Sign In", nameAr: "دخول", currency: "EGP", defaultLocale: "ar" });
  const [row] = await dbHandle.db.select({ organizationId: schema.brands.organizationId }).from(schema.brands).where(eq(schema.brands.id, brand.id));
  orgId = row!.organizationId;
  guest = client(api);
});
afterAll(() => dbHandle.close());

describe("mobileKey", () => {
  it("takes Egyptian mobiles in any usual form and refuses landlines and junk", () => {
    expect(mobileKey("01001234567")).toBe("201001234567");
    expect(mobileKey("+20 100 123 4567")).toBe("201001234567");
    expect(mobileKey("00201221234567")).toBe("201221234567");
    expect(mobileKey("0225551234")).toBeNull();
    expect(mobileKey("123")).toBeNull();
    expect(mobileKey(42)).toBeNull();
    expect(mobileKey("+971501234567")).toBe("971501234567");
  });
});

describe("phone sign-in (test mode)", () => {
  it("signs a new number in, makes the customer, and asks for a name", async () => {
    const start = await guest<Start>("POST", `${base}/sign-in`, { phone: "01001234567" });
    expect(start).toMatchObject({ channel: "test", expiresIn: 600, resendIn: 30 });
    expect(start.testCode).toMatch(/^\d{6}$/);
    const v = await guest<Verify>("POST", `${base}/sign-in/verify`, { phone: "+20 100 123 4567", code: start.testCode });
    expect(v.isNew).toBe(true);
    expect(v.customer).toMatchObject({ name: null, phone: "+201001234567", email: null });

    const me = client(api, v.token);
    expect((await me<{ customer: Verify["customer"] }>("GET", `${base}/me`)).customer.id).toBe(v.customer.id);
    const named = await me<{ customer: Verify["customer"] }>("PUT", `${base}/me`, { name: "  Omar   K ", email: "" });
    expect(named.customer).toMatchObject({ name: "Omar K", email: null });
    expect(await status(me("PUT", `${base}/me`, { name: "x" }))).toBe(400);

    // The same number again finds the same customer, now named.
    await age("201001234567");
    const again = await guest<Start>("POST", `${base}/sign-in`, { phone: "01001234567" });
    const v2 = await guest<Verify>("POST", `${base}/sign-in/verify`, { phone: "01001234567", code: again.testCode });
    expect(v2).toMatchObject({ isNew: false, customer: { id: v.customer.id, name: "Omar K" } });

    await me("POST", `${base}/sign-out`);
    expect(await status(me("GET", `${base}/me`))).toBe(401);
    expect(await status(client(api, v2.token)("GET", `${base}/me`))).toBe(200);
    expect(await status(client(api, "nonsense")("GET", `${base}/me`))).toBe(401);
  });

  it("uses a code once, kills it after five wrong tries, and replaces older codes", async () => {
    const phone = "01111111111";
    const first = await guest<Start>("POST", `${base}/sign-in`, { phone });
    await age("201111111111");
    const second = await guest<Start>("POST", `${base}/sign-in`, { phone });
    if (first.testCode !== second.testCode) expect(await status(guest("POST", `${base}/sign-in/verify`, { phone, code: first.testCode }))).toBe(401);
    const ok = await guest<Verify>("POST", `${base}/sign-in/verify`, { phone, code: second.testCode });
    expect(ok.token).toBeTruthy();
    expect(await status(guest("POST", `${base}/sign-in/verify`, { phone, code: second.testCode }))).toBe(410);

    await age("201111111111");
    const third = await guest<Start>("POST", `${base}/sign-in`, { phone });
    const wrong = third.testCode === "000000" ? "000001" : "000000";
    for (let i = 0; i < 4; i++) expect(await status(guest("POST", `${base}/sign-in/verify`, { phone, code: wrong }))).toBe(401);
    expect(await status(guest("POST", `${base}/sign-in/verify`, { phone, code: wrong }))).toBe(429);
    expect(await status(guest("POST", `${base}/sign-in/verify`, { phone, code: third.testCode }))).toBe(410);
  });

  it("limits how often a number can ask, and answers in Arabic unless told en", async () => {
    const phone = "01222222222";
    await guest("POST", `${base}/sign-in`, { phone });
    expect(await message(guest("POST", `${base}/sign-in`, { phone }))).toContain("استنى ثواني");
    expect(await message(guest("POST", `${base}/sign-in`, { phone, lang: "en" }))).toContain("Wait a few seconds");
    for (let i = 0; i < 4; i++) {
      await age("201222222222");
      await guest("POST", `${base}/sign-in`, { phone });
    }
    await age("201222222222");
    expect(await status(guest("POST", `${base}/sign-in`, { phone }))).toBe(429);
    expect(await status(guest("POST", `${base}/sign-in`, { phone: "0225551234" }))).toBe(400);
    expect(await status(guest("POST", "/public/brands/nothere/sign-in", { phone: "01001234567" }))).toBe(404);
  });
});

describe("phone sign-in switched off or sent", () => {
  it("answers 503 without a sender or test mode", async () => {
    const off = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer: new MemoryMailer(), appBaseUrl: "http://app.local" });
    expect(await status(client(off)("POST", `${base}/sign-in`, { phone: "01009999999" }))).toBe(503);
  });

  it("sends through the provider, never returns the code, and frees the code when sending fails", async () => {
    const sent: { to: string; code: string; channel: string; lang: string }[] = [];
    let broken = false;
    const sender: CodeSender = {
      channels: ["whatsapp", "sms"],
      async send(to, code, channel, lang) {
        if (broken) throw new Error("provider down");
        sent.push({ to: to.phone, code, channel, lang });
      },
    };
    const a = await startSignIn(dbHandle.db, { sender }, orgId, { phone: "01007777777", channel: "sms", lang: "en" }, "1.2.3.4");
    expect(a.testCode).toBeUndefined();
    expect(a.channel).toBe("sms");
    expect(sent[0]).toMatchObject({ to: "+201007777777", channel: "sms", lang: "en" });
    expect(sent[0]!.code).toMatch(/^\d{6}$/);
    const b = await startSignIn(dbHandle.db, { sender }, orgId, { phone: "01008888888" }, "1.2.3.4");
    expect(b.channel).toBe("whatsapp");

    broken = true;
    await expect(startSignIn(dbHandle.db, { sender }, orgId, { phone: "01006666666" }, null)).rejects.toMatchObject({ status: 502 });
  });

  it("reports the channel a fallback used", async () => {
    const sender: CodeSender = { channels: ["whatsapp", "sms"], send: async () => "sms" };
    const a = await startSignIn(dbHandle.db, { sender }, orgId, { phone: "01005555555" }, null);
    expect(a.channel).toBe("sms");
    const [row] = await dbHandle.db.select().from(schema.coreCustomerCodes).where(and(eq(schema.coreCustomerCodes.organizationId, orgId), eq(schema.coreCustomerCodes.phoneKey, "201005555555")));
    expect(row!.channel).toBe("sms");
  });

  it("caps codes per connection", async () => {
    const sender: CodeSender = { channels: ["sms"], send: async () => undefined };
    let refused = 0;
    for (let i = 0; i < 25; i++) {
      const phone = `0100${String(1000000 + i)}`;
      refused += await startSignIn(dbHandle.db, { sender }, orgId, { phone }, "9.9.9.9").then(() => 0, () => 1);
    }
    expect(refused).toBe(5);
  });
});
