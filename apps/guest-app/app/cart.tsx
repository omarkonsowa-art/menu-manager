import { ScrollView, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatMoney } from "@menu/core";
import { useI18n } from "../src/i18n";
import { priceLines, useReady } from "../src/store";
import { WhereCard } from "../src/where";
import { colors } from "../src/theme";
import { Body, Button, Heading, Row, Stepper, Strong, ui } from "../src/ui";

/** The order before checkout: each line with its picks, quantity and price, and the subtotal. */
export default function CartScreen() {
  const store = useReady();
  const { t, lang, rtl } = useI18n();
  const insets = useSafeAreaInsets();
  if (!store) return null;
  const { snap } = store.ready;
  const money = (v: number) => formatMoney(v, snap.brand.currency, lang);
  const amounts = priceLines(snap, store.lines);
  const mode = store.mode;
  const address = mode?.channel === "delivery" ? store.addresses.find((a) => a.id === mode.addressId) : null;

  return (
    <View style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      <ScrollView contentContainerStyle={[styles.list, { paddingTop: 24 }]}>
        <Heading>{t.yourOrder}</Heading>
        {!store.lines.length && (
          <View style={styles.empty}>
            <Body style={styles.muted}>{t.emptyOrder}</Body>
            <Button label={t.backToMenu} kind="dark" onPress={() => router.back()} />
          </View>
        )}
        {store.lines.map((line, i) => {
          const p = snap.products[line.pid];
          if (!p) return null;
          const picks = p.optionGroups.flatMap((g) => g.options.filter((o) => line.sel[g.id]?.includes(o.id)).map((o) => o.name[lang] || o.name.en));
          return (
            <View key={`${line.pid}-${i}`} style={[ui.card, styles.line]}>
              <View style={styles.lineText}>
                <Strong numberOfLines={2}>{p.name[lang] || p.name.en}</Strong>
                {!!picks.length && <Body style={styles.muted}>{picks.join(" · ")}</Body>}
                <Strong style={styles.amount}>{money(amounts[i] ?? 0)}</Strong>
              </View>
              <Stepper value={line.qty} onChange={(n) => store.setQty(i, n)} />
            </View>
          );
        })}
        {!!store.lines.length && (
          <>
            <WhereCard mode={store.mode} address={address} branch={store.ready.branch} />
            <View style={[ui.card, styles.totals]}>
              <Row label={t.subtotal} value={money(store.subtotal)} strong />
              <Body style={styles.muted}>{t.feeAtCheckout}</Body>
            </View>
            {/* At the end of the review, not pinned: the guest scrolls past the whole order first. */}
            <Button label={t.checkout} trailing={money(store.subtotal)} onPress={() => router.push("/checkout")} style={{ marginTop: 8, marginBottom: insets.bottom + 12 }} />
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  list: { padding: 16, gap: 12 },
  empty: { alignItems: "center", gap: 16, paddingVertical: 48 },
  muted: { color: colors.muted, fontSize: 14 },
  line: { flexDirection: "row", alignItems: "center", gap: 12 },
  lineText: { flex: 1, gap: 2 },
  amount: { marginTop: 4 },
  totals: { gap: 6 },
});
