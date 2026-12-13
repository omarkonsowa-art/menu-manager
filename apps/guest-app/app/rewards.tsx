import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatMoney } from "@menu/core";
import { cancelRedemption, redeemReward, type GuestReward, type Loyalty, type Redemption } from "../src/api";
import { useI18n } from "../src/i18n";
import { count, isOn, textOn, times, useLoyalty } from "../src/loyalty";
import { LoyaltyCard } from "../src/LoyaltyCard";
import { liveRedemptions, redeemKey, useMarketplace } from "../src/rewards";
import { ordered, unseen, useAchievements } from "../src/achievements";
import { BadgeRow } from "../src/Badges";
import { orderedChallenges, unseenDone, useChallenges } from "../src/challenges";
import { ChallengeRow } from "../src/Challenges";
import { InboxRow } from "../src/InboxRow";
import { useSession } from "../src/session";
import { Rise } from "../src/motion";
import { colors, radius } from "../src/theme";
import { Back, Body, Button, Heading, Strong } from "../src/ui";

/**
 * Rewards, from the card on Home: the card again, the streak (best run, freezes), tokens about to
 * expire, what tokens buy and the rewards the guest holds, the ranks ladder, how it works, then each
 * recent order with its XP, multiplier and tokens. Opened from the order page (?from=order), taking a
 * discount goes straight back there, where it comes off the total.
 */
