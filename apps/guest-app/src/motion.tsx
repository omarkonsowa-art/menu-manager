import { useEffect, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, Animated, Easing, Image, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useI18n } from "./i18n";
import { colors } from "./theme";
import { FIRE_H, FIRE_W, Fire, MatchStrike } from "./Fire";

/*
 * Motion, after the mood board: loud but quick. Every piece here stands still when the phone asks
 * for less motion (Reduce Motion / Remove animations).
 */

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduced);
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => sub.remove();
  }, []);
  return reduced;
}

const LOGO = require("../assets/logo-orange.png");
const GRAIN = require("../assets/grain.png");
const LOGO_CREAM = require("../assets/logo-cream.png");

/** Film grain over a dark surface, drifting a step at a time like old stock. */
export function Grain({ live = false, opacity = 0.35 }: { live?: boolean; opacity?: number }) {
  const reduced = useReducedMotion();
  const shift = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!live || reduced) return;
    const loop = Animated.loop(Animated.timing(shift, { toValue: 1, duration: 900, easing: Easing.step0, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [live, reduced, shift]);
  const t = shift.interpolate({ inputRange: [0, 1], outputRange: [0, -37] });
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: "hidden", opacity, pointerEvents: "none" }]}>
      <Animated.View pointerEvents="none" style={{ position: "absolute", top: -80, left: -80, right: -80, bottom: -80, transform: [{ translateX: t }, { translateY: t }] }}>
        <Image source={GRAIN} resizeMode="repeat" style={{ width: "100%", height: "100%" }} />
      </Animated.View>
    </View>
  );
}

/* Whether the opening screen has gone, so a screen under it waits before raising the keyboard. */
let opened = false;
const openedListeners = new Set<() => void>();
export function markOpened() {
  opened = true;
  openedListeners.forEach((l) => l());
}
export function useOpened(): boolean {
  const [is, setIs] = useState(opened);
  useEffect(() => {
    if (opened) return setIs(true);
    const l = () => setIs(true);
    openedListeners.add(l);
    return () => void openedListeners.delete(l);
  }, []);
  return is;
}

/**
 * The opening screen: grain drifting on forest, a match struck to light the grill, then a drawn fire
 * that builds up behind the brush logo as the app loads (Omar, 15 Dec). "Firing up the grill…" shows
 * from the first moment, the tagline after the logo. The fire creeps up while we wait and roars to
 * full once the app is ready; then the screen goes.
 */
