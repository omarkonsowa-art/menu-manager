import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { WebView as RNWebView, type WebViewMessageEvent } from "react-native-webview";
import type { AndroidWebViewProps } from "react-native-webview/lib/WebViewTypes";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useKeepAwake } from "expo-keep-awake";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import { bridgeJs, isOwn, MIN_CHROME, readHello, readPrint, replyJs, type BuiltInPrinter } from "./src/bridge";
import { writeTo } from "./src/printer";
import { SunmiPrinter } from "./modules/crumb-sunmi-printer";

/** Base64 for the built-in printer's service. */
function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** SUNMI's printer service answers a moment after the app starts; wait for it this long before showing the page. */
const BUILTIN_WAIT_MS = 2000;

/** The built-in printer, once SUNMI's printer service has answered; null on devices without one. */
function useBuiltInPrinter(): BuiltInPrinter | null | undefined {
  const [found, setFound] = useState<BuiltInPrinter | null | undefined>(SunmiPrinter ? undefined : null);
  useEffect(() => {
    if (!SunmiPrinter) return;
    const started = Date.now();
    const id = setInterval(() => {
      if (SunmiPrinter!.isAvailable()) {
        clearInterval(id);
        setFound({ paper: SunmiPrinter!.paperWidth() === 80 ? 80 : 58 });
      } else if (Date.now() - started > BUILTIN_WAIT_MS) {
        clearInterval(id);
        setFound(null);
      }
    }, 200);
    return () => clearInterval(id);
  }, []);
  return found;
}

const extra = (Constants.expoConfig?.extra ?? {}) as { liveUrl?: string; stagingUrl?: string };
const LIVE = extra.liveUrl ?? "https://admin.crumblabs.app";
const STAGING = extra.stagingUrl ?? "https://admin-test.crumblabs.app";

/** The tablet's WebView. Its platform prop types don't intersect cleanly on this React Native, so it's typed as Android's. */
type WebViewHandle = { injectJavaScript: (js: string) => void; reload: () => void };
const WebView = RNWebView as unknown as React.ComponentType<AndroidWebViewProps & { ref?: React.Ref<WebViewHandle> }>;
const URL_KEY = "crumb-branch:url";

/**
 * Crumb Branch for Android tablets: the dashboard's Incoming orders screen full screen, with
 * window.crumbBranch for silent printing to the branch's receipt printer, the chime playing without
 * a tap, and the screen kept on. A small button in the corner switches live and staging.
 */
