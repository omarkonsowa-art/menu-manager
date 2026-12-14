import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { Stack, router, useSegments } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import { useFonts } from "expo-font";
import { ArchivoBlack_400Regular } from "@expo-google-fonts/archivo-black";
import { Archivo_400Regular, Archivo_700Bold } from "@expo-google-fonts/archivo";
import { Lalezar_400Regular } from "@expo-google-fonts/lalezar";
import { IBMPlexSansArabic_400Regular, IBMPlexSansArabic_700Bold } from "@expo-google-fonts/ibm-plex-sans-arabic";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { I18nProvider } from "../src/i18n";
import { markOpened, Opening } from "../src/motion";
import { SessionProvider, useSession } from "../src/session";
import { StoreProvider, useStore } from "../src/store";
import { colors } from "../src/theme";
// Loads the push helpers early: Android's background task must be defined when the app starts.
import { openFromNotifications } from "../src/push";

SplashScreen.preventAutoHideAsync().catch(() => {});

/**
 * The opening animation stays until the brand's branches and the saved sign-in are in (or have
 * failed, or 4 s have passed). Nobody gets past the sign-in screen without an account with a name;
 * a guest who is signed in never sees it on start.
 */
function Shell() {
  const store = useStore();
  const session = useSession();
  const segments = useSegments();
  const onLogin = segments[0] === "login";
  useEffect(() => {
    if (!session.ready) return;
    if (!session.complete && !onLogin) router.replace("/login");
  }, [session.ready, session.complete, onLogin]);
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
  const done = useCallback(() => {
    setOpening(false);
    markOpened();
  }, []);
  return (
    <View style={{ flex: 1, backgroundColor: colors.cream }}>
      <StatusBar style="light" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.cream }, animation: "slide_from_right" }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="login" options={{ gestureEnabled: false, animation: "fade" }} />
        <Stack.Screen name="start" />
        <Stack.Screen name="address" options={{ presentation: "modal" }} />
        <Stack.Screen name="menu" />
        <Stack.Screen name="dish/[id]" options={{ presentation: "modal" }} />
        <Stack.Screen name="cart" />
        <Stack.Screen name="done" options={{ gestureEnabled: false, animation: "fade" }} />
        <Stack.Screen name="payment" options={{ animation: "none" }} />
        <Stack.Screen name="account" />
        <Stack.Screen name="rewards" />
        <Stack.Screen name="inbox" />
        <Stack.Screen name="order/[number]" />
      </Stack>
      {opening && <Opening ready={(session.ready && (!!store.brand || store.brandError)) || timedOut} onDone={done} />}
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
        <SessionProvider>
          <StoreProvider>
            <Shell />
          </StoreProvider>
        </SessionProvider>
      </I18nProvider>
    </SafeAreaProvider>
  );
}