export function Opening({ onDone, ready }: { onDone: () => void; ready: boolean }) {
  const { t, font } = useI18n();
  const reduced = useReducedMotion();
  const stamp = useRef(new Animated.Value(0)).current;
  const words = useRef(new Animated.Value(0)).current;
  const firing = useRef(new Animated.Value(0)).current;
  const heat = useRef(new Animated.Value(0)).current;
  const out = useRef(new Animated.Value(1)).current;
  const [shown, setShown] = useState(false);
  const [hot, setHot] = useState(false);
  const [lit, setLit] = useState(false);
  const [striking, setStriking] = useState(!reduced);

  useEffect(() => {
    if (reduced) {
      stamp.setValue(1);
      words.setValue(1);
      firing.setValue(1);
      setShown(true);
      return;
    }
    // The grill line shows at once, while the match is struck.
    Animated.timing(firing, { toValue: 1, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [reduced]);

  // The logo stamps in over the fire once the match has lit it, then the tagline.
  useEffect(() => {
    if (!lit || reduced) return;
    Animated.sequence([
      Animated.spring(stamp, { toValue: 1, friction: 5, tension: 120, useNativeDriver: true }),
      Animated.timing(words, { toValue: 1, duration: 320, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
    ]).start(() => setShown(true));
  }, [lit, reduced, stamp, words]);

  // Once the match touches the grill, the fire creeps most of the way up; the last stretch waits for the app.
  useEffect(() => {
    if (!lit || reduced) return;
    heat.setValue(0.04);
    Animated.timing(heat, { toValue: 0.8, duration: 3000, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
  }, [lit, reduced, heat]);

  // Ready: the flame roars to full, the logo has landed, then the screen leaves.
  useEffect(() => {
    if (!ready || (!lit && !reduced)) return;
    if (reduced) {
      heat.setValue(1);
      return setHot(true);
    }
    heat.stopAnimation((now) => {
      Animated.timing(heat, { toValue: 1, duration: 250 + 700 * (1 - now), easing: Easing.out(Easing.back(1.4)), useNativeDriver: true }).start(() => setHot(true));
    });
  }, [ready, lit, reduced, heat]);

  useEffect(() => {
    if (!shown || !hot) return;
    Animated.timing(out, { toValue: 0, duration: reduced ? 0 : 260, delay: reduced ? 0 : 180, useNativeDriver: true }).start(onDone);
  }, [shown, hot, reduced, out, onDone]);

  const scale = stamp.interpolate({ inputRange: [0, 1], outputRange: [1.35, 1] });
  const rotate = stamp.interpolate({ inputRange: [0, 1], outputRange: ["-6deg", "0deg"] });
  const rise = words.interpolate({ inputRange: [0, 1], outputRange: [14, 0] });
  const lift = firing.interpolate({ inputRange: [0, 1], outputRange: [10, 0] });
  // The orange logo turns cream (with an ink shadow) once the flame climbs up behind it.
  const behind = heat.interpolate({ inputRange: [0, 0.05, 0.2, 1], outputRange: [0, 0, 1, 1] });
  const orange = Animated.multiply(stamp, behind.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }));
  const cream = Animated.multiply(stamp, behind);

  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.opening, { opacity: out }]} accessibilityLabel="Mabroom">
      <Grain live opacity={0.45} />
      <View style={styles.logoBox}>
        <View style={styles.fire}>
          <Fire heat={heat} still={reduced} />
          {striking && !reduced && <MatchStrike onLit={() => setLit(true)} onDone={() => setStriking(false)} />}
        </View>
        <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ scale }, { rotate }] }]}>
          <Animated.Image source={LOGO} style={[styles.logo, { opacity: orange }]} resizeMode="contain" />
          <Animated.Image source={LOGO_CREAM} style={[styles.logo, styles.logoShadow, { opacity: cream, tintColor: colors.ink }]} resizeMode="contain" />
          <Animated.Image source={LOGO_CREAM} style={[styles.logo, { opacity: cream }]} resizeMode="contain" />
        </Animated.View>
      </View>
      <View style={{ alignItems: "center", gap: 6 }}>
        <Animated.Text style={[styles.tagline, { fontFamily: "IBMPlexSansArabic_700Bold", opacity: words, transform: [{ translateY: rise }] }]}>تزعلك الدنيا يرضيك واحد مبروم</Animated.Text>
        <Animated.Text style={[styles.firing, { fontFamily: font.heading, opacity: firing, transform: [{ translateY: lift }] }]}>{t.firingUp}</Animated.Text>
      </View>
      <View style={styles.checker}>
        {[0, 1].map((row) => (
          <View key={row} style={styles.checkerRow}>
            {Array.from({ length: 64 }, (_, i) => (
              <View key={i} style={[styles.square, { backgroundColor: (i + row) % 2 ? colors.orange : colors.forest }]} />
            ))}
          </View>
        ))}
      </View>
    </Animated.View>
  );
}

/** Content that rises into place when it first shows (cards on Home). */
export function Rise({ children, delay = 0, style }: { children: ReactNode; delay?: number; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const v = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  useEffect(() => {
    if (reduced) return v.setValue(1);
    Animated.timing(v, { toValue: 1, duration: 380, delay, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [reduced, delay, v]);
  return <Animated.View style={[style, { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }] }]}>{children}</Animated.View>;
}

/** A soft cream shimmer standing in for content that is on its way. Never a spinner on the menu. */
export function Shimmer({ style }: { style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduced) return;
    const loop = Animated.loop(Animated.timing(v, { toValue: 1, duration: 1200, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [reduced, v]);
  return (
    <View style={[{ backgroundColor: "#EADDB9", overflow: "hidden" }, style]}>
      <Animated.View style={{ position: "absolute", top: 0, bottom: 0, width: 140, backgroundColor: "#F6EED8", opacity: 0.8, transform: [{ translateX: v.interpolate({ inputRange: [0, 1], outputRange: [-160, 420] }) }, { skewX: "-12deg" }] }} />
    </View>
  );
}

/** The menu while it loads: chips, a heading and dish cards in shimmer. */
export function MenuSkeleton() {
  return (
    <View style={{ padding: 16, gap: 12 }}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Shimmer style={{ width: 110, height: 42, borderRadius: 21 }} />
        <Shimmer style={{ width: 90, height: 42, borderRadius: 21 }} />
        <Shimmer style={{ width: 100, height: 42, borderRadius: 21 }} />
      </View>
      <Shimmer style={{ width: 160, height: 28, borderRadius: 8, marginTop: 8 }} />
      {[0, 1, 2, 3].map((i) => (
        <View key={i} style={{ flexDirection: "row", gap: 12 }}>
          <View style={{ flex: 1, gap: 8, paddingTop: 6 }}>
            <Shimmer style={{ height: 18, width: "70%", borderRadius: 6 }} />
            <Shimmer style={{ height: 12, width: "95%", borderRadius: 6 }} />
            <Shimmer style={{ height: 12, width: "55%", borderRadius: 6 }} />
          </View>
          <Shimmer style={{ width: 96, height: 96, borderRadius: 14 }} />
        </View>
      ))}
    </View>
  );
}

/** Scales up for a beat whenever `value` changes (the order count after Add). */
export function Pop({ value, children }: { value: unknown; children: ReactNode }) {
  const reduced = useReducedMotion();
  const v = useRef(new Animated.Value(1)).current;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    if (reduced) return;
    v.setValue(1.18);
    Animated.spring(v, { toValue: 1, friction: 4, tension: 160, useNativeDriver: true }).start();
  }, [value, reduced, v]);
  return <Animated.View style={{ transform: [{ scale: v }] }}>{children}</Animated.View>;
}

/** A "live" dot that breathes while the order can still change. */
export function LiveDot({ color = colors.kiwi }: { color?: string }) {
  const reduced = useReducedMotion();
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduced) return;
    const loop = Animated.loop(Animated.timing(v, { toValue: 1, duration: 1400, easing: Easing.out(Easing.quad), useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [reduced, v]);
  return (
    <View style={styles.dotWrap}>
      {!reduced && <Animated.View style={[styles.dot, styles.ring, { backgroundColor: color, opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.6, 0] }), transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, 2.6] }) }] }]} />}
      <View style={[styles.dot, { backgroundColor: color }]} />
    </View>
  );
}

