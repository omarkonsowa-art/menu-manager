import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { eq, sql } from "drizzle-orm";
import { schema } from "@menu/db";
import { activeModules } from "../accounts";
import { resolveCustomer, signOutCustomer, startSignIn, updateCustomer, verifySignIn } from "../customer-auth";
import { loyaltySummary } from "../loyalty";
import { guestCards, removeCard } from "../saved-cards";
import { programForBrand } from "../loyalty-programs";
import { cancelRedemption, guestRedemptions, guestRewards, reserveReward, settleWallet } from "../loyalty-rewards";
import { guestAchievements, markAchievementsSeen } from "../loyalty-achievements";
import { guestChallenges, markChallengesSeen } from "../loyalty-challenges";
import { guestNotices, noticePrefs, pushOff, readNotices, registerDevice, saveNoticePrefs } from "../loyalty-notify";
import type { Db } from "@menu/db";
import type { ApiDeps, AppEnv, Ctx } from "../env";

const { brands, organizations } = schema;

/** Guest app messages in Arabic (the apps send lang; Arabic unless it says en). */
const AR: Record<string, string> = {
  "Type a mobile number": "اكتب رقم موبايل صحيح",
  "Phone sign-in isn't switched on yet": "الدخول برقم الموبايل لسه مش متاح",
  "Wait a few seconds before asking for another code": "استنى ثواني قبل ما تطلب كود تاني",
  "Too many codes for this number. Try again in an hour": "طلبت أكواد كتير للرقم ده. جرّب بعد ساعة",
  "Too many codes from this connection. Try again later": "طلبات كتير من الاتصال ده. جرّب بعدين",
  "The code couldn't be sent. Try again": "معرفناش نبعت الكود. جرّب تاني",
  "Type the 6-digit code": "اكتب الكود اللي فيه ٦ أرقام",
  "This code has expired. Ask for a new one": "الكود ده خلص. اطلب كود جديد",
  "Too many wrong tries. Ask for a new code": "محاولات غلط كتير. اطلب كود جديد",
  "That code isn't right": "الكود ده مش صح",
  "Type your name": "اكتب اسمك",
  "Type a valid email, or leave it empty": "اكتب إيميل صحيح أو سيبه فاضي",
  "Sign in again": "سجّل دخول تاني",
  "Brand not found": "البراند ده مش موجود",
  "Send a JSON body": "حصلت مشكلة. جرّب تاني",
  "Rewards aren't available here yet": "المكافآت لسه مش متاحة هنا",
  "This reward isn't available": "المكافأة دي مش متاحة دلوقتي",
  "This reward needs a higher level": "المكافأة دي محتاجة مستوى أعلى",
  "You've already used this reward as many times as it allows": "استخدمت المكافأة دي أكتر عدد مسموح بيه",
  "Not enough tokens": "التوكنز مش كفاية",
  "Send an idempotency key": "حصلت مشكلة. جرّب تاني",
  "That push token doesn't look right": "معرفناش نفعّل الإشعارات على الموبايل ده",
  "platform must be ios or android": "معرفناش نفعّل الإشعارات على الموبايل ده",
  "push is true or false": "حصلت مشكلة. جرّب تاني",
  "Allow notifications on this phone first": "فعّل الإشعارات من الموبايل الأول",
  "Pick notification kinds to mute": "حصلت مشكلة. جرّب تاني",
  "Quiet hours are minutes after midnight, 0 to 1439": "اختار ساعات الهدوء تاني",
  "Redemption not found": "المكافأة دي مش موجودة",
  "This reward was already used": "المكافأة دي اتستخدمت خلاص",
  "Card not found": "الكارت ده مش محفوظ",
};

