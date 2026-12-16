import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatMoney } from "@menu/core";
import { cancelRedemption, redeemReward, type GuestReward, type Loyalty, type Redemption } from "../src/api";
import { useI18n } from "../src/i18n";
import { count, isOn, textOn, times, useLoyalty } from "../src/loyalty";
import { LoyaltyCard, Meter } from "../src/LoyaltyCard";
import { BookStamp, GrillStreak, pieceShare, StampBook, usePieceLine } from "../src/Passport";
import { LiveStamp, usePassportSounds } from "../src/passportFx";
import { Sheet } from "../src/sheet";
import { Toggle } from "../src/Toggle";
import type { Passport } from "../src/api";
import { liveRedemptions, redeemKey, useMarketplace } from "../src/rewards";
import { ordered, unseen, useAchievements } from "../src/achievements";
import { BadgeRow } from "../src/Badges";
import { orderedChallenges, unseenDone, useChallenges } from "../src/challenges";
import { ChallengeRow } from "../src/Challenges";
import { InboxRow } from "../src/InboxRow";
import { useSession } from "../src/session";
import { Rise, Shimmer } from "../src/motion";
import { colors, radius } from "../src/theme";
import { Back, Body, Button, Heading, Strong } from "../src/ui";

/**
 * The passport (Omar's stamp brief, Dec 2026) when the server sends one: tokens to spend, the
 * mystery stamp, the grill streak, the stamp book and rewards as tickets; then the rest as before.
 * Rewards, from the card on Home: the card again, the streak (best run, freezes), tokens about to
 * expire, what tokens buy and the rewards the guest holds, the ranks ladder, how it works, then each
 * recent order with its XP, multiplier and tokens. Opened from the order page (?from=order), taking a
 * discount goes straight back there, where it comes off the total.
 */
export default function RewardsScreen() {
  const { t, lang, rtl } = useI18n();
  const insets = useSafeAreaInsets();
  const { loyalty, retry } = useLoyalty();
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
  const [opened, setOpened] = useState<Passport["book"][number] | null>(null);
  const pieceLine = usePieceLine();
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
        {loyalty === null ? <PassportSkeleton /> : on?.passport ? (
          <View style={styles.passport}>
            <View style={styles.headRow}>
              <Heading style={styles.passportTitle}>{t.passport}</Heading>
              <Strong style={[styles.rankChip, { backgroundColor: on.rank.color, color: textOn(on.rank.color) }]}>{`${t.level(on.level.level)} · ${on.rank.name[lang]}`}</Strong>
            </View>
            <View style={[styles.line, styles.fact, styles.tokensRow]}>
              <View style={{ flex: 1, gap: 2 }}>
                <Strong>{t.tokensToSpend}</Strong>
                <Body style={styles.muted}>{t.tokenIsWorth(money(on.tokens.tokenValueMinor))}</Body>
              </View>
              <Heading style={styles.tokenCount}>{count(on.tokens.available)}</Heading>
            </View>
            <Body style={styles.kicker}>{t.mystery(on.passport.stampNumber)}</Body>
            <View style={styles.bigStamp}>
              <View style={{ transform: [{ rotate: rtl ? "2deg" : "-2deg" }] }}>
                <LiveStamp p={on.passport} width={230} />
              </View>
            </View>
            <View style={styles.headRow}>
              <Heading style={styles.title}>{t.piecesOf(on.passport.pieces, on.passport.piecesPerStamp)}</Heading>
              <Body style={styles.muted}>{t.piecesLeft(on.passport.piecesPerStamp - on.passport.pieces)}</Body>
            </View>
            <Meter share={pieceShare(on.passport)} color={colors.forest} label={pieceLine(on.passport)} />
            <Body style={styles.muted}>{pieceLine(on.passport)}</Body>
            <Body>{t.passportLine}</Body>
            <GrillStreak s={on.streak} minLabel={money(on.streak.qualifyingMinor)} />
            <StampBook book={on.passport.book} onOpen={setOpened} when={when} />
            <SoundsRow />
          </View>
        ) : (
          <LoyaltyCard loyalty={loyalty} link={false} retry={retry} />
        )}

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
              <TicketRow key={r.id} r={r} money={money} busy={busy === r.id} onUse={() => void take(r)} />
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
      <Sheet visible={!!opened} onClose={() => setOpened(null)} title={opened ? (opened.name ? opened.name[lang] || opened.name.en : t.aStamp(opened.number)) : ""}>
        {opened && (
          <View style={styles.opened}>
            <BookStamp b={opened} width={250} />
            <Body style={styles.muted}>{t.completedOn(when(opened.completedAt))}</Body>
            <Button label={t.close} kind="dark" onPress={() => setOpened(null)} />
          </View>
        )}
      </Sheet>
    </View>
  );
}

