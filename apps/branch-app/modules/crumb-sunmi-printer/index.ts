import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";

/**
 * The receipt printer built into SUNMI handhelds (V2 and the like), through SUNMI's printer service
 * (android/…/SunmiPrinterModule.kt). Null on other devices, in Expo Go and on iOS.
 */
interface SunmiPrinterNative {
  /** True once SUNMI's printer service answered: this device has a built-in printer. */
  isAvailable(): boolean;
  /** Paper width in mm (58 or 80), or 0 when unknown. */
  paperWidth(): number;
  /** Sends ESC/POS bytes (base64) and resolves once the printer has printed them. */
  printRaw(base64: string): Promise<void>;
}

export const SunmiPrinter: SunmiPrinterNative | null = Platform.OS === "android" ? requireOptionalNativeModule<SunmiPrinterNative>("CrumbSunmiPrinter") : null;