/**
 * Guest app accounts, per brand (the brand's organization owns the customer):
 *   POST /public/brands/:slug/sign-in        { phone, channel?, lang? }  → a code by SMS/WhatsApp (test mode: testCode)
 *   POST /public/brands/:slug/sign-in/verify { phone, code }            → { token, customer, isNew }
 *   GET  /public/brands/:slug/me                                         → { customer }
 *   PUT  /public/brands/:slug/me             { name?, email? }           → { customer }
 *   POST /public/brands/:slug/sign-out
 *   GET  /public/brands/:slug/me/loyalty                                 → the guest's XP, level, rank, tokens, streak
 *   GET  /public/brands/:slug/me/loyalty/rewards                         → the marketplace, with what they can take
 *   GET  /public/brands/:slug/me/loyalty/redemptions                     → their rewards, newest first
 *   POST /public/brands/:slug/me/loyalty/redemptions   { rewardId, idempotencyKey } → tokens held for 15 minutes
 *   POST /public/brands/:slug/me/loyalty/redemptions/:id/cancel          → tokens back
 *   GET  /public/brands/:slug/me/loyalty/achievements                    → badges with progress; POST …/achievements/seen { ids }
 *   GET  /public/brands/:slug/me/loyalty/challenges                      → live challenges with step progress; POST …/challenges/seen { ids }
 *   GET  /public/brands/:slug/me/loyalty/notifications                   → { unread, notifications } newest first; POST …/notifications/read { ids | all: true }
 *   GET  /public/brands/:slug/me/loyalty/notification-prefs              → { push, muted, quietStart, quietEnd }; PUT the same to change them
 *   POST /public/brands/:slug/me/loyalty/push      { token, platform, lang } → pushes on (consent) for this phone
 *   POST /public/brands/:slug/me/loyalty/push/off  { token? }               → pushes off; the inbox carries on
 *   GET    /public/brands/:slug/me/cards                                 → { cards } saved for online payment, last used first
 *   DELETE /public/brands/:slug/me/cards/:id                             → takes one off the account
 * The app sends the token as Authorization: Bearer. Every answer is no-store.
 */
