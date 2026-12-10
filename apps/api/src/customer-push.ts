import { and, count, eq, inArray, isNull } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { trackingView, type TrackingView } from "./dispatch-track";

const { dispatchCustomerPush, dispatchDeliveryTasks } = schema;

/**
 * Telling a guest their order moved, when the guest app isn't open: a push notification (Expo's
 * push service, which reaches both iOS and Android) and, on iOS, the order's Live Activity on the
 * Lock Screen and in the Dynamic Island (APNs directly; Expo's service can't send those).
 *
 * The app registers with the order's tracking token (POST /track/:token/push). After each committed
 * dispatch change, pushTaskChanges() works out the customer-facing status of the orders it touched
 * and sends only to addresses that haven't heard that status yet.
 */

export type PushKind = "expo" | "live_activity";
type Status = TrackingView["status"];

/** How messages leave. Real ones talk to Expo and APNs; tests pass a recorder. */
export interface PushSender {
  expo(messages: ExpoMessage[]): Promise<ExpoTicket[]>;
  /** Null when APNs isn't set up here (no key): Live Activities then only update while the app is open. */
  liveActivity: ((token: string, payload: LiveActivityPayload) => Promise<"ok" | "gone" | "error">) | null;
}

export interface ExpoMessage {
  to: string;
  title?: string;
  body?: string;
  data: Record<string, unknown>;
  sound?: "default";
  channelId?: string;
  priority?: "high" | "default";
  /** Data-only: wakes the app (Android draws its live notification) without showing anything itself. */
  _contentAvailable?: boolean;
}
export type ExpoTicket = { status: "ok" } | { status: "error"; details?: { error?: string } };

export interface LiveActivityPayload {
  aps: {
    timestamp: number;
    event: "update" | "end";
    "content-state": { name: string; props: string };
    "dismissal-date"?: number;
    "stale-date"?: number;
    alert?: { title: string; body: string };
    sound?: "default";
  };
}

/** The app's Live Activity, as named in apps/guest-app (createLiveActivity). */
export const LIVE_ACTIVITY_NAME = "OrderActivity";

const FINAL: readonly Status[] = ["delivered", "failed", "cancelled"];
/** Worth a sound and a banner; the rest only move the Live Activity or the Android live notification. */
const LOUD: readonly Status[] = ["on_the_way", "arriving", "arrived", "delivered", "failed", "cancelled"];

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/* ------------------------------------------------------------------ register */

const EXPO_TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,100}\]$/;
const APNS_TOKEN = /^[0-9a-fA-F]{32,400}$/;
/** Several phones can follow one order (shared with family); a cap keeps a token from being farmed. */
const MAX_PER_TASK = 8;

/** Saves (or refreshes) where to tell this order's guest. Body: { kind, platform, token, lang }. */
export async function registerCustomerPush(db: Db, task: { id: string; organizationId: string }, body: Record<string, unknown>): Promise<{ registered: true }> {
  const kind = body.kind;
  const platform = body.platform;
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (kind !== "expo" && kind !== "live_activity") throw fail(400, "kind must be expo or live_activity");
  if (platform !== "ios" && platform !== "android") throw fail(400, "platform must be ios or android");
  if (kind === "live_activity" && platform !== "ios") throw fail(400, "Live Activities are iOS only");
  if (!(kind === "expo" ? EXPO_TOKEN : APNS_TOKEN).test(token)) throw fail(400, "That push token doesn't look right");
  const lang = body.lang === "en" ? "en" : "ar";

  const [have] = await db.select({ n: count() }).from(dispatchCustomerPush).where(eq(dispatchCustomerPush.deliveryTaskId, task.id));
  const [same] = await db.select({ id: dispatchCustomerPush.id }).from(dispatchCustomerPush).where(and(eq(dispatchCustomerPush.deliveryTaskId, task.id), eq(dispatchCustomerPush.kind, kind), eq(dispatchCustomerPush.token, token)));
  if (!same && (have?.n ?? 0) >= MAX_PER_TASK) throw fail(429, "Too many phones are following this order");
  await db
    .insert(dispatchCustomerPush)
    .values({ organizationId: task.organizationId, deliveryTaskId: task.id, kind, platform, token, lang })
    .onConflictDoUpdate({ target: [dispatchCustomerPush.deliveryTaskId, dispatchCustomerPush.kind, dispatchCustomerPush.token], set: { lang, platform, disabledAt: null, updatedAt: new Date() } });
  return { registered: true };
}

