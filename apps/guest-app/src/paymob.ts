import { createElement, useEffect, useRef, type ComponentType } from "react";
import { findNodeHandle, NativeModules, Platform, requireNativeComponent, UIManager, type NativeSyntheticEvent, type ViewStyle } from "react-native";
import { colors } from "./theme";

/**
 * Paymob's native checkout (paymob-reactnative). Card: its card fields drawn inside our order page
 * (PaymobCardView, the SDK's embedded view) where the build has it, else its card screen sliding up
 * over the app. Apple Pay: Apple's own sheet, through the full-screen call.
 *
 * The embedded view is an old-style native view that Paymob tested with React Native's old
 * architecture; this app (0.88) runs it through React Native's compatibility layer. If the view isn't
 * there, hasEmbeddedPaymob is false and the order page uses the full-screen screen instead.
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

/* ----- the embedded card fields ----- */

const VIEW = "PaymobCheckoutView";

/** True in a build where Paymob's embedded card view is registered. */
export const hasEmbeddedPaymob =
  hasNativePaymob && (typeof UIManager.hasViewManagerConfig === "function" ? UIManager.hasViewManagerConfig(VIEW) : UIManager.getViewManagerConfig?.(VIEW) != null);

type NativeProps = {
  style?: ViewStyle;
  onSuccess?: (e: NativeSyntheticEvent<object>) => void;
  onFailure?: (e: NativeSyntheticEvent<{ error?: string }>) => void;
  onCancelled?: (e: NativeSyntheticEvent<object>) => void;
  onPending?: (e: NativeSyntheticEvent<object>) => void;
};
let nativeView: ComponentType<NativeProps & { ref?: unknown }> | null = null;
const embeddedView = () => (nativeView ??= requireNativeComponent<NativeProps>(VIEW) as unknown as ComponentType<NativeProps & { ref?: unknown }>);

/** Our colours for Paymob's fields (the same keys as its web Pixel's customStyle). */
const UI = JSON.stringify({
  Color_Primary: colors.forest,
  Text_Color_For_Payment_Button: "#FFFFFF",
  Color_Container: colors.card,
  Color_Border_Input_Fields: colors.line,
  Color_Input_Fields: "#FFFFFF",
  Text_Color_For_Label: colors.muted,
  Text_Color_For_Input_Fields: colors.ink,
  Color_Error: colors.tomato,
  Radius_Border: "12",
});

/**
 * Paymob's card fields with their own Pay button, for one payment (its keys). Grows with its content,
 * so it sits in the page's ScrollView at full width. Calls onOutcome once Paymob has an answer.
 */
export function PaymobCardView({ keys, onOutcome }: { keys: PaymobKeys; onOutcome: (o: SdkOutcome, reason?: string) => void }) {
  const ref = useRef(null);
  const send = (command: string, args: unknown[]) => {
    const handle = findNodeHandle(ref.current);
    // Legacy view managers take commands by name; RN's types only allow numbers.
    if (handle != null) (UIManager.dispatchViewManagerCommand as unknown as (h: number, c: string, a: unknown[]) => void)(handle, command, args);
  };
  useEffect(() => {
    // No "save card" until saved cards are kept (see the full-screen settings above).
    send("configure", [{ showAddNewCard: true, showSaveCard: false, saveCardByDefault: false, payFromOutside: false, uiCustomization: UI }]);
    send("setPaymentKeys", [{ publicKey: keys.publicKey, clientSecret: keys.clientSecret }]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys.clientSecret]);
  return createElement(embeddedView(), {
    ref,
    style: { width: "100%", alignSelf: "stretch" },
    onSuccess: () => onOutcome("success"),
    onFailure: (e) => onOutcome("fail", e.nativeEvent?.error),
    onCancelled: () => onOutcome("cancelled"),
    onPending: () => onOutcome("pending"),
  });
}