export function registerPublicAccountRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;
  const config = deps.signIn ?? {};

  const brandOrg = async (c: Ctx): Promise<string> => {
    const slug = c.req.param("slug") ?? "";
    if (!/^[a-z0-9-]{1,64}$/.test(slug)) throw Object.assign(new Error("Brand not found"), { status: 404 });
    const [b] = await db
      .select({ organizationId: brands.organizationId, status: organizations.status })
      .from(brands)
      .innerJoin(organizations, eq(organizations.id, brands.organizationId))
      // Case-insensitive: some brands were saved with a capital letter ("Mabroom") before slugs were checked.
      .where(sql`lower(${brands.slug}) = ${slug}`);
    if (!b || b.status !== "active") throw Object.assign(new Error("Brand not found"), { status: 404 });
    return b.organizationId;
  };

  const lang = (c: Ctx, body?: { lang?: unknown }) => (body?.lang === "en" || c.req.query("lang") === "en" ? "en" : "ar");

  const service = async <T>(c: Ctx, body: { lang?: unknown } | undefined, fn: () => Promise<T>): Promise<T> => {
    c.header("Cache-Control", "no-store");
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status && status >= 400 && status < 600 && status !== 500) {
        const message = (err as Error).message;
        throw new HTTPException(status as ContentfulStatusCode, { message: lang(c, body) === "en" ? message : (AR[message] ?? "حصلت مشكلة. جرّب تاني") });
      }
      throw err;
    }
  };

  const json = async (c: Ctx): Promise<Record<string, unknown>> => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!b || typeof b !== "object") throw Object.assign(new Error("Send a JSON body"), { status: 400 });
    return b;
  };

  const bearer = (c: Ctx) => c.req.header("authorization")?.match(/^Bearer (.+)$/i)?.[1] ?? null;

  const signedIn = async (c: Ctx, orgId: string) => {
    const who = await resolveCustomer(db, orgId, bearer(c));
    if (!who) throw Object.assign(new Error("Sign in again"), { status: 401 });
    return who;
  };

  app.post("/public/brands/:slug/sign-in", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => undefined);
    return service(c, b, async () => {
      const body = b ?? (await json(c));
      const orgId = await brandOrg(c);
      const ip = c.req.header("cf-connecting-ip") ?? null;
      return c.json(await startSignIn(db, config, orgId, body, ip));
    });
  });

  app.post("/public/brands/:slug/sign-in/verify", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => undefined);
    return service(c, b, async () => {
      const body = b ?? (await json(c));
      const orgId = await brandOrg(c);
      return c.json(await verifySignIn(db, orgId, body));
    });
  });

  app.get("/public/brands/:slug/me", (c) =>
    service(c, undefined, async () => {
      const who = await signedIn(c, await brandOrg(c));
      return c.json({ customer: who.customer });
    }),
  );

  app.put("/public/brands/:slug/me", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => undefined);
    return service(c, b, async () => {
      const body = b ?? (await json(c));
      const who = await signedIn(c, await brandOrg(c));
      return c.json({ customer: await updateCustomer(db, who.customer.id, body) });
    });
  });

  /** Cards kept by the payment provider for this guest (none while online payment is off). */
  app.get("/public/brands/:slug/me/cards", (c) =>
    service(c, undefined, async () => {
      const who = await signedIn(c, await brandOrg(c));
      const provider = deps.payments?.provider.name;
      return c.json({ cards: provider ? await guestCards(db, who.customer.id, provider) : [] });
    }),
  );

  app.delete("/public/brands/:slug/me/cards/:id", (c) =>
    service(c, undefined, async () => {
      const who = await signedIn(c, await brandOrg(c));
      await removeCard(db, who.customer.id, c.req.param("id"));
      return c.json({ ok: true });
    }),
  );

  /** The signed-in guest of a brand whose organization runs Crumb Loyalty, and the brand's program. */
  const loyaltyGuest = async (c: Ctx) => {
    const orgId = await brandOrg(c);
    const who = await signedIn(c, orgId);
    if (!(await activeModules(db, orgId)).includes("loyalty")) throw Object.assign(new Error("Rewards aren't available here yet"), { status: 404 });
    const [brand] = await db.select({ id: brands.id, currency: brands.currency }).from(brands).where(sql`lower(${brands.slug}) = ${c.req.param("slug")}`);
    const programId = brand ? await programForBrand(db, brand.id) : null;
    if (!programId) throw Object.assign(new Error("Rewards aren't available here yet"), { status: 404 });
    return { orgId, programId, customerId: who.customer.id, currency: brand?.currency ?? "EGP" };
  };

  app.get("/public/brands/:slug/me/loyalty", (c) =>
    service(c, undefined, async () => {
      const g = await loyaltyGuest(c);
      await db.transaction((tx) => settleWallet(tx as unknown as Db, g.programId, g.customerId));
      const summary = await loyaltySummary(db, g.programId, g.customerId);
      return c.json({ currency: g.currency, ...summary });
    }),
  );

  const shown = (r: Awaited<ReturnType<typeof guestRedemptions>>[number]) => ({
    id: r.id,
    name: r.reward.name,
    kind: r.reward.kind,
    valueMinor: r.reward.valueMinor,
    minOrderMinor: r.reward.minOrderMinor,
    tokens: r.tokens,
    state: r.state,
    code: r.code,
    reservedUntil: r.reservedUntil,
    createdAt: r.createdAt,
  });

  app.get("/public/brands/:slug/me/loyalty/rewards", (c) =>
    service(c, undefined, async () => {
      const g = await loyaltyGuest(c);
      await db.transaction((tx) => settleWallet(tx as unknown as Db, g.programId, g.customerId));
      return c.json(await guestRewards(db, g.programId, g.customerId));
    }),
  );

  app.get("/public/brands/:slug/me/loyalty/redemptions", (c) =>
    service(c, undefined, async () => {
      const g = await loyaltyGuest(c);
      await db.transaction((tx) => settleWallet(tx as unknown as Db, g.programId, g.customerId));
      return c.json({ redemptions: (await guestRedemptions(db, g.programId, g.customerId)).map(shown) });
    }),
  );

  app.post("/public/brands/:slug/me/loyalty/redemptions", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => undefined);
    return service(c, b, async () => {
      const body = b ?? (await json(c));
      const g = await loyaltyGuest(c);
      const r = await db.transaction((tx) => reserveReward(tx as unknown as Db, g.programId, g.customerId, String(body.rewardId ?? ""), String(body.idempotencyKey ?? ""), new Date(), { kind: "system", id: "guest-app" }));
      return c.json({ redemption: shown(r) }, 201);
    });
  });

  app.post("/public/brands/:slug/me/loyalty/redemptions/:id/cancel", (c) =>
    service(c, undefined, async () => {
      const g = await loyaltyGuest(c);
      const r = await db.transaction((tx) => cancelRedemption(tx as unknown as Db, g.programId, c.req.param("id"), { customerId: g.customerId, reason: "Guest cancelled" }, new Date(), { kind: "system", id: "guest-app" }));
      return c.json({ redemption: shown(r) });
    }),
  );

  app.get("/public/brands/:slug/me/loyalty/achievements", (c) =>
    service(c, undefined, async () => {
      const g = await loyaltyGuest(c);
      return c.json({ achievements: await guestAchievements(db, g.programId, g.customerId) });
    }),
  );

  /** The app showed the celebration for these unlocks, so it won't again. */
  app.post("/public/brands/:slug/me/loyalty/achievements/seen", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => undefined);
    return service(c, b, async () => {
      const g = await loyaltyGuest(c);
      const ids = Array.isArray(b?.ids) ? b.ids.filter((x): x is string => typeof x === "string").slice(0, 100) : [];
      await markAchievementsSeen(db, g.programId, g.customerId, ids);
      return c.json({ ok: true });
    });
  });

  app.get("/public/brands/:slug/me/loyalty/challenges", (c) =>
    service(c, undefined, async () => {
      const g = await loyaltyGuest(c);
      return c.json({ challenges: await guestChallenges(db, g.programId, g.customerId) });
    }),
  );

  /** The app showed the celebration for these completed challenges. */
  app.post("/public/brands/:slug/me/loyalty/challenges/seen", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => undefined);
    return service(c, b, async () => {
      const g = await loyaltyGuest(c);
      const ids = Array.isArray(b?.ids) ? b.ids.filter((x): x is string => typeof x === "string").slice(0, 100) : [];
      await markChallengesSeen(db, g.programId, g.customerId, ids);
      return c.json({ ok: true });
    });
  });

  app.get("/public/brands/:slug/me/loyalty/notifications", (c) =>
    service(c, undefined, async () => {
      const g = await loyaltyGuest(c);
      return c.json(await guestNotices(db, g.programId, g.customerId));
    }),
  );

  /** The guest opened these notices (ids), or the whole inbox (all: true). */
  app.post("/public/brands/:slug/me/loyalty/notifications/read", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => undefined);
    return service(c, b, async () => {
      const g = await loyaltyGuest(c);
      const ids = b?.all === true ? "all" : Array.isArray(b?.ids) ? b.ids.filter((x): x is string => typeof x === "string").slice(0, 100) : [];
      await readNotices(db, g.programId, g.customerId, ids);
      return c.json({ ok: true });
    });
  });

  app.get("/public/brands/:slug/me/loyalty/notification-prefs", (c) =>
    service(c, undefined, async () => {
      const g = await loyaltyGuest(c);
      return c.json({ prefs: await noticePrefs(db, g.programId, g.customerId) });
    }),
  );

  app.put("/public/brands/:slug/me/loyalty/notification-prefs", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => undefined);
    return service(c, b, async () => {
      const body = b ?? (await json(c));
      const g = await loyaltyGuest(c);
      // Turning pushes on goes through POST …/push, which brings the phone's token with the consent.
      if (body.push === true) throw Object.assign(new Error("Allow notifications on this phone first"), { status: 400 });
      const { lang: _lang, push, ...rest } = body;
      if (push === false) await pushOff(db, g.programId, g.customerId, null);
      return c.json({ prefs: await saveNoticePrefs(db, g.programId, g.customerId, rest) });
    });
  });

  /** The guest allowed notifications on this phone: its push token, and their consent. */
  app.post("/public/brands/:slug/me/loyalty/push", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => undefined);
    return service(c, b, async () => {
      const body = b ?? (await json(c));
      const g = await loyaltyGuest(c);
      return c.json({ prefs: await registerDevice(db, g.programId, g.customerId, body) });
    });
  });

  app.post("/public/brands/:slug/me/loyalty/push/off", async (c) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => undefined);
    return service(c, b, async () => {
      const g = await loyaltyGuest(c);
      const token = typeof b?.token === "string" ? b.token : null;
      return c.json({ prefs: await pushOff(db, g.programId, g.customerId, token) });
    });
  });

  app.post("/public/brands/:slug/sign-out", (c) =>
    service(c, undefined, async () => {
      const orgId = await brandOrg(c);
      const who = await resolveCustomer(db, orgId, bearer(c));
      if (who) await signOutCustomer(db, who.tokenHash);
      return c.json({ ok: true });
    }),
  );
}
