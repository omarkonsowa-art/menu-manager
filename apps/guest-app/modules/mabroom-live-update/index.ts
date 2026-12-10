import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";

/** Android's live order notification (see android/…/LiveUpdateModule.kt). Missing elsewhere and in Expo Go. */
interface LiveUpdateNative {
  canPromote(): boolean;
  show(props: Record<string, unknown>): Promise<boolean>;
  cancel(number: string): Promise<void>;
}

export const LiveUpdate: LiveUpdateNative | null = Platform.OS === "android" ? requireOptionalNativeModule<LiveUpdateNative>("MabroomLiveUpdate") : null;
