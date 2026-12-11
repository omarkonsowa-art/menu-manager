import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatMoney } from "@menu/core";
import type { Loyalty } from "../src/api";
import { useI18n } from "../src/i18n";
import { count, isOn, textOn, times, useLoyalty } from "../src/loyalty";
import { LoyaltyCard } from "../src/LoyaltyCard";
import { Rise } from "../src/motion";
import { colors, radius } from "../src/theme";
import { Back, Body, Heading, Strong } from "../src/ui";

/**
 * Rewards, from the card on Home: the card again, the streak (best run, freezes), tokens about to
 * expire, the ranks ladder, how it works, then each recent order with its XP, multiplier and tokens.
 */
export default function RewardsScreen() {
  const { t, lang, rtl } = useI18n();
  const insets = useSafeAreaInsets();
  const loyalty = useLoyalty();
  const on = isOn(loyalty) ? loyalty : null;
  const money = (minor: number) => formatMoney(minor, on?.currency ?? "EGP", lang);
  const when = (iso: string) => new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { day: "numeric", month: "short", year: "numeric" });

  return (
    <View style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      <ScrollView contentContainerStyle={[styles.body, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 32 }]}>
        <Back />
        <LoyaltyCard loyalty={loyalty} link={false} />

        {on && (
          <>
            <View style={styles.facts}>
              <Fact label={t.bestStreak} value={t.days(on.streak.longest)} />
              <Fact label={t.freezes} value={count(on.streak.freezesLeft)} />
              {on.tokens.pendingMinor > 0 && <Fact label={t.pending} value={money(on.tokens.pendingMinor)} />}
              {on.tokens.expiring && <Fact label={t.expiring(when(on.tokens.expiring.at))} value={count(on.tokens.expiring.tokens)} />}
            </View>

            <Heading style={styles.title}>{t.ranks}</Heading>
            <View style={styles.ranks}>
              {on.ranks.map((r) => (
                <View key={r.key} style={[styles.line, styles.rankRow, r.key === on.rank.key && styles.rankNow]}>
                  <Strong style={[styles.rankChip, { backgroundColor: r.color, color: textOn(r.color) }]}>{r.name[lang]}</Strong>
                  <Body style={styles.muted}>{t.fromLevel(r.fromLevel)}</Body>
                </View>
              ))}
            </View>

            <Heading style={styles.title}>{t.howItWorks}</Heading>
            <View style={styles.how}>
              <Body>{t.howXp(money(100))}</Body>
              {on.tokens.milestoneMinor !== null && on.tokens.nextDropTokens !== null ? (
                <Body>{t.howDrops(String(on.rewardRateBp / 100), count(on.tokens.nextDropTokens), money(on.tokens.milestoneMinor))}</Body>
              ) : (
                <Body>{t.howTokens(String(on.rewardRateBp / 100))}</Body>
              )}
              <Body>{t.howStreak(money(on.streak.qualifyingMinor), times(on.streak.topPct))}</Body>
              <Body style={styles.muted}>{t.spendSoon}</Body>
            </View>

            <Heading style={styles.title}>{t.recentOrders}</Heading>
            {!on.history.length && <Body style={styles.muted}>{t.noRewardsYet}</Body>}
            {on.history.map((h, i) => (
              <Rise key={h.orderId} delay={30 * Math.min(i, 8)}>
                <HistoryRow h={h} when={when(h.day)} />
              </Rise>
            ))}
          </>
        )}
      </ScrollView>
    </View>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={[styles.line, styles.fact]}>
      <Body style={{ flex: 1 }}>{label}</Body>
      <Strong style={styles.num}>{value}</Strong>
    </View>
  );
}

function HistoryRow({ h, when }: { h: Loyalty["history"][number]; when: string }) {
  const { t } = useI18n();
  const detail = [when, h.multiplierPct > 100 ? t.streakBonus(times(h.multiplierPct)) : null, h.reversed ? t.cancelled : null].filter(Boolean).join(" · ");
  return (
    <View style={[styles.line, styles.entry, h.reversed && styles.reversed]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Strong numberOfLines={1}>{t.orderRef(h.orderRef ?? "")}</Strong>
        <Body style={styles.muted}>{detail}</Body>
      </View>
      <View style={styles.amounts}>
        <Strong style={[styles.num, h.reversed && styles.struck]}>{`+${count(h.xp)} XP`}</Strong>
        {h.tokens > 0 && <Body style={[styles.num, styles.muted, h.reversed && styles.struck]}>{t.plusTokens(count(h.tokens))}</Body>}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  body: { paddingHorizontal: 20, gap: 12 },
  title: { fontSize: 22, marginTop: 10 },
  muted: { color: colors.muted, fontSize: 13 },
  facts: { gap: 0 },
  how: { gap: 8 },
  /* Lists with hairlines, not a card per row (11 Dec). */
  line: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  fact: { flexDirection: "row", alignItems: "center", gap: 10 },
  num: { writingDirection: "ltr" },
  ranks: { gap: 0 },
  rankRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  rankNow: { backgroundColor: colors.card, paddingHorizontal: 8, borderRadius: 12, borderBottomWidth: 0 },
  rankChip: { fontSize: 14, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 3, overflow: "hidden" },
  entry: { flexDirection: "row", alignItems: "center", gap: 10 },
  reversed: { opacity: 0.6 },
  amounts: { alignItems: "flex-end", gap: 2 },
  struck: { textDecorationLine: "line-through" },
});