export default function App() {
  useKeepAwake();
  const web = useRef<WebViewHandle>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const builtIn = useBuiltInPrinter();
  const [chrome, setChrome] = useState(0);

  useEffect(() => {
    void AsyncStorage.getItem(URL_KEY).then((saved) => setUrl(saved === STAGING ? STAGING : LIVE));
  }, []);

  const use = (next: string) => {
    setMenu(false);
    void AsyncStorage.setItem(URL_KEY, next);
    setUrl(next);
  };

  const onMessage = useCallback(async (e: WebViewMessageEvent) => {
    const answer = (id: number | null, error: string | null) => id !== null && web.current?.injectJavaScript(replyJs(id, error));
    if (!isOwn(e.nativeEvent.url)) return;
    const hello = readHello(e.nativeEvent.data);
    if (hello) {
      setChrome(hello.chrome);
      return;
    }
    try {
      const job = readPrint(e.nativeEvent.data);
      try {
        if (job.to === "builtin") {
          if (!SunmiPrinter) throw new Error("This device has no built-in printer");
          await SunmiPrinter.printRaw(toBase64(job.bytes));
        } else await writeTo(job.host, job.port, job.bytes);
        answer(job.id, null);
      } catch (err) {
        answer(job.id, (err as Error).message);
      }
    } catch (err) {
      answer((err as { id: number | null }).id ?? null, (err as Error).message);
    }
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar hidden />
      <SafeAreaView style={styles.fill} edges={["left", "right", "bottom"]}>
        <View style={styles.fill}>
        {chrome > 0 && chrome < MIN_CHROME ? (
          <View style={[styles.fill, styles.old]}>
            <Text style={styles.title}>This device's web view is too old</Text>
            <Text style={styles.oldText}>
              Crumb needs Android System WebView {MIN_CHROME} or newer; this device has {chrome}. Update "Android System WebView" from the device's app store
              (on SUNMI: the SUNMI App Store), then open Crumb Branch again.
            </Text>
            <Text style={styles.oldText} >
              نظام العرض في هذا الجهاز قديم. حدّث "Android System WebView" من متجر تطبيقات الجهاز (في SUNMI: متجر SUNMI) ثم افتح Crumb Branch مرة أخرى.
            </Text>
          </View>
        ) : url && builtIn !== undefined ? (
          <WebView
            key={url}
            ref={web}
            source={{ uri: url }}
            style={styles.fill}
            injectedJavaScriptBeforeContentLoaded={bridgeJs(builtIn)}
            onMessage={(e) => void onMessage(e)}
            mediaPlaybackRequiresUserAction={false}
            domStorageEnabled
            setSupportMultipleWindows={false}
            onShouldStartLoadWithRequest={(r) => {
              if (isOwn(r.url) || r.url === "about:blank") return true;
              void Linking.openURL(r.url);
              return false;
            }}
            startInLoadingState
            renderLoading={() => <ActivityIndicator style={styles.fill} />}
          />
        ) : (
          <ActivityIndicator style={styles.fill} />
        )}
        <Pressable accessibilityRole="button" accessibilityLabel="Crumb Branch settings" onPress={() => setMenu(true)} style={styles.corner}>
          <Text style={styles.cornerText}>⚙</Text>
        </Pressable>
        </View>
      </SafeAreaView>
      <Modal visible={menu} transparent animationType="fade" onRequestClose={() => setMenu(false)}>
        <Pressable style={styles.backdrop} onPress={() => setMenu(false)}>
          <View style={styles.sheet}>
            <Text style={styles.title}>Crumb Branch</Text>
            <Text style={styles.muted}>{url === STAGING ? "Staging" : "Live"}</Text>
            <Text style={styles.muted}>
              {builtIn ? `Built-in printer, ${builtIn.paper} mm` : "No built-in printer"} · WebView {chrome || "?"}
            </Text>
            <Choice label="Use live (admin.crumblabs.app)" onPress={() => use(LIVE)} />
            <Choice label="Use staging (admin-test)" onPress={() => use(STAGING)} />
            <Choice label="Reload" onPress={() => { setMenu(false); web.current?.reload(); }} />
          </View>
        </Pressable>
      </Modal>
    </SafeAreaProvider>
  );
}

function Choice({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={styles.choice}>
      <Text style={styles.choiceText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: "#f3eee6" },
  corner: { position: "absolute", left: 8, bottom: 8, width: 44, height: 44, borderRadius: 22, backgroundColor: "#211c18", alignItems: "center", justifyContent: "center", zIndex: 10, elevation: 10 },
  cornerText: { color: "#fff", fontSize: 23 },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.35)", alignItems: "center", justifyContent: "center" },
  sheet: { backgroundColor: "#fbf8f2", borderRadius: 12, padding: 20, minWidth: 320, gap: 8 },
  title: { fontSize: 18, fontWeight: "700", color: "#211c18" },
  muted: { color: "#6a6057", marginBottom: 8 },
  choice: { paddingVertical: 14, paddingHorizontal: 12, borderRadius: 8, backgroundColor: "#e9e2d7" },
  old: { padding: 24, gap: 16, justifyContent: "center" },
  oldText: { fontSize: 16, lineHeight: 24, color: "#211c18" },
  choiceText: { fontSize: 16, color: "#211c18" },
});
