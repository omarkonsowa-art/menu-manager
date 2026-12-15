import { NativeModules, Platform } from "react-native";
import { colors } from "./theme";

/**
 * Paymob's native checkout (paymob-reactnative): its card screen slides up over the app, and on iPhone
 * Apple Pay opens Apple's own sheet. Only the full-screen mode: its embedded view needs React Native's
 * old architecture, which this app (0.88) no longer has.
 *
 * The SDK's answer only moves the app on. Whether the money came is the server's call, from Paymob's
 * signed callback; the app then asks GET /public/payments/:id as before.
 */
export type SdkOutcome = "success" | "fail" | "cancelled" | "pending";

export interface PaymobKeys {
  publicKey: string;
  clientSecret: string;
}

/** True in a build that has the SDK (not Expo Go, not the web export). */
export const hasNativePaymob = Platform.OS !== "web" && NativeModules.PaymobReactnative != null;

const OUTCOMES: Record<string, SdkOutcome> = { success: "success", fail: "fail", cancelled: "cancelled", pending: "pending" };

/** Opens Paymob's checkout and waits for it to close. Null when the SDK isn't in this build. */
export async function payWithPaymob(keys: PaymobKeys, appName: string): Promise<SdkOutcome | null> {
  if (!hasNativePaymob) return null;
  // Loaded only here: requiring it creates a NativeEventEmitter, which needs the native module.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Paymob = require("paymob-reactnative").default as typeof import("paymob-reactnative").default;
  Paymob.setAppName(appName);
  Paymob.setButtonBackgroundColor(colors.forest);
  Paymob.setButtonTextColor("#FFFFFF");
  // No "save card" tick until saved cards are kept: Paymob would save it, but we'd never offer it back.
  Paymob.setShowSaveCard(false);
  Paymob.setSaveCardDefault(false);
  Paymob.setShowConfirmationPage(false);
  return new Promise<SdkOutcome>((resolve) => {
    Paymob.setSdkListener((res: unknown) => {
      Paymob.removeSdkListener();
      const status = String((res as { status?: unknown } | null)?.status ?? "").toLowerCase();
      resolve(OUTCOMES[status] ?? "pending");
    });
    Paymob.presentPayVC(keys.clientSecret, keys.publicKey);
  });
}
