import { StyleSheet, View } from "react-native";
import type { GuestChallenge } from "./api";
import { stepCount } from "./challenges";
import { useI18n } from "./i18n";
import { count } from "./loyalty";
import { colors } from "./theme";
import { Body, Strong } from "./ui";

/**
 * One challenge on Rewards: icon, name, then each step with a thin bar and its count, and when this
 * run ends. A plain row with a hairline, not a card (11 Dec). Finished ones say so and dim.
 */
export function ChallengeRow({ c, when }: { c: GuestChallenge; when: (day: string) => string }) {
  const { t, lang } = useI18n();
  const finished = !!c.completedAt;
  const label = (s: GuestChallenge["steps"][number]) =>
    s.kind === "orders"
      ? t.stepOrders
      : s.kind === "spend"
        ? t.stepSpend
        : s.kind === "dishes"
          ? t.stepDishes
          : s.kind === "branches"
            ? t.stepBranches
            : t.stepSection(s.category ? s.category[lang] || s.category.en : "");
  const side = finished ? t.challengeDone : c.endsOn ? t.endsOn(when(c.endsOn)) : null;
  const detail = [c.description[lang] || c.description.en, c.xpReward > 0 ? t.plusXp(count(c.xpReward)) : null, c.period === "week" ? t.everyWeek : c.period === "month" ? t.everyMonth : null].filter(Boolean).join(" · ");
  return (
    <View style={[styles.row, finished && styles.finished]}>
      <View style={styles.head}>
        <View style={styles.icon}>
          <Body style={styles.iconText}>{c.icon}</Body>
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Strong numberOfLines={2}>{c.name[lang] || c.name.en}</Strong>
          {!!detail && <Body style={styles.muted}>{detail}</Body>}
        </View>
        {side && <Body style={[styles.muted, styles.side]}>{side}</Body>}
      </View>
      {!finished &&
        c.steps.map((s, i) => (
          <View key={i} style={styles.step} accessibilityLabel={`${label(s)} ${stepCount(s)}`}>
            <View style={styles.stepHead}>
              <Body style={[styles.muted, { flex: 1 }]}>{label(s)}</Body>
              <Body style={[styles.muted, styles.num]}>{stepCount(s)}</Body>
            </View>
            <View style={styles.track}>
              <View style={[styles.fill, { width: `${Math.round(Math.min(1, s.progress / Math.max(1, s.target)) * 100)}%` }]} />
            </View>
          </View>
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingVertical: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: colors.line },
  finished: { opacity: 0.6 },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  icon: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.card, alignItems: "center", justifyContent: "center" },
  iconText: { fontSize: 24, lineHeight: 30 },
  muted: { color: colors.muted, fontSize: 13 },
  side: { maxWidth: 120 },
  num: { writingDirection: "ltr" },
  step: { marginStart: 56, gap: 4 },
  stepHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  track: { height: 4, borderRadius: 2, backgroundColor: colors.line, overflow: "hidden" },
  fill: { height: 4, backgroundColor: colors.orange },
});