/* ------------------------------------------------------------------ words */

const TITLES: Record<"ar" | "en", Record<Status, string>> = {
  en: {
    confirmed: "Order received",
    preparing: "In the kitchen",
    ready: "Ready, driver on the way to pick it up",
    driver_assigned: "Driver assigned",
    on_the_way: "On the way to you",
    arriving: "Almost there",
    arrived: "The driver is at your door",
    delivered: "Delivered. Enjoy!",
    failed: "We couldn't deliver it",
    cancelled: "Order cancelled",
  },
  ar: {
    confirmed: "الطلب وصل",
    preparing: "في المطبخ",
    ready: "جاهز، والطيار جاي ياخده",
    driver_assigned: "الطيار اتحدد",
    on_the_way: "في الطريق ليك",
    arriving: "قرّب يوصل",
    arrived: "الطيار على الباب",
    delivered: "وصل. بالهنا والشفا!",
    failed: "معرفناش نوصّله",
    cancelled: "الطلب اتلغى",
  },
};

const clock = (iso: string, lang: "ar" | "en") =>
  new Date(iso).toLocaleTimeString(lang === "ar" ? "ar-EG" : "en-GB", { hour: "numeric", minute: "2-digit", timeZone: "Africa/Cairo" });

/** The second line: when it arrives, who brings it, or what to do. */
export function pushBody(v: TrackingView, lang: "ar" | "en"): string {
  const name = v.driver?.firstName;
  if (v.status === "arrived") return lang === "ar" ? "انزل استلم طلبك." : "Head down to get your order.";
  if (v.status === "delivered") return lang === "ar" ? `طلب ${v.order.number}` : `Order ${v.order.number}`;
  if (v.status === "failed" || v.status === "cancelled") return lang === "ar" ? "كلّم الفرع لو محتاج مساعدة." : "Call the branch if you need help.";
  const parts: string[] = [];
  if (v.eta) parts.push(lang === "ar" ? `هيوصل بين ${clock(v.eta.earliest, "ar")} و${clock(v.eta.latest, "ar")}` : `Arriving ${clock(v.eta.earliest, "en")} to ${clock(v.eta.latest, "en")}`);
  if (name && (v.status === "on_the_way" || v.status === "arriving")) parts.push(lang === "ar" ? `${name} جايبلك الطلب` : `${name} is bringing it`);
  return parts.join(" · ") || (lang === "ar" ? `طلب ${v.order.number}` : `Order ${v.order.number}`);
}

/**
 * What the Live Activity and the Android live notification draw. Words come ready in the guest's
 * language: the widget can't look anything up.
 */
export function liveProps(v: TrackingView, lang: "ar" | "en") {
  return {
    number: v.order.number,
    status: v.status,
    title: TITLES[lang][v.status],
    body: pushBody(v, lang),
    step: v.step,
    steps: v.timeline.length,
    etaEarliest: v.eta?.earliest ?? null,
    etaLatest: v.eta?.latest ?? null,
    driver: v.driver?.firstName ?? null,
    pin: v.pin,
    rtl: lang === "ar",
  };
}

/* ------------------------------------------------------------------ send */

/**
 * After a committed change: for each order touched that someone follows, send its new status to
 * the addresses that haven't had it. Reads and marks in the database now; the network sends are
 * returned as a promise the caller can leave running (waitUntil), since the connection closes
 * with the response.
 */
