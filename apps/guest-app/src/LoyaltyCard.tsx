import { Pressable, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { formatMoney } from "@menu/core";
import type { LoyaltyState } from "./loyalty";
import { useI18n } from "./i18n";
import { count, dropShare, isOn, levelShare, textOn, times } from "./loyalty";
import { colors, radius } from "./theme";
import { Shimmer } from "./motion";
import { Body, Button, Heading, Strong, ui } from "./ui";

/** A plain bar that fills from the reading start: the right in Arabic, the left in English. */
export function Meter({ share, color, label }: { share: number; color: string; label: string }) {
  const { rtl } = useI18n();
  return (
    <View style={styles.track} accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: Math.round(share * 100) }}>
      <View style={[styles.fill, { [rtl ? "right" : "left"]: 0, width: `${share * 100}%`, backgroundColor: color }]} />
    </View>
  );
}

/**
 * Mabroom rewards on Home and Account, on the page rather than in a box (11 Dec design): rank and level with XP to the next level, tokens with the
 * spending toward the next drop, and the streak's multiplier. Opens the rewards screen. Before the
 * program is switched on (or offline on first open) it keeps the "coming soon" card.
 */
export function LoyaltyCard({ loyalty, link = true, retry }: { loyalty: LoyaltyState; link?: boolean; retry?: () => void }) {
  const { t, lang } = useI18n();
  if (loyalty === null) {
    return (
      <View style={styles.loading} accessible accessibilityLabel={t.loyaltyLoading}>
        <Shimmer style={{ width: "55%", height: 26, borderRadius: 8 }} />
        <View style={styles.loadingRow}>
          <Shimmer style={{ width: 86, height: 100, borderRadius: 10 }} />
          <View style={styles.loadingDetails}>
            <Shimmer style={{ width: "60%", height: 14, borderRadius: 6 }} />
            <Shimmer style={{ width: "90%", height: 22, borderRadius: 6 }} />
            <Shimmer style={{ width: "100%", height: 10, borderRadius: 6 }} />
            <Shimmer style={{ width: "70%", height: 14, borderRadius: 6 }} />
          </View>
        </View>
      </View>
    );
  }
  if (loyalty === "error") return <View style={styles.card}><Body>{t.offline}</Body>{retry && <Button label={t.retry} onPress={retry} />}</View>;
  if (!isOn(loyalty)) {
    return (
      <View style={styles.card}>
        <Heading style={styles.title}>{t.points}</Heading>
        <View style={styles.stamps}>
          {Array.from({ length: 7 }, (_, i) => (
            <View key={i} style={[styles.stamp, i === 6 && { backgroundColor: colors.sunshine }]} />
          ))}
        </View>
        <Body style={styles.muted}>{t.pointsSoon}</Body>
      </View>
    );
  }
  const { level, rank, tokens, streak, currency } = loyalty;
  const money = (minor: number) => formatMoney(minor, currency, lang);
  const drop = dropShare(tokens);
  const levelLine = level.nextXp === null ? t.topLevel : t.xpToNext(count(level.remaining ?? 0), level.level + 1);
  const streakLine =
    streak.days === 0
      ? t.streakStart(money(streak.qualifyingMinor), times(streak.topPct))
      : streak.today
        ? t.streakToday(streak.days, times(streak.activePct))
        : t.streakNext(streak.days, money(streak.qualifyingMinor), times(streak.nextPct));

  const body = (
    <>
      <View style={styles.row}>
        <Heading style={styles.title}>{t.points}</Heading>
        <Strong style={[styles.rank, { backgroundColor: rank.color, color: textOn(rank.color) }]}>{rank.name[lang]}</Strong>
      </View>

      <View style={styles.block}>
        <View style={styles.row}>
          <Strong>{t.level(level.level)}</Strong>
          <Body style={styles.num}>{t.pointsCount(count(level.xp))}</Body>
        </View>
        <Meter share={levelShare(level)} color={colors.kiwi} label={levelLine} />
        <Body style={styles.muted}>{levelLine}</Body>
      </View>

      <View style={styles.block}>
        <View style={styles.row}>
          <Strong>{t.tokens}</Strong>
          <Strong style={styles.balance}>{count(tokens.available)}</Strong>
        </View>
        {drop !== null && tokens.milestoneMinor !== null && (
          <>
            <Meter share={drop} color={colors.orange} label={t.nextDrop(money(tokens.progressMinor ?? 0), money(tokens.milestoneMinor), tokens.nextDropTokens ?? 0)} />
            <Body style={styles.muted}>{t.nextDrop(money(tokens.progressMinor ?? 0), money(tokens.milestoneMinor), tokens.nextDropTokens ?? 0)}</Body>
          </>
        )}
        <Body style={styles.muted}>{t.tokenWorth(money(tokens.tokenValueMinor))}</Body>
      </View>

      <View style={[styles.streak, streak.today && styles.streakOn]}>
        <Strong style={styles.flame}>{times(streak.days ? (streak.today ? streak.activePct : streak.nextPct) : 100)}</Strong>
        <Body style={styles.streakText}>{streakLine}</Body>
      </View>
    </>
  );

  if (!link) return <View style={styles.card}>{body}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityHint={t.seeRewards} onPress={() => router.push("/rewards")} style={({ pressed }) => [styles.card, pressed && ui.pressed]}>
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { gap: 14 },
  loading: { gap: 14 },
  loadingRow: { flexDirection: "row", gap: 16, alignItems: "center" },
  loadingDetails: { flex: 1, gap: 10 },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  title: { fontSize: 22, flex: 1 },
  rank: { flexShrink: 0, fontSize: 14, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 3, overflow: "hidden" },
  block: { gap: 6 },
  num: { writingDirection: "ltr", fontSize: 14 },
  balance: { flexShrink: 0, writingDirection: "ltr", fontSize: 22, backgroundColor: colors.sunshine, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 1, overflow: "hidden" },
  muted: { color: colors.muted, fontSize: 13 },
  track: { height: 10, borderRadius: radius.pill, backgroundColor: colors.line, overflow: "hidden" },
  fill: { position: "absolute", top: 0, bottom: 0, borderRadius: radius.pill },
  streak: { flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 14, borderWidth: 2, borderColor: colors.ink, padding: 10 },
  streakOn: { backgroundColor: colors.sunshine },
  flame: { fontSize: 20, writingDirection: "ltr", minWidth: 52, textAlign: "center" },
  streakText: { flex: 1, fontSize: 14 },
  stamps: { flexDirection: "row", gap: 5 },
  stamp: { flex: 1, aspectRatio: 1, borderRadius: 99, borderWidth: 2, borderColor: colors.ink },
});
