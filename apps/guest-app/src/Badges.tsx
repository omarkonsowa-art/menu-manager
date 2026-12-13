import { useEffect, useRef } from "react";
import { Animated, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import type { GuestAchievement } from "./api";
import { progressText } from "./achievements";
import { useI18n } from "./i18n";
import { count } from "./loyalty";
import { useReducedMotion } from "./motion";
import { colors, radius } from "./theme";
import { Body, Button, Strong } from "./ui";

/**
 * The moment a badge unlocks, on Home: the newest one big, how much XP it gave, and how many more
 * are new. A box, because it is an alert (fewer cards, 11 Dec). "Nice" or "See badges" marks them seen.
 */
type Celebrated = Pick<GuestAchievement, "id" | "name" | "description" | "icon" | "xpReward">;

/** Also used for a finished challenge: pass its kicker, the "and N more" line and the link label. */
export function NewBadge({ list, onDone, kicker, more, seeLabel }: { list: Celebrated[]; onDone: (ids: string[]) => void; kicker?: string; more?: (n: number) => string; seeLabel?: string }) {
  const { t, lang } = useI18n();
  const reduced = useReducedMotion();
  const pop = useRef(new Animated.Value(reduced ? 1 : 0.4)).current;
  const first = list[0];
  useEffect(() => {
    if (reduced) return;
    Animated.spring(pop, { toValue: 1, friction: 4, tension: 120, useNativeDriver: true }).start();
  }, [pop, reduced, first?.id]);
  if (!first) return null;
  const ids = list.map((a) => a.id);
  return (
    <View style={styles.box} accessibilityRole="alert" accessibilityLabel={`${kicker ?? t.newBadge}: ${first.name[lang] || first.name.en}`}>
      <Animated.Text style={[styles.bigIcon, { transform: [{ scale: pop }] }]}>{first.icon}</Animated.Text>
      <Body style={styles.kicker}>{kicker ?? t.newBadge}</Body>
      <Strong style={styles.name}>{first.name[lang] || first.name.en}</Strong>
      <Body style={styles.center}>{[first.description[lang] || first.description.en, first.xpReward > 0 ? t.plusXp(count(first.xpReward)) : null].filter(Boolean).join(" · ")}</Body>
      {list.length > 1 && <Body style={[styles.center, styles.muted]}>{(more ?? t.moreBadges)(list.length - 1)}</Body>}
      <View style={styles.actions}>
        <Button label={t.nice} kind="dark" onPress={() => onDone(ids)} style={styles.button} />
        <Button
          label={seeLabel ?? t.seeBadges}
          kind="plain"
          onPress={() => {
            onDone(ids);
            router.push("/rewards");
          }}
          style={styles.button}
        />
      </View>
    </View>
  );
}

/** One badge in the list on Rewards: icon, name, what it takes, and when it unlocked or how far along. */
export function BadgeRow({ a, when }: { a: GuestAchievement; when: (iso: string) => string }) {
  const { t, lang } = useI18n();
  const got = !!a.unlockedAt;
  const share = Math.max(0, Math.min(1, a.progress / Math.max(1, a.target)));
  const detail = [a.description[lang] || a.description.en, a.xpReward > 0 ? t.plusXp(count(a.xpReward)) : null].filter(Boolean).join(" · ");
  return (
    <View style={styles.row}>
      <View style={[styles.icon, !got && styles.locked]}>
        <Body style={styles.iconText}>{a.icon}</Body>
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Strong numberOfLines={2}>{a.name[lang] || a.name.en}</Strong>
        {!!detail && <Body style={styles.muted}>{detail}</Body>}
        {!got && (
          <View style={styles.track} accessibilityLabel={progressText(a)}>
            <View style={[styles.fill, { width: `${Math.round(share * 100)}%` }]} />
          </View>
        )}
      </View>
      {got ? <Body style={[styles.muted, styles.side]}>{t.unlockedOn(when(a.unlockedAt!))}</Body> : <Body style={[styles.muted, styles.side, styles.num]}>{progressText(a)}</Body>}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { backgroundColor: colors.card, borderRadius: radius.card, padding: 20, alignItems: "center", gap: 6, borderWidth: 2, borderColor: colors.sunshine },
  bigIcon: { fontSize: 56, lineHeight: 68 },
  kicker: { color: colors.orange, fontSize: 13, textTransform: "uppercase", letterSpacing: 1 },
  name: { fontSize: 22, textAlign: "center" },
  center: { textAlign: "center" },
  muted: { color: colors.muted, fontSize: 13 },
  actions: { flexDirection: "row", gap: 10, marginTop: 8, alignSelf: "stretch" },
  button: { flex: 1, minHeight: 44 },
  /* A plain row with a hairline, not a card (11 Dec). */
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  icon: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.card, alignItems: "center", justifyContent: "center" },
  locked: { opacity: 0.35 },
  iconText: { fontSize: 24, lineHeight: 30 },
  track: { height: 4, borderRadius: 2, backgroundColor: colors.line, overflow: "hidden", marginTop: 4 },
  fill: { height: 4, backgroundColor: colors.kiwi },
  side: { maxWidth: 120 },
  num: { writingDirection: "ltr" },
});