/**
 * How far along the order is: a track that fills to `step` of `of`, with a stamp riding its edge.
 * Fills smoothly when the order moves; jumps when the phone asks for less motion.
 */
export function Progress({ step, of, failed }: { step: number; of: number; failed?: boolean }) {
  const reduced = useReducedMotion();
  const { rtl } = useI18n();
  const target = of > 1 ? Math.max(0, Math.min(1, step / (of - 1))) : 1;
  const v = useRef(new Animated.Value(reduced ? target : 0)).current;
  useEffect(() => {
    if (reduced) return v.setValue(target);
    Animated.spring(v, { toValue: target, friction: 9, tension: 40, useNativeDriver: false }).start();
  }, [target, reduced, v]);
  const width = v.interpolate({ inputRange: [0, 1], outputRange: ["0%", "100%"] });
  return (
    <View style={styles.track}>
      {/* Anchored by side, not by flex direction, so it fills from the start in both languages. */}
      <Animated.View style={[styles.fill, { [rtl ? "right" : "left"]: 0, width, backgroundColor: failed ? colors.tomato : colors.sunshine }]} />
      <View style={styles.ticks}>
        {Array.from({ length: of }, (_, i) => (
          <View key={i} style={[styles.tick, { [rtl ? "right" : "left"]: `${of > 1 ? (i / (of - 1)) * 100 : 0}%` }, i <= step && styles.tickOn]} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  opening: { backgroundColor: colors.forest, alignItems: "center", justifyContent: "center", gap: 18, zIndex: 100 },
  logoBox: { width: 220, height: 140, marginTop: 150 },
  /* The fire behind the logo, growing from its base (Omar, 15 Dec). */
  fire: { position: "absolute", width: FIRE_W, height: FIRE_H, left: (220 - FIRE_W) / 2, bottom: 6 },
  logo: { position: "absolute", top: 0, left: 0, width: 220, height: 140 },
  logoShadow: { top: 3, left: 2 },
  tagline: { color: colors.sunshine, fontSize: 16, writingDirection: "rtl" },
  firing: { color: colors.cream, fontSize: 18 },
  checker: { position: "absolute", left: 0, right: 0, bottom: 0, height: 14, overflow: "hidden" },
  checkerRow: { flexDirection: "row", height: 7 },
  square: { width: 7, height: 7 },
  dotWrap: { width: 10, height: 10, alignItems: "center", justifyContent: "center" },
  dot: { width: 10, height: 10, borderRadius: 5 },
  ring: { position: "absolute" },
  track: { height: 14, borderRadius: 7, borderWidth: 2, borderColor: colors.ink, backgroundColor: colors.cream, overflow: "visible", position: "relative" },
  fill: { position: "absolute", top: 0, bottom: 0, borderRadius: 5 },
  ticks: { position: "absolute", top: 0, bottom: 0, left: 5, right: 5 },
  tick: { position: "absolute", top: 1, width: 8, height: 8, marginLeft: -4, marginRight: -4, borderRadius: 4, backgroundColor: colors.line, borderWidth: 1.5, borderColor: colors.ink },
  tickOn: { backgroundColor: colors.forest },
});
