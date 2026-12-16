import type { MenuSnapshot } from "@menu/core";
import { config } from "./config";

/** One branch as GET /api/public/brands/:slug/branches lists it. */
export interface PublicBranch {
  id: string;
  name: { en: string; ar: string };
  /** The branch's menu token: the same key the web menu uses for /m/:token/menu.json and orders. */
  token: string;
  phone: string | null;
  whatsapp: string | null;
  hours: { en: string | null; ar: string | null };
  location: { lat: number; lng: number } | null;
  zones: boolean;
}

export interface BrandBranches {
  brand: { slug: string; name: { en: string; ar: string }; currency: string; defaultLocale: string };
  branches: PublicBranch[];
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, body?.error ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export const fetchBranches = () => getJson<BrandBranches>(`${config.apiBaseUrl}/public/brands/${encodeURIComponent(config.brandSlug)}/branches`);

/** Which branch delivers to a pin, and for how much (delivery zones; free everywhere until a branch has zones). */
export interface DeliveryMatch {
  deliverable: boolean;
  branchId: string | null;
  zone: { id: string; nameEn: string; nameAr: string } | null;
  deliveryFee: number | null;
  minOrder: number | null;
  freeOver: number | null;
  distanceM: number | null;
}

export const fetchDelivery = async (point: { lat: number; lng: number }) =>
  (await getJson<BrandBranches & { delivery: DeliveryMatch }>(`${config.apiBaseUrl}/public/brands/${encodeURIComponent(config.brandSlug)}/branches?lat=${point.lat}&lng=${point.lng}`)).delivery;

export const fetchMenu = (token: string) => getJson<MenuSnapshot>(`${config.guestBaseUrl}/m/${encodeURIComponent(token)}/menu.json`);

/** Dish photos are served by the guest worker under /media; the snapshot keeps them relative. */
export const absolute = (url: string | null | undefined) => (!url ? null : /^https?:/.test(url) ? url : `${config.guestBaseUrl}${url}`);

/** What the guest app sends to order or quote: dishes and options by id, never prices. */
export interface GuestOrderBody {
  lang: "ar" | "en";
  channel: "delivery" | "pickup";
  customer?: { name: string; phone: string };
  address?: { text: string; area: string | null; lat: number | null; lng: number | null; notes: string | null } | null;
  items: { itemId: string; quantity: number; optionIds: string[] }[];
  notes?: string | null;
  /** A discount reward the signed-in guest is holding, spent on this order. */
  redemptionId?: string | null;
  /** online: the guest pays first (card, Apple Pay or wallet), and the order goes in once paid. */
  payment?: "cash" | "online";
  /** How the guest pays online, one of the quote's payMethods. */
  method?: PayMethod;
  /** Card: one of the guest's saved cards (fetchCards), paid with without typing it. */
  cardId?: string | null;
  /** Where the payment page sends the guest back: mabroom://payment for the app. */
  returnTo?: "app" | "web";
}

export interface Quote {
  subtotal: number;
  /** The reward taken off the food (0 or missing without one; older servers leave it out). */
  discount?: number;
  deliveryFee: number;
  total: number;
  deliverable: boolean;
  /** Why it can't go yet (outside the area, under the minimum), in the guest's language. */
  message?: string;
  /** Why the reward sent can't be used on this order; the order can still go without it. */
  rewardMessage?: string;
  /** The branch takes online payment (card, wallet, Apple Pay). Older servers leave it out. */
  payOnline?: boolean;
  /** The ways to pay online that are set up, in the order to list them. */
  payMethods?: PayMethod[];
}

export type PayMethod = "card" | "apple_pay" | "wallet";

/** POST /order with payment online: nothing is ordered until the guest pays on checkoutUrl. */
export interface PaymentStarted {
  paymentId: string;
  checkoutUrl: string;
  /** Card and Apple Pay: the keys for Paymob's own checkout (its native SDK in the app). */
  embed?: { provider: string; publicKey: string; clientSecret: string };
  total: number;
}

/** GET /api/public/payments/:id: how the online payment went, and the order once paid. */
export interface PaymentState {
  state: "pending" | "paid" | "failed" | "refunded";
  total: number;
  order: { number: string; total: number; placedAt: string; trackToken: string | null } | null;
}

export interface Placed {
  number: string;
  subtotal: number;
  discount?: number;
  deliveryFee: number;
  total: number;
  placedAt: string;
  /** Opens GET /api/track/:token: delivery orders once the branch runs Dispatch. Older servers leave it out. */
  trackToken?: string | null;
}

/** Problems come back in the guest's language; null means no connection or no message. */
export type Posted<T> = { ok: true; data: T } | { ok: false; status: number; error: string | null };

async function post<T>(path: string, body: unknown, token?: string | null): Promise<Posted<T>> {
  try {
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
    // The sign-in token, so a loyalty reward on the order can be spent (the guest worker passes it on).
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch(`${config.guestBaseUrl}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (res.ok && json) return { ok: true, data: json };
    return { ok: false, status: res.status, error: json?.error ?? null };
  } catch {
    return { ok: false, status: 0, error: null };
  }
}

/** Through the guest worker, like the web checkout: it checks the branch takes orders and limits each connection. */
export const quoteOrder = (token: string, body: GuestOrderBody, session?: string | null) => post<Quote>(`/m/${encodeURIComponent(token)}/order/quote`, body, session);
export const placeOrder = (token: string, body: GuestOrderBody, session?: string | null) => post<Placed>(`/m/${encodeURIComponent(token)}/order`, body, session);
export const startPayment = (token: string, body: GuestOrderBody, method: PayMethod, session?: string | null, cardId?: string | null) =>
  post<PaymentStarted>(`/m/${encodeURIComponent(token)}/order`, { ...body, payment: "online", method, returnTo: "app", ...(cardId ? { cardId } : {}) }, session);
export const fetchPayment = (id: string, lang: "ar" | "en") => getJson<PaymentState>(`${config.apiBaseUrl}/public/payments/${encodeURIComponent(id)}?lang=${lang}`);

/* ----- live tracking: GET /api/track/:token, mirrors TrackingView in apps/api/src/dispatch-track.ts ----- */

export type TrackStatus = "confirmed" | "preparing" | "ready" | "driver_assigned" | "on_the_way" | "arriving" | "arrived" | "delivered" | "failed" | "cancelled";
export type TrackNotice = "delayed" | "driver_trying_to_reach_you" | "driver_cant_find_you" | "unexpected_delay" | "other_delivery_first" | "location_unavailable" | "confirming_location" | "share_location" | "coming";

export interface Tracking {
  brand: { currency: string };
  branch: { name: { en: string; ar: string }; phone: string | null; whatsapp: string | null };
  order: { number: string; placedAt: string; items: { name: string; quantity: number; options: string[] }[]; total: number; payment: { kind: "paid" | "cash" | "card"; amountDue: number } | null };
  status: TrackStatus;
  step: number;
  timeline: TrackStatus[];
  notices: TrackNotice[];
  eta: { earliest: string; latest: string } | null;
  deliveredAt: string | null;
  driver: { firstName: string | null; vehicle: "motorbike" | "car" | "bicycle" | "on_foot"; phone: string | null } | null;
  pin: string | null;
  updatedAt: string;
}

/** The order's end states: nothing more will change. */
export const FINAL: readonly TrackStatus[] = ["delivered", "failed", "cancelled"];

export const fetchTracking = (token: string, reload: boolean) => getJson<Tracking>(`${config.apiBaseUrl}/track/${encodeURIComponent(token)}${reload ? "?reload=1" : ""}`);

/** The WebSocket that says { type: "changed" } whenever the order moves. */
export const trackingSocketUrl = (token: string) => `${config.apiBaseUrl.replace(/^http/, "ws")}/track/${encodeURIComponent(token)}/live`;

/* ----- phone sign-in (POST /public/brands/:slug/sign-in, …/verify, …/me) ----- */

export interface Customer {
  id: string;
  name: string | null;
  /** +20…, as the server stores it. */
  phone: string;
  email: string | null;
}

export interface CodeSent {
  channel: "sms" | "whatsapp" | "test";
  expiresIn: number;
  resendIn: number;
  /** Staging test mode only: no SMS is sent, the app shows the code. */
  testCode?: string;
}

const accountUrl = (path: string) => `${config.apiBaseUrl}/public/brands/${encodeURIComponent(config.brandSlug)}${path}`;

async function sendJson<T>(method: string, url: string, body: unknown, token?: string | null, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal });
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new ApiError(res.status, json?.error ?? `HTTP ${res.status}`);
  return json as T;
}

export const askCode = (phone: string, lang: "ar" | "en", channel?: "sms" | "whatsapp") => sendJson<CodeSent>("POST", accountUrl("/sign-in"), { phone, lang, channel });
export const checkCode = (phone: string, code: string, lang: "ar" | "en") =>
  sendJson<{ token: string; customer: Customer; isNew: boolean }>("POST", accountUrl("/sign-in/verify"), { phone, code, lang });
export const fetchMe = (token: string, lang: "ar" | "en") => sendJson<{ customer: Customer }>("GET", accountUrl(`/me?lang=${lang}`), undefined, token);
export const saveMe = (token: string, body: { name?: string; email?: string }, lang: "ar" | "en") => sendJson<{ customer: Customer }>("PUT", accountUrl("/me"), { ...body, lang }, token);
export const endSession = (token: string) => sendJson<{ ok: true }>("POST", accountUrl("/sign-out"), undefined, token);

/** A card Paymob keeps for the guest (saved with "save card" when paying). Never the card number. */
export interface SavedCard {
  id: string;
  brand: string | null;
  last4: string;
  expMonth: number | null;
  expYear: number | null;
  lastUsedAt: string | null;
}

/** The guest's saved cards, last used first. Empty on servers without them. */
export const fetchCards = (token: string, lang: "ar" | "en") =>
  sendJson<{ cards: SavedCard[] }>("GET", accountUrl(`/me/cards?lang=${lang}`), undefined, token).then(
    (r) => r.cards,
    () => [] as SavedCard[],
  );
export const forgetCard = (token: string, id: string, lang: "ar" | "en") => sendJson<{ ok: true }>("DELETE", accountUrl(`/me/cards/${encodeURIComponent(id)}?lang=${lang}`), undefined, token);

/** A guest's Crumb Loyalty summary (GET /public/brands/:slug/me/loyalty). Money in minor units, XP whole. */
export interface Loyalty {
  currency: string;
  enabled: boolean;
  level: { level: number; maxLevel: number; xp: number; levelXp: number; nextXp: number | null; remaining: number | null };
  rank: { key: string; name: { en: string; ar: string }; color: string; next: { key: string; name: { en: string; ar: string }; fromLevel: number } | null };
  ranks: { key: string; name: { en: string; ar: string }; fromLevel: number; color: string }[];
  tokens: {
    available: number;
    tokenValueMinor: number;
    pendingMinor: number;
    milestoneMinor: number | null;
    progressMinor: number | null;
    nextDropTokens: number | null;
    expiring: { at: string; tokens: number } | null;
  };
  streak: { days: number; today: boolean; activePct: number; nextPct: number; topPct: number; longest: number; freezesLeft: number; qualifyingMinor: number };
  rewardRateBp: number;
  /** The stamp passport (missing from servers before it shipped). Mirrors passportOf in apps/api/src/loyalty-stamps.ts. */
  passport?: Passport;
  history: { orderId: string; orderRef: string | null; day: string; eligibleMinor: number; multiplierPct: number; baseXp: number; xp: number; tokens: number; rewardMinor: number; reversed: boolean }[];
}

export interface Passport {
  piecePoints: number;
  piecesPerStamp: number;
  /** The stamp being filled (1 for the first). */
  stampNumber: number;
  pieces: number;
  pointsIntoPiece: number;
  /** Points still needed for the next piece (more than piecePoints after a refund). */
  pointsToNext: number;
  /** The current stamp's design and the order its pieces appear in; its name stays a mystery. */
  current: { art: string; revealOrder: number[] } | null;
  /** Finished stamps, newest first. */
  book: { number: number; name: { en: string; ar: string } | null; art: string | null; completedAt: string }[];
}

/** Before the program is switched on the API answers { enabled: false } alone (or 404 while the module is off). */
export type LoyaltyAnswer = Loyalty | { enabled: false };

export const fetchLoyalty = (token: string, lang: "ar" | "en", signal?: AbortSignal) => sendJson<LoyaltyAnswer>("GET", accountUrl(`/me/loyalty?lang=${lang}`), undefined, token, signal);

/* ----- rewards marketplace: mirrors guestRewards and the redemption routes in apps/api ----- */

export interface GuestReward {
  id: string;
  /** A discount comes off an online order; product and other rewards are handed over at the till with the code. */
  kind: "discount" | "product" | "other";
  name: { en: string; ar: string };
  description: { en: string; ar: string };
  tokens: number;
  valueMinor: number;
  minOrderMinor: number;
  minLevel: number;
  endsAt: string | null;
  /** Stock left, or null for no limit. */
  left: number | null;
  /** Why the guest can't take it now: used up their limit, level too low, or not enough tokens. */
  blocked: "limit" | "level" | "tokens" | null;
  /** Tokens still needed. */
  short: number;
}

export type RewardsAnswer = { enabled: false } | { enabled: true; tokens: number; level: number; rewards: GuestReward[] };

export interface Redemption {
  id: string;
  name: { en: string; ar: string };
  kind: GuestReward["kind"];
  valueMinor: number;
  minOrderMinor: number;
  tokens: number;
  state: "initiated" | "reserved" | "confirmed" | "fulfilled" | "cancelled" | "expired" | "reversed";
  code: string;
  reservedUntil: string;
  createdAt: string;
}

export const fetchRewards = (token: string, lang: "ar" | "en") => sendJson<RewardsAnswer>("GET", accountUrl(`/me/loyalty/rewards?lang=${lang}`), undefined, token);
export const fetchRedemptions = (token: string, lang: "ar" | "en") => sendJson<{ redemptions: Redemption[] }>("GET", accountUrl(`/me/loyalty/redemptions?lang=${lang}`), undefined, token);
/** Holds the reward's tokens for 15 minutes. The key makes a double tap one redemption. */
export const redeemReward = (token: string, rewardId: string, idempotencyKey: string, lang: "ar" | "en") =>
  sendJson<{ redemption: Redemption }>("POST", accountUrl(`/me/loyalty/redemptions?lang=${lang}`), { rewardId, idempotencyKey, lang }, token);
export const cancelRedemption = (token: string, id: string, lang: "ar" | "en") => sendJson<{ redemption: Redemption }>("POST", accountUrl(`/me/loyalty/redemptions/${encodeURIComponent(id)}/cancel?lang=${lang}`), undefined, token);

/* ----- achievements (badges): mirrors guestAchievements in apps/api/src/loyalty-achievements.ts ----- */

export interface GuestAchievement {
  id: string;
  name: { en: string; ar: string };
  description: { en: string; ar: string };
  /** An emoji. */
  icon: string;
  kind: "orders" | "spend" | "streak" | "level" | "redemptions" | "branches" | "dishes";
  target: number;
  /** Capped at target. Spending counts in minor units. */
  progress: number;
  xpReward: number;
  endsAt: string | null;
  unlockedAt: string | null;
  /** null while locked; false until the app has shown the celebration. */
  seen: boolean | null;
}

export const fetchAchievements = (token: string) => sendJson<{ achievements: GuestAchievement[] }>("GET", accountUrl("/me/loyalty/achievements"), undefined, token);
export const markAchievementsSeen = (token: string, ids: string[]) => sendJson<{ ok: true }>("POST", accountUrl("/me/loyalty/achievements/seen"), { ids }, token);

/* ----- challenges: mirrors guestChallenges in apps/api/src/loyalty-challenges.ts ----- */

export interface GuestChallenge {
  id: string;
  name: { en: string; ar: string };
  description: { en: string; ar: string };
  icon: string;
  /** once: one run between its dates; week (Saturday to Friday) or month: starts over each run. */
  period: "once" | "week" | "month";
  /** Every step must be reached. Spending counts in minor units; category counts items from one menu section. */
  steps: { kind: "orders" | "spend" | "dishes" | "branches" | "category"; target: number; categoryId: string | null; category: { en: string; ar: string } | null; progress: number }[];
  xpReward: number;
  /** The last business day of this run (YYYY-MM-DD), or null for no end. */
  endsOn: string | null;
  /** Done in this run. */
  completedAt: string | null;
  seen: boolean | null;
}

export const fetchChallenges = (token: string) => sendJson<{ challenges: GuestChallenge[] }>("GET", accountUrl("/me/loyalty/challenges"), undefined, token);
export const markChallengesSeen = (token: string, ids: string[]) => sendJson<{ ok: true }>("POST", accountUrl("/me/loyalty/challenges/seen"), { ids }, token);

/* ----- notifications: mirrors guestNotices and noticePrefs in apps/api/src/loyalty-notify.ts ----- */

export type NoticeKind = "tokens" | "level" | "rank" | "badge" | "challenge" | "expiring" | "stamp";
export interface GuestNotice {
  id: string;
  kind: NoticeKind;
  title: { en: string; ar: string };
  body: { en: string; ar: string };
  /** Where a tap goes (link), and what it's about. */
  data: { kind?: NoticeKind; link?: string; ref?: string };
  createdAt: string;
  read: boolean;
}
export interface NoticePrefs {
  /** Pushes on this account: only after the guest allowed them on a phone. */
  push: boolean;
  muted: NoticeKind[];
  /** Minutes after midnight, Cairo time; equal means no quiet hours. */
  quietStart: number;
  quietEnd: number;
}

export const fetchNotices = (token: string) => sendJson<{ unread: number; notifications: GuestNotice[] }>("GET", accountUrl("/me/loyalty/notifications"), undefined, token);
export const readNotices = (token: string, ids: string[] | "all") => sendJson<{ ok: true }>("POST", accountUrl("/me/loyalty/notifications/read"), ids === "all" ? { all: true } : { ids }, token);
export const fetchNoticePrefs = (token: string) => sendJson<{ prefs: NoticePrefs }>("GET", accountUrl("/me/loyalty/notification-prefs"), undefined, token);
export const saveNoticePrefs = (token: string, prefs: Partial<Omit<NoticePrefs, "push">> & { push?: false }, lang: "ar" | "en") =>
  sendJson<{ prefs: NoticePrefs }>("PUT", accountUrl("/me/loyalty/notification-prefs"), { ...prefs, lang }, token);
/** The guest allowed notifications on this phone: its push address, which is also their consent. */
export const allowLoyaltyPush = (token: string, push: { token: string; platform: "ios" | "android"; lang: "ar" | "en" }) =>
  sendJson<{ prefs: NoticePrefs }>("POST", accountUrl("/me/loyalty/push"), push, token);
export const stopLoyaltyPush = (token: string, pushToken: string | null, lang: "ar" | "en") =>
  sendJson<{ prefs: NoticePrefs }>("POST", accountUrl("/me/loyalty/push/off"), { token: pushToken, lang }, token);
