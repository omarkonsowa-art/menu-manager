import { useEffect } from "react";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import { useFonts } from "expo-font";
import { ArchivoBlack_400Regular } from "@expo-google-fonts/archivo-black";
import { Archivo_400Regular, Archivo_700Bold } from "@expo-google-fonts/archivo";
import { Lalezar_400Regular } from "@expo-google-fonts/lalezar";
import { IBMPlexSansArabic_400Regular, IBMPlexSansArabic_700Bold } from "@expo-google-fonts/ibm-plex-sans-arabic";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { I18nProvider } from "../src/i18n";
import { StoreProvider } from "../src/store";
import { colors } from "../src/theme";

SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  const [loaded, error] = useFonts({ ArchivoBlack_400Regular, Archivo_400Regular, Archivo_700Bold, Lalezar_400Regular, IBMPlexSansArabic_400Regular, IBMPlexSansArabic_700Bold });

  useEffect(() => {
    if (loaded || error) SplashScreen.hideAsync().catch(() => {});
  }, [loaded, error]);

  // A missing font falls back to the system one rather than blocking the menu.
  if (!loaded && !error) return null;

  return (
    <SafeAreaProvider>
      <I18nProvider>
        <StoreProvider>
          <StatusBar style="light" />
          <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.cream } }}>
            <Stack.Screen name="index" />
            <Stack.Screen name="dish/[id]" options={{ presentation: "modal" }} />
            <Stack.Screen name="cart" options={{ presentation: "modal" }} />
            <Stack.Screen name="checkout" />
            <Stack.Screen name="done" options={{ gestureEnabled: false }} />
          </Stack>
        </StoreProvider>
      </I18nProvider>
    </SafeAreaProvider>
  );
}