export async function pushTaskChanges(db: Db, sender: PushSender, taskIds: string[], now = new Date()): Promise<{ sends: Promise<void> }> {
  const none = { sends: Promise.resolve() };
  if (!taskIds.length) return none;
  const subs = await db
    .select()
    .from(dispatchCustomerPush)
    .where(and(inArray(dispatchCustomerPush.deliveryTaskId, taskIds), isNull(dispatchCustomerPush.disabledAt)));
  if (!subs.length) return none;

  const sends: (() => Promise<void>)[] = [];
  const expoOut: { sub: (typeof subs)[number]; message: ExpoMessage }[] = [];
  for (const taskId of new Set(subs.map((s) => s.deliveryTaskId))) {
    const [task] = await db.select().from(dispatchDeliveryTasks).where(eq(dispatchDeliveryTasks.id, taskId));
    if (!task) continue;
    const view = await trackingView(db, task, now);
    const mine = subs.filter((s) => s.deliveryTaskId === taskId && s.lastStatus !== view.status);
    if (!mine.length) continue;
    await db.update(dispatchCustomerPush).set({ lastStatus: view.status, updatedAt: now }).where(inArray(dispatchCustomerPush.id, mine.map((s) => s.id)));
    const final = FINAL.includes(view.status);
    const loud = LOUD.includes(view.status);
    // A phone with a Live Activity for this order sees it move there; a banner on top would be noise.
    const hasActivity = !!sender.liveActivity && mine.some((s) => s.kind === "live_activity");

    for (const sub of mine) {
      const lang = sub.lang === "en" ? "en" : "ar";
      const props = liveProps(view, lang);
      const title = TITLES[lang][view.status];
      const body = pushBody(view, lang);
      const url = `mabroom://order/${encodeURIComponent(view.order.number)}`;
      if (sub.kind === "live_activity" && sender.liveActivity) {
        const send = sender.liveActivity;
        const ts = Math.floor(now.getTime() / 1000);
        const payload: LiveActivityPayload = {
          aps: {
            timestamp: ts,
            event: final ? "end" : "update",
            "content-state": { name: LIVE_ACTIVITY_NAME, props: JSON.stringify(props) },
            ...(final ? { "dismissal-date": ts + 30 * 60 } : { "stale-date": ts + 45 * 60 }),
            ...(loud ? { alert: { title, body }, sound: "default" as const } : {}),
          },
        };
        sends.push(async () => {
          const r = await send(sub.token, payload);
          if (r === "gone") await markGone(db, sub.id).catch(() => undefined);
        });
      } else if (sub.kind === "expo") {
        if (sub.platform === "ios" && hasActivity && !final) continue;
        // Android draws its own live notification from the data; iOS (or a phone that can't) gets a banner.
        const data = { kind: "order", url, live: props };
        expoOut.push({
          sub,
          message:
            sub.platform === "android"
              ? { to: sub.token, data: { ...data, title, body, loud }, priority: "high", _contentAvailable: true }
              : { to: sub.token, title, body, data, sound: loud ? "default" : undefined, priority: loud ? "high" : "default" },
        });
      }
    }
  }
  if (expoOut.length) {
    sends.push(async () => {
      const tickets = await sender.expo(expoOut.map((e) => e.message));
      const gone = expoOut.filter((_, i) => tickets[i]?.status === "error" && (tickets[i] as { details?: { error?: string } }).details?.error === "DeviceNotRegistered");
      for (const g of gone) await markGone(db, g.sub.id).catch(() => undefined);
    });
  }
  // Marking a gone address needs the database, so it only happens when the caller waits (tests, local).
  return { sends: Promise.all(sends.map((s) => s().catch((e) => console.error(`Customer push failed: ${(e as Error).message}`)))).then(() => undefined) };
}

const markGone = (db: Db, id: number) => db.update(dispatchCustomerPush).set({ disabledAt: new Date() }).where(eq(dispatchCustomerPush.id, id));

