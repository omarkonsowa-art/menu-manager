import { readFileSync } from "node:fs";
import type { Hono } from "hono";
import type { Db } from "@menu/db";
import { createFirstSuperAdmin } from "../apps/api/src/accounts";
import { MemoryMailer, type Mailer } from "../apps/api/src/email/mailer";
import { SESSION_COOKIE } from "../apps/api/src/auth/sessions";

export type ApiCall = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** Calls the API as whoever holds the session token. */
export function client(api: Hono<any>, token?: string): ApiCall {
  return async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const headers: Record<string, string> = body instanceof FormData ? {} : { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await api.request(`/api${path}`, { method, headers, body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body) });
    const json = (await res.json()) as T & { error?: string };
    if (!res.ok) throw Object.assign(new Error(`${method} ${path} failed (${res.status}): ${json.error}`), { status: res.status });
    return json;
  };
}

/** Session token from a sign-in response's Set-Cookie header. */
export function sessionFrom(res: Response): string {
  const match = res.headers.get("set-cookie")?.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  if (!match) throw new Error("No session cookie in response");
  return match[1]!;
}

/** The one-time token inside the latest email of a kind sent to an address. */
export function tokenFromEmail(mailer: Mailer, to: string, tag: "invite" | "reset"): string {
  if (!(mailer instanceof MemoryMailer)) throw new Error("Local seeding reads emails from memory. Unset RESEND_API_KEY to seed.");
  const text = mailer.last(to, tag)?.text;
  const token = text?.match(/token=([\w-]+)/)?.[1];
  if (!token) throw new Error(`No ${tag} email for ${to}`);
  return token;
}

/** Accepts an invitation with a password and returns the new session token. */
export async function acceptInvite(api: Hono<any>, token: string, password: string, name?: string): Promise<string> {
  const res = await api.request("/api/auth/accept-invite", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, password, name }) });
  if (!res.ok) throw new Error(`Accepting invite failed: ${((await res.json()) as { error: string }).error}`);
  return sessionFrom(res);
}

export const LOCAL_PASSWORD = "local-test-password";

/**
 * Local accounts, created the way production will create them: the first super admin from setup,
 * then the organization and two Owners (all brands) from the platform console, each accepting the
 * invitation email.
 */
export async function seedAccounts(api: Hono<any>, db: Db, mailer: Mailer) {
  const { inviteToken } = await createFirstSuperAdmin(db, "admin@local.test", "Super Admin");
  const adminToken = await acceptInvite(api, inviteToken, LOCAL_PASSWORD);
  const admin = client(api, adminToken);
  const org = await admin<{ id: string }>("POST", "/platform/organizations", { name: "TFG & Mabroom" });
  const owners: { email: string; token: string }[] = [];
  for (const [email, name] of [["owner1@local.test", "Owner One"], ["owner2@local.test", "Owner Two"]] as const) {
    await admin("POST", `/platform/organizations/${org.id}/owners`, { email, name });
    owners.push({ email, token: await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD) });
  }
  return { orgId: org.id, adminToken, admin, owners, owner: client(api, owners[0]!.token) };
}

/**
 * Milestone 1 seed through the public API, signed in as an Owner: Seekh Mashwy brand, two test
 * branches, the test-price spreadsheet imported and accepted, every product activated in both
 * branches, and both branches published. Returns the ids the caller needs.
 */
