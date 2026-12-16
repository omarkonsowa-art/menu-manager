import { Pressable, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import Svg, { Circle, Path } from "react-native-svg";
import type { Loyalty, Passport } from "./api";
import { useI18n } from "./i18n";
import { count, times } from "./loyalty";
import { Meter } from "./LoyaltyCard";
import { postmarkDate, Stamp } from "./Stamp";
import { colors, radius } from "./theme";
import { Body, Heading, Strong, ui } from "./ui";

/** 0..1 toward the next piece. */
export const pieceShare = (p: Passport) => Math.max(0, Math.min(1, p.pointsIntoPiece / Math.max(1, p.piecePoints)));

/** "70 / 100 points to the next piece", or "650 points to the next piece" after a refund set the guest back. */
export function usePieceLine() {
  const { t } = useI18n();
  return (p: Passport) => (p.pointsToNext > p.piecePoints ? t.pointsAway(count(p.pointsToNext)) : t.pointsToPiece(count(p.pointsIntoPiece), count(p.piecePoints)));
}

/** The current mystery stamp, drawn with the pieces collected so far. */
export function CurrentStamp({ p, width }: { p: Passport; width: number }) {
  const { t } = useI18n();
  return <Stamp art={p.current?.art ?? null} pieces={p.pieces} of={p.piecesPerStamp} order={p.current?.revealOrder} width={width} label={t.stampLabel(p.pieces, p.piecesPerStamp)} />;
}

/**
 * Home's stamp card (Omar's brief): the mystery stamp, "3 of 6 pieces", the points bar and
 * "Open your passport". The whole card opens the passport.
 */
export function StampCard({ p }: { p: Passport }) {
  const { t, rtl } = useI18n();
  const line = usePieceLine()(p);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${t.piecesOf(p.pieces, p.piecesPerStamp)}. ${line}`} accessibilityHint={t.openPassport} onPress={() => router.push("/rewards")} style={({ pressed }) => [styles.card, pressed && ui.pressed]}>
      <View style={{ transform: [{ rotate: rtl ? "3deg" : "-3deg" }] }}>
        <CurrentStamp p={p} width={112} />
      </View>
      <View style={styles.cardText}>
        <Body style={styles.kicker}>{t.mystery(p.stampNumber)}</Body>
        <Heading style={styles.big}>{t.piecesOf(p.pieces, p.piecesPerStamp)}</Heading>
        <Meter share={pieceShare(p)} color={colors.forest} label={line} />
        <Body style={styles.muted}>{line}</Body>
        <Strong style={styles.open}>{`${t.openPassport} ${rtl ? "←" : "→"}`}</Strong>
      </View>
    </Pressable>
  );
}

/**
 * The grill streak, compact: a charcoal grill whose embers build with the streak and dim as a
 * skipped day cools them. Up to seven embers light as the multiplier climbs to the top of the ladder.
 */
export function GrillStreak({ s, minLabel }: { s: Loyalty["streak"]; minLabel: string }) {
  const { t } = useI18n();
  const pct = s.days ? (s.today ? s.activePct : s.nextPct) : 100;
  const share = s.topPct > 100 ? Math.max(0, Math.min(1, (pct - 100) / (s.topPct - 100))) : 0;
  const lit = s.days ? Math.max(1, Math.round(share * 6) + 1) : 0;
  const glow = [colors.orange, colors.sunshine, colors.orange, colors.tomato, colors.orange, colors.sunshine, colors.tomato];
  const spots: [number, number, number][] = [[13, 18, 4], [20, 17, 6], [32, 15, 7], [45, 16, 7], [58, 15, 6], [70, 17, 5], [80, 18, 4]];
  return (
    <View style={styles.grill}>
      <Svg width={92} height={62} viewBox="0 0 92 62" accessibilityLabel={t.grillStreak}>
        <Path d="M8 22 h76 a38 26 0 0 1 -76 0 Z" fill={colors.ink} />
        <Path d="M20 44 l-8 16 M72 44 l8 16 M46 48 v12" stroke={colors.ink} strokeWidth={3} strokeLinecap="round" />
        <Path d="M10 22 h72" stroke={colors.muted} strokeWidth={2} />
        {spots.map(([x, y, r], i) => (
          <Circle key={i} cx={x} cy={y} r={r} fill={i < lit ? glow[i]! : colors.muted} opacity={i < lit && !s.today ? 0.7 : 1} />
        ))}
        {s.today && <Path d="M30 8 q3 -4 0 -7 M46 9 q3 -4 0 -7" stroke={colors.muted} strokeWidth={1.6} fill="none" strokeLinecap="round" />}
      </Svg>
      <View style={{ flex: 1, gap: 3 }}>
        <Body style={styles.kicker}>{t.grillStreak}</Body>
        <Heading style={styles.grillTitle}>{s.days ? t.grillDay(s.days, times(pct)) : t.grillCold}</Heading>
        <Body style={styles.muted}>{t.grillHow(times(s.topPct), minLabel)}</Body>
      </View>
    </View>
  );
}

/** The stamp book: finished stamps, postmarked, two to a row, with a blank space for the next one. */
export function StampBook({ book, onOpen, when }: { book: Passport["book"]; onOpen: (b: Passport["book"][number]) => void; when: (iso: string) => string }) {
  const { t, lang } = useI18n();
  return (
    <View style={{ gap: 12 }}>
      <View style={styles.headRow}>
        <Heading style={styles.title}>{t.stampBook}</Heading>
        <Body style={styles.muted}>{t.collected(book.length)}</Body>
      </View>
      <View style={styles.grid}>
        {book.map((b) => {
          const name = b.name ? b.name[lang] || b.name.en : t.aStamp(b.number);
          return (
            <Pressable key={b.number} accessibilityRole="button" accessibilityLabel={`${name}. ${t.completedOn(when(b.completedAt))}`} onPress={() => onOpen(b)} style={({ pressed }) => [styles.cell, pressed && ui.pressed]}>
              <BookStamp b={b} width={140} />
              <Strong style={styles.center} numberOfLines={2}>{name}</Strong>
              <Body style={[styles.muted, styles.center]}>{t.completedOn(when(b.completedAt))}</Body>
            </Pressable>
          );
        })}
        <View style={styles.cell}>
          <View style={styles.blank}>
            <Body style={[styles.muted, styles.center]}>{t.nextStampHere}</Body>
          </View>
        </View>
      </View>
      {book.length > 0 && <Body style={styles.muted}>{t.tapStamp}</Body>}
    </View>
  );
}

export function BookStamp({ b, width }: { b: Passport["book"][number]; width: number }) {
  const { t, lang } = useI18n();
  return <Stamp art={b.art} pieces={1} of={1} name={b.name} postmark={postmarkDate(b.completedAt)} width={width} label={b.name ? b.name[lang] || b.name.en : t.aStamp(b.number)} />;
}

const styles = StyleSheet.create({
  card: { flexDirection: "row", alignItems: "center", gap: 16, backgroundColor: colors.card, borderRadius: radius.card, borderWidth: 1.5, borderColor: colors.ink, padding: 16 },
  cardText: { flex: 1, gap: 7, minWidth: 0 },
  kicker: { fontSize: 12, color: colors.muted, letterSpacing: 0.6 },
  big: { fontSize: 24, lineHeight: 28 },
  muted: { color: colors.muted, fontSize: 13 },
  open: { color: colors.forest, fontSize: 15 },
  grill: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 14, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.line },
  grillTitle: { fontSize: 20 },
  headRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 10 },
  title: { fontSize: 22 },
  grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", rowGap: 20 },
  cell: { width: "47%", alignItems: "center", gap: 6 },
  center: { textAlign: "center" },
  blank: { width: 140, aspectRatio: 212 / 262, borderWidth: 2, borderStyle: "dashed", borderColor: colors.line, borderRadius: 6, alignItems: "center", justifyContent: "center", padding: 12 },
});
