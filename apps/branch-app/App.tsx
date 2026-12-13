import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { WebView as RNWebView, type WebViewMessageEvent } from "react-native-webview";
import type { AndroidWebViewProps } from "react-native-webview/lib/WebViewTypes";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useKeepAwake } from "expo-keep-awake";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import { BRIDGE_JS, isOwn, readPrint, replyJs } from "./src/bridge";
import { writeTo } from "./src/printer";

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
    try {
      const job = readPrint(e.nativeEvent.data);
      try {
        await writeTo(job.host, job.port, job.bytes);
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
      <SafeAreaView style={styles.fill} edges={["left", "right"]}>
        {url ? (
          <WebView
            key={url}
            ref={web}
            source={{ uri: url }}
            style={styles.fill}
            injectedJavaScriptBeforeContentLoaded={BRIDGE_JS}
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
        <Pressable accessibilityLabel="Crumb Branch settings" onLongPress={() => setMenu(true)} delayLongPress={1500} style={styles.corner} />
      </SafeAreaView>
      <Modal visible={menu} transparent animationType="fade" onRequestClose={() => setMenu(false)}>
        <Pressable style={styles.backdrop} onPress={() => setMenu(false)}>
          <View style={styles.sheet}>
            <Text style={styles.title}>Crumb Branch</Text>
            <Text style={styles.muted}>{url === STAGING ? "Staging" : "Live"}</Text>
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
  // Hold the bottom-left corner for a second and a half to switch live and staging.
  corner: { position: "absolute", left: 0, bottom: 0, width: 44, height: 44 },
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.35)", alignItems: "center", justifyContent: "center" },
  sheet: { backgroundColor: "#fbf8f2", borderRadius: 12, padding: 20, minWidth: 320, gap: 8 },
  title: { fontSize: 18, fontWeight: "700", color: "#211c18" },
  muted: { color: "#6a6057", marginBottom: 8 },
  choice: { paddingVertical: 14, paddingHorizontal: 12, borderRadius: 8, backgroundColor: "#e9e2d7" },
  choiceText: { fontSize: 16, color: "#211c18" },
});
