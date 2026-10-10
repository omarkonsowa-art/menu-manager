import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { matchTotp, stepAt, totpCode } from "../apps/api/src/auth/totp";
import { LOCAL_PASSWORD, client, seedAccounts, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Two-step sign-in with an authenticator app: setup, sign-in with a code or a recovery code, and resets. */
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let owner: ApiCall;
let ownerId: string;

const post = (path: string, body: unknown, token?: string) =>
  api.request(`/api${path}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const login = (email: string, code?: string, password = LOCAL_PASSWORD) => post("/auth/login", { email, password, ...(code !== undefined ? { code } : {}) });
const codeFor = (secret: string, offset = 0) => totpCode(secret, stepAt(new Date()) + offset);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  ownerId = (await owner<{ user: { id: string } }>("GET", "/auth/me")).user.id;
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("codes", () => {
  it("match the RFC 6238 test vector", async () => {
    // Secret "12345678901234567890" in base32; at 59 s the 8-digit code is 94287082.
    expect(await totpCode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 1)).toBe("287082");
  });

  it("allow one step of clock drift and never the same step twice", async () => {
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    const now = new Date();
    const here = stepAt(now);
    expect(await matchTotp(secret, await totpCode(secret, here - 1), now)).toBe(here - 1);
    expect(await matchTotp(secret, await totpCode(secret, here - 3), now)).toBeNull();
    expect(await matchTotp(secret, await totpCode(secret, here), now, here)).toBeNull();
  });
});

describe("two-step sign-in", () => {
  let secret: string;
  let recovery: string[];
  const email = "owner1@local.test";

  it("is set up with the password and one code, and gives recovery codes", async () => {
    expect((await owner<{ enabled: boolean }>("GET", "/auth/two-step")).enabled).toBe(false);
    expect((await post("/auth/two-step/start", { password: "wrong" }, accounts.owners[0]!.token)).status).toBe(400);
    const start = await owner<{ secret: string; otpauthUrl: string; qrSvg: string }>("POST", "/auth/two-step/start", { password: LOCAL_PASSWORD });
    secret = start.secret;
    expect(start.otpauthUrl).toContain(`secret=${secret}`);
    expect(start.qrSvg).toContain("<svg");
    expect((await post("/auth/two-step/enable", { code: "000000" }, accounts.owners[0]!.token)).status).toBe(400);
    const on = await owner<{ recoveryCodes: string[] }>("POST", "/auth/two-step/enable", { code: await codeFor(secret) });
    recovery = on.recoveryCodes;
    expect(recovery).toHaveLength(10);
    expect(await owner("GET", "/auth/two-step")).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });
  });

  it("asks for the code after a right password, and refuses a wrong one", async () => {
    const noCode = await login(email);
    expect(noCode.status).toBe(401);
    expect(await noCode.json()).toMatchObject({ twoStep: true });
    expect((await login(email, undefined, "wrong-password-x")).status).toBe(401);
    const wrong = await login(email, "123456");
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toMatchObject({ twoStep: true });
    // The code used to enable is spent; the next step's code works (one step of drift is allowed).
    const ok = await login(email, await codeFor(secret, 1));
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { user: { twoStep: boolean } }).user.twoStep).toBe(true);
  });

  it("takes each recovery code once", async () => {
    expect((await login(email, recovery[0]!.toUpperCase())).status).toBe(200);
    expect((await login(email, recovery[0]!)).status).toBe(401);
    expect(await owner("GET", "/auth/two-step")).toMatchObject({ recoveryCodesLeft: 9 });
  });

  it("doesn't let a password reset link sign in by itself", async () => {
    await post("/auth/forgot-password", { email });
    const res = await post("/auth/reset-password", { token: tokenFromEmail(mailer, email, "reset"), password: LOCAL_PASSWORD });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ twoStep: true });
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("can be turned off by the platform for a lost phone, which signs them out", async () => {
    const res = await post(`/platform/users/${ownerId}/two-step/reset`, {}, accounts.adminToken);
    expect(res.status).toBe(200);
    const fresh = await login(email);
    expect(fresh.status).toBe(200);
  });

  it("an Owner can turn it off for a team member", async () => {
    const me = await client(api, accounts.owners[1]!.token)<{ user: { id: string } }>("GET", "/auth/me");
    const owner2 = client(api, accounts.owners[1]!.token);
    const s = await owner2<{ secret: string }>("POST", "/auth/two-step/start", { password: LOCAL_PASSWORD });
    await owner2("POST", "/auth/two-step/enable", { code: await codeFor(s.secret) });
    const fresh = (await login("owner1@local.test")).headers.get("set-cookie")!.match(/=([^;]+)/)![1]!;
    expect((await post(`/team/members/${me.user.id}/two-step/reset`, {}, fresh)).status).toBe(200);
    expect((await login("owner2@local.test")).status).toBe(200);
  });
});