/** Mirrors the passport's heading, token balance, stamp, progress, streak and book while loading. */
function PassportSkeleton() {
  const { t } = useI18n();
  return (
    <View style={styles.passport} accessible accessibilityLabel={t.loyaltyLoading}>
      <View style={styles.headRow}>
        <Shimmer style={{ width: 170, height: 34, borderRadius: 8 }} />
        <Shimmer style={{ width: 100, height: 28, borderRadius: 14 }} />
      </View>
      <View style={[styles.line, styles.fact, styles.tokensRow]}>
        <View style={{ flex: 1, gap: 8 }}>
          <Shimmer style={{ width: 140, height: 18, borderRadius: 6 }} />
          <Shimmer style={{ width: 180, height: 13, borderRadius: 6 }} />
        </View>
        <Shimmer style={{ width: 45, height: 32, borderRadius: 6 }} />
      </View>
      <Shimmer style={{ width: 120, height: 14, borderRadius: 6 }} />
      <View style={styles.bigStamp}>
        <Shimmer style={{ width: 230, height: 284, borderRadius: 10 }} />
      </View>
      <View style={styles.headRow}>
        <Shimmer style={{ width: 140, height: 24, borderRadius: 6 }} />
        <Shimmer style={{ width: 75, height: 14, borderRadius: 6 }} />
      </View>
      <Shimmer style={{ width: "100%", height: 10, borderRadius: 5 }} />
      <Shimmer style={{ width: "70%", height: 14, borderRadius: 6 }} />
      <View style={[styles.line, styles.fact]}>
        <Shimmer style={{ width: 92, height: 62, borderRadius: 10 }} />
        <View style={{ flex: 1, gap: 8 }}>
          <Shimmer style={{ width: "70%", height: 20, borderRadius: 6 }} />
          <Shimmer style={{ width: "90%", height: 14, borderRadius: 6 }} />
        </View>
      </View>
      <Shimmer style={{ width: 140, height: 24, borderRadius: 6 }} />
      <Shimmer style={{ width: 140, height: 170, borderRadius: 8 }} />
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

/** One reward tokens buy, drawn as a vintage ticket or coupon: what it is, its cost on the stub, and Use (or why not yet). */
function TicketRow({ r, money, busy, onUse }: { r: GuestReward; money: (m: number) => string; busy: boolean; onUse: () => void }) {
  const { t, lang } = useI18n();
  const why = r.blocked === "tokens" ? t.needMore(count(r.short)) : r.blocked === "level" ? t.fromLevel(r.minLevel) : r.blocked === "limit" ? t.usedAll : null;
  const detail = [r.description[lang] || r.description.en, r.minOrderMinor > 0 ? t.onOrdersOver(money(r.minOrderMinor)) : null, r.left !== null ? t.left(count(r.left)) : null].filter(Boolean).join(" · ");
  const ready = !why && !busy;
  return (
    <View style={[styles.ticket, { backgroundColor: ready ? colors.sunshine : colors.card }]}>
      <View style={styles.ticketMain}>
        <Body style={styles.kicker}>{r.kind === "discount" ? t.ticketCoupon : t.ticketAdmit}</Body>
        <Strong numberOfLines={2} style={styles.ticketName}>{r.name[lang] || r.name.en}</Strong>
        {(why || detail) && <Body style={styles.muted}>{why ?? detail}</Body>}
      </View>
      <View style={styles.stub}>
        <Heading style={styles.stubCost}>{count(r.tokens)}</Heading>
        {busy ? <ActivityIndicator color={colors.forest} /> : why ? <Body style={styles.muted}>{t.notYet}</Body> : <Button label={t.use} kind="dark" onPress={onUse} style={styles.use} />}
      </View>
      <View style={[styles.notch, { left: -10 }]} />
      <View style={[styles.notch, { right: -10 }]} />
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
        <Strong style={[styles.num, h.reversed && styles.struck]}>{t.plusXp(count(h.xp))}</Strong>
        {h.tokens > 0 && <Body style={[styles.num, styles.muted, h.reversed && styles.struck]}>{t.plusTokens(count(h.tokens))}</Body>}
      </View>
    </View>
  );
}

/** Passport sounds (tear, postmark), on by default; the phone's silent switch still wins. */
function SoundsRow() {
  const { t } = useI18n();
  const [on, set] = usePassportSounds();
  return (
    <View style={[styles.line, styles.fact]}>
      <View style={{ flex: 1, gap: 2 }}>
        <Strong>{t.passportSounds}</Strong>
        <Body style={styles.muted}>{t.passportSoundsHint}</Body>
      </View>
      <Toggle label={t.passportSounds} value={on} onChange={set} />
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
  passport: { gap: 12 },
  passportTitle: { fontSize: 30, flex: 1 },
  headRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  tokensRow: { borderTopWidth: 1, borderTopColor: colors.line },
  tokenCount: { fontSize: 32, writingDirection: "ltr" },
  kicker: { fontSize: 12, color: colors.muted, letterSpacing: 0.6 },
  bigStamp: { alignItems: "center", paddingVertical: 6 },
  opened: { alignItems: "center", gap: 12, paddingBottom: 8 },
  ticket: { flexDirection: "row", alignItems: "stretch", borderWidth: 1.5, borderColor: colors.ink, borderRadius: 10, minHeight: 84, overflow: "hidden", marginBottom: 10 },
  ticketMain: { flex: 1, paddingVertical: 12, paddingStart: 20, paddingEnd: 12, gap: 3, justifyContent: "center" },
  ticketName: { fontSize: 17 },
  stub: { width: 100, borderStartWidth: 2, borderStyle: "dashed", borderColor: colors.ink, alignItems: "center", justifyContent: "center", gap: 6, padding: 8 },
  stubCost: { fontSize: 20, writingDirection: "ltr" },
  notch: { position: "absolute", top: "50%", marginTop: -10, width: 20, height: 20, borderRadius: 10, backgroundColor: colors.cream, borderWidth: 1.5, borderColor: colors.ink },
  link: { color: colors.forest, fontSize: 14, textDecorationLine: "underline" },
});
