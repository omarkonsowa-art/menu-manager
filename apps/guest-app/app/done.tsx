import { StyleSheet, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatMoney } from "@menu/core";
import { useI18n } from "../src/i18n";
import { useReady } from "../src/store";
import { colors, radius } from "../src/theme";
import { Body, Button } from "../src/ui";
import { openMap } from "../src/maps";

/** After ordering: the number to quote on the phone, how to pay (or that it's paid), and the way to follow it live. */
export default function DoneScreen() {
  const { number, total, channel, paid } = useLocalSearchParams<{ number: string; total: string; channel: string; paid?: string }>();
  const store = useReady();
  const { t, lang, font, rtl } = useI18n();
  const insets = useSafeAreaInsets();
  const branch = store?.ready.branch;
  const amount = formatMoney(Number(total) || 0, store?.ready.snap.brand.currency ?? "EGP", lang);

  return (
    <View style={[styles.screen, { paddingTop: insets.top + 32, paddingBottom: insets.bottom + 16, direction: rtl ? "rtl" : "ltr" }]}>
      <View style={styles.hero}>
        <Text style={[styles.title, { fontFamily: font.heading }, lang === "en" && styles.upper]}>{t.thanks}</Text>
        <Text style={[styles.label, { fontFamily: font.body }]}>{t.number}</Text>
        <Text style={[styles.number, { fontFamily: font.heading }]} selectable>{number}</Text>
      </View>
      <View style={styles.info}>
        <Body style={styles.center}>{paid === "1" ? t.paidOnline(amount) : channel === "pickup" ? t.paidPickup(amount) : t.paidCash(amount)}</Body>
        <Body style={[styles.center, styles.muted]}>{t.willCall}</Body>
      </View>
      <View style={styles.button}>
        {/* Pickup: where to collect it, once the order is in (Omar, 16 Dec). */}
        {channel === "pickup" && branch?.location && <Button kind="light" label={t.branchLocation} onPress={() => openMap(branch.location!, branch.name[lang] || branch.name.en)} />}
        <Button kind="light" label={t.trackMyOrder} onPress={() => router.replace({ pathname: "/order/[number]", params: { number } })} />
        <Button kind="light" label={t.newOrder} onPress={() => router.replace("/")} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.forest, paddingHorizontal: 20, gap: 24 },
  hero: { alignItems: "center", gap: 8, marginTop: 24 },
  title: { color: colors.sunshine, fontSize: 44, textAlign: "center" },
  upper: { textTransform: "uppercase" },
  label: { color: colors.cream, fontSize: 15 },
  number: { color: colors.ink, backgroundColor: colors.sunshine, fontSize: 30, paddingHorizontal: 20, paddingVertical: 8, borderRadius: radius.card, overflow: "hidden" },
  info: { backgroundColor: colors.cream, borderRadius: radius.card, padding: 18, gap: 8 },
  center: { textAlign: "center" },
  muted: { color: colors.muted },
  button: { marginTop: "auto", gap: 10 },
});
