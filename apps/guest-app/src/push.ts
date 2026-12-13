import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { router } from "expo-router";
import { LiveUpdate } from "../modules/mabroom-live-update";
import { config } from "./config";
import { isFinal, type LiveProps } from "./live/props";

/**
 * Hearing about an order while the app is closed.
 * - Every phone: an Expo push address, registered on the order (POST /api/track/:token/push).
 * - iPhone: the order's Live Activity (Lock Screen, Dynamic Island), started here when the order is
 *   placed; its APNs token is registered too, so the server moves it along.
 * - Android: the server sends data pushes; ORDER_TASK below draws them as one live notification
 *   (a Live Update chip on Android 16+).
 * None of this runs on the web or in Expo Go, where the native parts are missing.
 */

export const native = Platform.OS === "ios" || Platform.OS === "android";
const ORDER_TASK = "mabroom-order-push";

/** Taps on a notification open the order, or the inbox for a rewards notice. */
export function openFromNotifications(): () => void {
  if (!native) return () => undefined;
  const open = (data: unknown) => {
    // Loyalty notices (loyalty-notify.ts) open the inbox.
    if ((data as { type?: unknown } | null)?.type === "loyalty") return router.push("/inbox");
    const url = (data as { url?: unknown } | null)?.url;
    const number = typeof url === "string" ? decodeURIComponent(url.replace(/^mabroom:\/\/order\//, "")) : null;
    if (number && number !== url) router.push({ pathname: "/order/[number]", params: { number } });
  };
  void Notifications.getLastNotificationResponseAsync().then((r) => r && open(r.notification.request.content.data));
  const sub = Notifications.addNotificationResponseReceivedListener((r) => open(r.notification.request.content.data));
  return () => sub.remove();
}

type PushAddress = { token: string } | { problem: "denied" | "unsupported" };

/** Asks the phone for notifications (once; later calls just read the answer) and gives the push address. */
async function pushAddress(): Promise<PushAddress> {
  if (!native || !Device.isDevice) return { problem: "unsupported" };
  const projectId = (Constants.easConfig as { projectId?: string } | undefined)?.projectId ?? (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
  if (!projectId) {
    console.warn("No EAS project id (run eas init): push notifications are off in this build");
    return { problem: "unsupported" };
  }
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== "granted") status = (await Notifications.requestPermissionsAsync()).status;
  if (status !== "granted") return { problem: "denied" };
  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync("order-live", { name: "Order updates", importance: Notifications.AndroidImportance.DEFAULT });
    await Notifications.setNotificationChannelAsync("rewards", { name: "Rewards", importance: Notifications.AndroidImportance.DEFAULT });
    await Notifications.registerTaskAsync(ORDER_TASK).catch(() => null);
  }
  const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  await AsyncStorage.setItem(PUSH_TOKEN_KEY, token);
  return { token };
}

const PUSH_TOKEN_KEY = "mabroom.pushToken";
/** This phone's push address, if it ever gave one (to forget it when the guest turns rewards pushes off). */
export const savedPushToken = () => AsyncStorage.getItem(PUSH_TOKEN_KEY).catch(() => null);

/** For rewards notifications: the push address and platform, or why there is none. Never throws. */
export async function rewardsPushAddress(): Promise<({ token: string; platform: "ios" | "android" }) | { problem: "denied" | "unsupported" }> {
  try {
    const a = await pushAddress();
    return "token" in a ? { token: a.token, platform: Platform.OS === "ios" ? "ios" : "android" } : a;
  } catch (e) {
    console.warn(`Asking for notifications failed: ${(e as Error).message}`);
    return { problem: "unsupported" };
  }
}

async function expoToken(): Promise<string | null> {
  const a = await pushAddress();
  return "token" in a ? a.token : null;
}

const register = (trackToken: string, body: Record<string, unknown>) =>
  fetch(`${config.apiBaseUrl}/track/${encodeURIComponent(trackToken)}/push`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => undefined);

/**
 * Right after a delivery order is placed: ask for notifications, register this phone on the order,
 * and on iOS start the Live Activity. Never throws: the order is already in.
 */
export async function followOrder(trackToken: string, props: LiveProps, lang: "ar" | "en"): Promise<void> {
  if (!native) return;
  try {
    const token = await expoToken();
    if (token) await register(trackToken, { kind: "expo", platform: Platform.OS, token, lang });
    if (Platform.OS === "ios") await startActivity(trackToken, props, lang);
    if (Platform.OS === "android") await LiveUpdate?.show({ ...props, url: orderUrl(props.number) });
  } catch (e) {
    console.warn(`Following the order failed: ${(e as Error).message}`);
  }
}

const activityKey = (number: string) => `activity:${number}`;
const orderUrl = (number: string) => `mabroom://order/${encodeURIComponent(number)}`;

async function startActivity(trackToken: string, props: LiveProps, lang: "ar" | "en") {
  const { OrderActivity } = await import("./live/OrderActivity");
  const activity = OrderActivity.start(props, orderUrl(props.number));
  await AsyncStorage.setItem(activityKey(props.number), activity.getId());
  const send = (token: string | null) => token && void register(trackToken, { kind: "live_activity", platform: "ios", token, lang });
  send(await activity.getPushToken());
  // iOS may hand out a new token later; the server has to know it.
  activity.addPushTokenListener((e) => send(e.pushToken ?? null));
}

/** While the app is open and following an order, keep the Live Activity or live notification in step. */
export async function updateLive(props: LiveProps): Promise<void> {
  if (!native) return;
  try {
    if (Platform.OS === "android") {
      await LiveUpdate?.show({ ...props, final: isFinal(props.status), failed: props.status === "failed" || props.status === "cancelled", url: orderUrl(props.number) });
      return;
    }
    const { OrderActivity } = await import("./live/OrderActivity");
    const id = await AsyncStorage.getItem(activityKey(props.number));
    const a = id ? OrderActivity.getInstances().find((x) => x.getId() === id) : undefined;
    if (!a) return;
    if (isFinal(props.status)) {
      await a.end("default", props);
      await AsyncStorage.removeItem(activityKey(props.number));
    } else await a.update(props);
  } catch (e) {
    console.warn(`Updating the live order failed: ${(e as Error).message}`);
  }
}

/*
 * Android: a data push from the server (customer-push.ts) arrives here even when the app is in the
 * background or closed, and redraws the live notification. Defined at load, as TaskManager requires.
 */
if (Platform.OS === "android") {
  TaskManager.defineTask<Notifications.NotificationTaskPayload>(ORDER_TASK, async ({ data, error }) => {
    if (error || !data || !("data" in data)) return Notifications.BackgroundNotificationTaskResult.NoData;
    const raw = (data as { data?: { dataString?: string; [k: string]: unknown } }).data;
    type Payload = { live?: LiveProps; loud?: boolean; url?: string };
    let payload: Payload | null = null;
    try {
      payload = raw?.dataString ? (JSON.parse(raw.dataString) as Payload) : ((raw ?? null) as Payload | null);
    } catch {
      payload = null;
    }
    const live = payload?.live;
    if (!live || !LiveUpdate) return Notifications.BackgroundNotificationTaskResult.NoData;
    await LiveUpdate.show({ ...live, loud: payload?.loud === true, final: isFinal(live.status), failed: live.status === "failed" || live.status === "cancelled", url: payload?.url ?? orderUrl(live.number) });
    return Notifications.BackgroundNotificationTaskResult.NewData;
  });
}
