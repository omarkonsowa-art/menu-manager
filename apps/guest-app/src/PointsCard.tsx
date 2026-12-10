import { Pressable, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { formatMoney } from "@menu/core";
import type { Points } from "./api";
import { useI18n } from "./i18n";
import { times } from "./points";
import { colors, radius } from "./theme";
import { Body, Heading, Strong, ui } from "./ui";

export const count = (n: number) => n.toLocaleString("en-US");

/** Days in a row until the streak reaches its cap (x1.5 at +10% a day is day 6). */
export const capDays = (r: Points["rules"]) => (r.streakStepPct > 0 ? Math.max(1, Math.ceil((r.streakMaxPct - 100) / r.streakStepPct) + 1) : 0);

/**
 * Mabroom points on Home: the balance, what it's worth or how far to the first reward, and the day
 * streak as a row of stamps (one per day up to the cap). Opens the history. Before the program is
 * switched on (or offline on first open) it keeps the "coming soon" card.
 */
export function PointsCard({ points }: { points: Points | null }) {
  const { t, lang } = useI18n();
  if (!points?.enabled) {
    return (
      <View style={[ui.card, styles.card]}>
        <Heading style={styles.title}>{t.points}</Heading>
        <View style={styles.stamps}>
          {Array.from({ length: 6 }, (_, i) => (
            <View key={i} style={[styles.stamp, i === 5 && { backgroundColor: colors.sunshine }]} />
          ))}
        </View>
        <Body style={styles.muted}>{t.pointsSoon}</Body>
      </View>
    );
  }
  const { balance, worth, currency, streak, rules } = points;
  const days = capDays(rules);
  const sub = worth > 0 ? t.pointsWorth(formatMoney(worth, currency, lang)) : t.pointsToGo(count(Math.max(0, rules.minRedeem - balance)));
  const streakLine =
    streak.days === 0 ? t.streakStart(times(rules.streakMaxPct)) : streak.today ? t.streakToday(streak.days, times(streak.nextMultiplierPct)) : t.streakOn(streak.days, times(streak.nextMultiplierPct));

  return (
    <Pressable accessibilityRole="button" accessibilityHint={t.seeHistory} onPress={() => router.push("/points")} style={[ui.card, styles.card]}>
      <View style={styles.row}>
        <Heading style={styles.title}>{t.points}</Heading>
        <Strong style={styles.balance}>{count(balance)}</Strong>
      </View>
      <Body style={styles.muted}>{sub}</Body>
      {days > 0 && (
        <>
          <View style={styles.stamps} accessibilityLabel={streakLine}>
            {Array.from({ length: days }, (_, i) => (
              <View key={i} style={[styles.stamp, i < streak.days && styles.stampOn, i === days - 1 && i < streak.days && { backgroundColor: colors.orange }]} />
            ))}
          </View>
          <Body style={styles.streak}>{streakLine}</Body>
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { gap: 10 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  title: { fontSize: 22, flex: 1 },
  balance: { flexShrink: 0, writingDirection: "ltr", fontSize: 26, backgroundColor: colors.sunshine, borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 2, overflow: "hidden" },
  muted: { color: colors.muted, fontSize: 13 },
  streak: { fontSize: 14 },
  stamps: { flexDirection: "row", gap: 5 },
  stamp: { flex: 1, aspectRatio: 1, borderRadius: 99, borderWidth: 2, borderColor: colors.ink },
  stampOn: { backgroundColor: colors.sunshine },
});
