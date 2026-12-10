import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatMoney } from "@menu/core";
import type { Points } from "../src/api";
import { useI18n } from "../src/i18n";
import { Rise } from "../src/motion";
import { usePoints, times } from "../src/points";
import { count, PointsCard } from "../src/PointsCard";
import { colors } from "../src/theme";
import { Back, Body, Heading, Strong, ui } from "../src/ui";

/**
 * Points history, from the points card: the card again, how points work (rate, streak, what they're
 * worth), then every change with its order number, streak day and expiry.
 */
export default function PointsScreen() {
  const { t, lang, rtl } = useI18n();
  const insets = useSafeAreaInsets();
  const points = usePoints();
  const when = (iso: string) => new Date(iso).toLocaleDateString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { day: "numeric", month: "short", year: "numeric" });

  const label = (e: Points["entries"][number]) => {
    const ref = e.orderRef ?? "";
    if (e.kind === "earn") return t.entryEarn(ref);
    if (e.kind === "reverse") return t.entryReverse(ref);
    if (e.kind === "redeem") return t.entryRedeem(ref);
    if (e.kind === "expire") return t.entryExpire;
    return e.reason || t.entryAdjust;
  };

  return (
    <View style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      <ScrollView contentContainerStyle={[styles.body, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 32 }]}>
        <Back />
        <PointsCard points={points} />
        {points?.enabled && (
          <View style={[ui.card, styles.how]}>
            <Body>{t.pointsRate(String(points.rules.earnRateMilli / 1000))}</Body>
            {points.rules.streakStepPct > 0 && <Body>{t.streakStart(times(points.rules.streakMaxPct))}</Body>}
            <Body>{t.pointsRedeemRule(count(points.rules.redeemPoints), formatMoney(points.rules.redeemValue, points.currency, lang))}</Body>
            <Body style={styles.muted}>{t.spendSoon}</Body>
          </View>
        )}

        <Heading style={styles.title}>{t.pointsHistory}</Heading>
        {points && !points.entries.length && <Body style={styles.muted}>{t.noPoints}</Body>}
        {points?.entries.map((e, i) => (
          <Rise key={e.id} delay={30 * Math.min(i, 8)}>
            <View style={[ui.card, styles.entry]}>
              <View style={{ flex: 1, gap: 2 }}>
                <Strong numberOfLines={1}>{label(e)}</Strong>
                <Body style={styles.muted}>
                  {[when(e.createdAt), e.kind === "earn" && e.streakDays && e.multiplierPct && e.multiplierPct > 100 ? t.streakTag(e.streakDays, times(e.multiplierPct)) : null, e.kind === "earn" && e.expiresAt ? t.expires(when(e.expiresAt)) : null]
                    .filter(Boolean)
                    .join(" · ")}
                </Body>
              </View>
              <Strong style={[styles.amount, e.points < 0 && styles.minus]}>{`${e.points > 0 ? "+" : "−"}${count(Math.abs(e.points))}`}</Strong>
            </View>
          </Rise>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  body: { paddingHorizontal: 20, gap: 12 },
  title: { fontSize: 22, marginTop: 10 },
  muted: { color: colors.muted, fontSize: 13 },
  how: { gap: 6 },
  entry: { flexDirection: "row", alignItems: "center", gap: 10 },
  amount: { fontSize: 18, color: colors.forest, writingDirection: "ltr" },
  minus: { color: colors.tomato },
});