/** For liveChanges(): sends customer pushes after each committed change, when push is set up. */
export const customerPushAfter = (db: Db, sender: PushSender | undefined) => (sender ? (taskIds: string[]) => pushTaskChanges(db, sender, taskIds) : undefined);

/* ------------------------------------------------------------------ real senders */

export interface PushConfig {
  /** Expo access token, only if the Expo project turned on "enhanced security for push". */
  expoAccessToken?: string;
  apns?: { teamId: string; keyId: string; privateKey: string; bundleId: string; production: boolean };
}

/** Reads the push settings from the Worker's secrets. APNs needs all three of team, key id and key. */
export function pushConfigFromEnv(env: Record<string, string | undefined>): PushConfig {
  const apns =
    env.APNS_TEAM_ID && env.APNS_KEY_ID && env.APNS_PRIVATE_KEY
      ? { teamId: env.APNS_TEAM_ID, keyId: env.APNS_KEY_ID, privateKey: env.APNS_PRIVATE_KEY, bundleId: env.APNS_BUNDLE_ID || "com.mabroom.guest", production: env.APNS_ENV !== "sandbox" }
      : undefined;
  return { expoAccessToken: env.EXPO_ACCESS_TOKEN || undefined, apns };
}

export function pushSender(config: PushConfig, fetcher: typeof fetch = fetch): PushSender {
  return {
    async expo(messages) {
      const tickets: ExpoTicket[] = [];
      // Expo takes at most 100 messages a request.
      for (let i = 0; i < messages.length; i += 100) {
        const res = await fetcher("https://exp.host/--/api/v2/push/send", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json", ...(config.expoAccessToken ? { authorization: `Bearer ${config.expoAccessToken}` } : {}) },
          body: JSON.stringify(messages.slice(i, i + 100)),
        });
        if (!res.ok) throw new Error(`Expo push answered ${res.status}`);
        tickets.push(...(((await res.json()) as { data?: ExpoTicket[] }).data ?? []));
      }
      return tickets;
    },
    liveActivity: config.apns ? apnsLiveActivity(config.apns, fetcher) : null,
  };
}

function apnsLiveActivity(apns: NonNullable<PushConfig["apns"]>, fetcher: typeof fetch) {
  let jwt: { token: string; at: number } | null = null;
  // Apple wants the provider token refreshed between 20 and 60 minutes.
  const providerToken = async () => {
    if (!jwt || Date.now() - jwt.at > 40 * 60_000) jwt = { token: await signApnsJwt(apns.teamId, apns.keyId, apns.privateKey), at: Date.now() };
    return jwt.token;
  };
  return async (token: string, payload: LiveActivityPayload): Promise<"ok" | "gone" | "error"> => {
    const host = apns.production ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com";
    const res = await fetcher(`${host}/3/device/${token}`, {
      method: "POST",
      headers: {
        authorization: `bearer ${await providerToken()}`,
        "apns-push-type": "liveactivity",
        "apns-topic": `${apns.bundleId}.push-type.liveactivity`,
        "apns-priority": payload.aps.alert ? "10" : "5",
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (res.ok) return "ok";
    if (res.status === 410 || res.status === 400) {
      const reason = ((await res.json().catch(() => ({}))) as { reason?: string }).reason;
      if (res.status === 410 || reason === "BadDeviceToken") return "gone";
      console.error(`APNs refused a Live Activity update: ${res.status} ${reason ?? ""}`);
      return "error";
    }
    console.error(`APNs answered ${res.status}`);
    return "error";
  };
}

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** The ES256 provider token APNs asks for, signed with the .p8 key from the Apple Developer account. */
export async function signApnsJwt(teamId: string, keyId: string, pem: string, now = Date.now()): Promise<string> {
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const enc = new TextEncoder();
  const head = b64url(enc.encode(JSON.stringify({ alg: "ES256", kid: keyId })));
  const claims = b64url(enc.encode(JSON.stringify({ iss: teamId, iat: Math.floor(now / 1000) })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${claims}`));
  return `${head}.${claims}.${b64url(sig)}`;
}