export default function RewardsScreen() {
  const { t, lang, rtl } = useI18n();
  const insets = useSafeAreaInsets();
  const loyalty = useLoyalty();
  const on = isOn(loyalty) ? loyalty : null;
  const { token } = useSession();
  const { from } = useLocalSearchParams<{ from?: string }>();
  const market = useMarketplace();
  const badges = useAchievements();
  const fresh = unseen(badges.list).map((a) => a.id).join(",");
  // Looking at the list counts as seeing new badges: Home stops celebrating them.
  useEffect(() => {
    if (fresh) badges.markSeen(fresh.split(","));
  }, [fresh, badges.markSeen]);
  const challenges = useChallenges();
  const finished = unseenDone(challenges.list).map((c) => c.id).join(",");
  useEffect(() => {
    if (finished) challenges.markSeen(finished.split(","));
  }, [finished, challenges.markSeen]);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const keys = useRef(new Map<string, string>());
  const rewards = market.rewards?.enabled ? market.rewards.rewards : [];
  const mine = liveRedemptions(market.redemptions);
  const clock = (iso: string) => new Date(iso).toLocaleTimeString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { hour: "2-digit", minute: "2-digit" });

  const take = async (r: GuestReward) => {
    if (!token || busy) return;
    const key = keys.current.get(r.id) ?? redeemKey();
    keys.current.set(r.id, key);
    setBusy(r.id);
    setProblem(null);
    try {
      await redeemReward(token, r.id, key, lang);
      keys.current.delete(r.id);
      if (r.kind === "discount" && from === "order") return router.back();
      market.reload();
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const giveBack = async (d: Redemption) => {
    if (!token || busy) return;
    setBusy(d.id);
    try {
      await cancelRedemption(token, d.id, lang);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(null);
      market.reload();
    }
  };
  const money = (minor: number) => formatMoney(minor, on?.currency ?? "EGP", lang);
  const dayMonth = (iso: string) => new Date(iso).toLocaleDateString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { day: "numeric", month: "short", ...(new Date(iso).getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
  const when = (iso: string) => new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { day: "numeric", month: "short", year: "numeric" });

  return (
    <View style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      <ScrollView contentContainerStyle={[styles.body, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 32 }]}>
        <Back />
        <LoyaltyCard loyalty={loyalty} link={false} />

        {on && (
          <>
            <InboxRow />
            <View style={styles.facts}>
              <Fact label={t.bestStreak} value={t.days(on.streak.longest)} />
              <Fact label={t.freezes} value={count(on.streak.freezesLeft)} />
              {on.tokens.pendingMinor > 0 && <Fact label={t.pending} value={money(on.tokens.pendingMinor)} />}
              {on.tokens.expiring && <Fact label={t.expiring(when(on.tokens.expiring.at))} value={count(on.tokens.expiring.tokens)} />}
            </View>

            {mine.length > 0 && (
              <>
                <Heading style={styles.title}>{t.yourRewards}</Heading>
                {mine.map((d) => (
                  <HeldRow key={d.id} d={d} clock={clock(d.reservedUntil)} busy={busy === d.id} onCancel={() => void giveBack(d)} />
                ))}
              </>
            )}

            <Heading style={styles.title}>{t.spendTokens}</Heading>
            {problem && <Body style={styles.warn}>{problem}</Body>}
            {market.rewards?.enabled && !rewards.length && <Body style={styles.muted}>{t.noRewardsToSpend}</Body>}
            {rewards.map((r) => (
              <RewardRow key={r.id} r={r} money={money} busy={busy === r.id} onUse={() => void take(r)} />
            ))}

            {challenges.list.length > 0 && (
              <>
                <Heading style={styles.title}>{t.challenges}</Heading>
                <View>
                  {orderedChallenges(challenges.list).map((c) => (
                    <ChallengeRow key={c.id} c={c} when={(d) => dayMonth(`${d}T12:00:00Z`)} />
                  ))}
                </View>
              </>
            )}

            {badges.list.length > 0 && (
              <>
                <Heading style={styles.title}>{t.badges}</Heading>
                <View>
                  {ordered(badges.list).map((a) => (
                    <BadgeRow key={a.id} a={a} when={dayMonth} />
                  ))}
                </View>
              </>
            )}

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
              <Body style={styles.muted}>{t.spendHow}</Body>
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

/** One reward tokens buy: what it is, its cost, and Use (or why not yet). */
function RewardRow({ r, money, busy, onUse }: { r: GuestReward; money: (m: number) => string; busy: boolean; onUse: () => void }) {
  const { t, lang } = useI18n();
  const why = r.blocked === "tokens" ? t.needMore(count(r.short)) : r.blocked === "level" ? t.fromLevel(r.minLevel) : r.blocked === "limit" ? t.usedAll : null;
  const detail = [r.description[lang] || r.description.en, r.minOrderMinor > 0 ? t.onOrdersOver(money(r.minOrderMinor)) : null, r.left !== null ? t.left(count(r.left)) : null].filter(Boolean).join(" · ");
  return (
    <View style={[styles.line, styles.entry]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Strong numberOfLines={2}>{r.name[lang] || r.name.en}</Strong>
        <Body style={styles.muted}>{[t.tokenCost(count(r.tokens)), detail].filter(Boolean).join(" · ")}</Body>
      </View>
      {busy ? (
        <ActivityIndicator color={colors.forest} />
      ) : why ? (
        <Body style={[styles.muted, styles.why]}>{why}</Body>
      ) : (
        <Button label={t.use} kind="dark" onPress={onUse} style={styles.use} />
      )}
    </View>
  );
}

/** A reward the guest holds or used: its code, and Cancel while it's only held. */
function HeldRow({ d, clock, busy, onCancel }: { d: Redemption; clock: string; busy: boolean; onCancel: () => void }) {
  const { t, lang } = useI18n();
  const held = d.state === "reserved";
  const detail = held ? (d.kind === "discount" ? t.heldDiscount(clock) : t.heldAtTill(clock)) : d.state === "fulfilled" ? t.handedOver : t.usedReward;
  return (
    <View style={[styles.line, styles.entry, !held && styles.reversed]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Strong numberOfLines={2}>{d.name[lang] || d.name.en}</Strong>
        <Body style={styles.muted}>{detail}</Body>
      </View>
      <View style={styles.amounts}>
        <Strong style={[styles.num, styles.code]}>{d.code}</Strong>
        {held &&
          (busy ? (
            <ActivityIndicator color={colors.forest} />
          ) : (
            <Pressable accessibilityRole="button" onPress={onCancel} hitSlop={8}>
              <Body style={styles.link}>{t.giveBack}</Body>
            </Pressable>
          ))}
      </View>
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
  warn: { color: colors.tomato, fontSize: 14 },
  why: { maxWidth: 130 },
  use: { minHeight: 40, paddingHorizontal: 18, flexGrow: 0 },
  code: { fontSize: 17, letterSpacing: 2 },
  link: { color: colors.forest, fontSize: 14, textDecorationLine: "underline" },
});