export async function seedSeekhMashwy(call: ApiCall, xlsxPath: string) {
  const brand = await call<{ id: string }>("POST", "/brands", {
    slug: "seekh-mashwy",
    nameEn: "Seekh Mashwy",
    nameAr: "سيخ مشوي",
    notice: { en: "Test menu: prices are random test values.", ar: "قائمة تجريبية: الأسعار قيم اختبارية عشوائية." },
  });
  const branchA = await call<{ id: string; qrToken: string }>("POST", `/brands/${brand.id}/branches`, { slug: "test-a", nameEn: "Test Branch A", nameAr: "الفرع التجريبي أ" });
  const branchB = await call<{ id: string; qrToken: string }>("POST", `/brands/${brand.id}/branches`, { slug: "test-b", nameEn: "Test Branch B", nameAr: "الفرع التجريبي ب" });

  const form = new FormData();
  form.set("file", new File([readFileSync(xlsxPath)], "Seekh Mashwy Menu - test prices.xlsx"));
  const job = await call<{ id: string; preview: { stats: Record<string, number>; issues: unknown[] } }>("POST", `/brands/${brand.id}/imports`, form);
  const accepted = await call<{ created: number }>("POST", `/imports/${job.id}/accept`);

  // The guest menu mockup's look (charcoal and gold, Reem Kufi with IBM Plex Sans Arabic) as the brand's design.
  await call("POST", `/brands/${brand.id}/design/template`, { revision: 0, template: "charcoal-gold" });
  // Published as the brand's design v1, so each branch's first publish starts from it.
  await call("POST", `/brands/${brand.id}/design/release`, {});

  for (const b of [branchA, branchB]) {
    await call("POST", `/branches/${b.id}/activate-all`);
    await call("POST", `/branches/${b.id}/publish`);
  }
  return { brandId: brand.id, branchA, branchB, importJobId: job.id, preview: job.preview, accepted, call };
}

// Run directly: seed the persistent local environment used by `npm run dev`.
if (import.meta.url === `file://${process.argv[1]}`) {
  const { openLocal } = await import("./dev");
  const { schema } = await import("@menu/db");
  const env = await openLocal();
  const existing = await env.db.select({ id: schema.users.id }).from(schema.users).limit(1);
  if (existing.length) {
    console.log("Already seeded. Delete .data/ to start over.");
  } else {
    const accounts = await seedAccounts(env.api, env.db, env.mailer);
    const s = await seedSeekhMashwy(accounts.owner, "tests/seekh-mashwy-test-prices.xlsx");
    const { brandId, call } = s;
    // The mockup's three banners: a section, a family dish and a new price.
    const catalog = await call<{ categories: { id: string; name: { en: string } }[] }>("GET", `/brands/${brandId}/catalog`);
    const section = (re: RegExp) => catalog.categories.find((c) => re.test(c.name.en))?.id ?? null;
    const banners = [
      { kicker: { en: "Happy hour · 4 to 7 pm", ar: "ساعة السعادة · ٤ إلى ٧ مساءً" }, headline: { en: "Fresh juices 20% off", ar: "العصائر الفريش بخصم ٢٠٪" }, meta: { en: "Every day at Test Branch A", ar: "كل يوم في الفرع التجريبي أ" }, badge: "20%", style: "highlight", categoryId: section(/juice/i) },
      { kicker: { en: "For families", ar: "للعائلات" }, headline: { en: "Seekh Mashwy's Walima for 8", ar: "وليمة سيخ مشوي لـ ٨ أفراد" }, meta: { en: "Until 31 October", ar: "حتى ٣١ أكتوبر" }, style: "deep", categoryId: section(/walima|famil|offer/i) },
      { kicker: { en: "New price", ar: "سعر جديد" }, headline: { en: "Mixed Grill", ar: "المشويات المشكلة" }, meta: { en: "From the grill", ar: "من الشواية" }, style: "warm", categoryId: section(/grill/i) },
    ];
    for (const [sort, b] of banners.entries()) await call("POST", `/brands/${brandId}/banners`, { ...b, sort });
    for (const b of [s.branchA, s.branchB]) await call("POST", `/branches/${b.id}/publish`);
    console.log(`\nImported ${s.accepted.created} products.`);
    console.log(`Branch A menu: ${env.guestUrl}/m/${s.branchA.qrToken}`);
    console.log(`Branch B menu: ${env.guestUrl}/m/${s.branchB.qrToken}`);
    console.log(`Sign in with admin@local.test (super admin), owner1@local.test or owner2@local.test, password "${LOCAL_PASSWORD}".`);
  }
  await env.close();
}
