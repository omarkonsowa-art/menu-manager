import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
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
import { Opening } from "../src/motion";
import { StoreProvider, useStore } from "../src/store";
import { colors } from "../src/theme";
// Loads the push helpers early: Android's background task must be defined when the app starts.
import { openFromNotifications } from "../src/push";

SplashScreen.preventAutoHideAsync().catch(() => {});

/** The opening animation stays until the brand's branches are in (or have failed, or 4 s have passed). */
function Shell() {
  const store = useStore();
  const [opening, setOpening] = useState(true);
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    void SplashScreen.hideAsync().catch(() => {});
    const id = setTimeout(() => setTimedOut(true), 4000);
    const stop = openFromNotifications();
    return () => {
      clearTimeout(id);
      stop();
    };
  }, []);
  const done = useCallback(() => setOpening(false), []);
  return (
    <View style={{ flex: 1, backgroundColor: colors.cream }}>
      <StatusBar style="light" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.cream }, animation: "slide_from_right" }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="start" />
        <Stack.Screen name="address" options={{ presentation: "modal" }} />
        <Stack.Screen name="menu" />
        <Stack.Screen name="dish/[id]" options={{ presentation: "modal" }} />
        <Stack.Screen name="cart" options={{ presentation: "modal" }} />
        <Stack.Screen name="checkout" />
        <Stack.Screen name="done" options={{ gestureEnabled: false, animation: "fade" }} />
        <Stack.Screen name="account" />
        <Stack.Screen name="order/[number]" />
      </Stack>
      {opening && <Opening ready={!!store.brand || store.brandError || timedOut} onDone={done} />}
    </View>
  );
}

export default function RootLayout() {
  const [loaded, error] = useFonts({ ArchivoBlack_400Regular, Archivo_400Regular, Archivo_700Bold, Lalezar_400Regular, IBMPlexSansArabic_400Regular, IBMPlexSansArabic_700Bold });
  // The native splash (forest) covers font loading; a missing font falls back to the system one.
  if (!loaded && !error) return null;
  return (
    <SafeAreaProvider>
      <I18nProvider>
        <StoreProvider>
          <Shell />
        </StoreProvider>
      </I18nProvider>
    </SafeAreaProvider>
  );
}
