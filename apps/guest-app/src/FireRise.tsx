import { useEffect, useMemo, useRef } from "react";
import { Animated, Easing, StyleSheet, useWindowDimensions, View } from "react-native";

/*
 * The opening fire, after Omar's reference (15 Dec): hand-drawn orange and yellow flames with a
 * dry-brush texture rise from the bottom of the screen. Low while the app loads, then they climb to
 * engulf the whole page, which is the hand-off to Home.
 *
 * Two layers (a deep-orange back, an orange and yellow front), each drawn twice and swapped every
 * 130 ms like stop-motion so the flames "boil", with a sway and a flicker. Under each drawing a block
 * of the same colour runs down past the screen, so a risen fire covers everything.
 */

const BACK = [require("../assets/fire-back0.png"), require("../assets/fire-back1.png")];
const FRONT = [require("../assets/fire-front0.png"), require("../assets/fire-front1.png")];
/** The drawings are 1170 × 1300. */
const RATIO = 1300 / 1170;
const DEEP = "#D64614";
const ORANGE = "#F06018";

function Boil({ sources, width, height, still }: { sources: number[]; width: number; height: number; still: boolean }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) return;
    const loop = Animated.loop(Animated.timing(v, { toValue: 2, duration: 260, easing: (t) => Math.floor(t * 2) / 2, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [still, v]);
  return (
    <View style={{ width, height }}>
      {sources.map((src, i) => (
        <Animated.Image
          key={i}
          source={src}
          resizeMode="stretch"
          style={[StyleSheet.absoluteFill, { width, height, opacity: v.interpolate({ inputRange: [0, 0.999, 1, 1.999, 2], outputRange: i === 0 ? [1, 1, 0, 0, 1] : [0, 0, 1, 1, 0] }) }]}
        />
      ))}
    </View>
  );
}

function Sparks({ width, still }: { width: number; still: boolean }) {
  const sparks = useMemo(
    () => [
      { x: 0.12, d: 0 },
      { x: 0.3, d: 500 },
      { x: 0.55, d: 250 },
      { x: 0.72, d: 800 },
      { x: 0.88, d: 350 },
    ],
    [],
  );
  return (
    <>
      {sparks.map((s, i) => (
        <Spark key={i} left={s.x * width} delay={s.d} still={still} tilt={i % 2 ? 18 : -14} />
      ))}
    </>
  );
}

function Spark({ left, delay, still, tilt }: { left: number; delay: number; still: boolean; tilt: number }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) return;
    const loop = Animated.loop(Animated.sequence([Animated.timing(v, { toValue: 0, duration: 0, useNativeDriver: true }), Animated.timing(v, { toValue: 1, duration: 1100, easing: Easing.out(Easing.quad), useNativeDriver: true })]));
    const id = setTimeout(() => loop.start(), delay);
    return () => {
      clearTimeout(id);
      loop.stop();
    };
  }, [still, v, delay]);
  if (still) return null;
  return (
    <Animated.View
      style={{
        position: "absolute",
        top: -10,
        left,
        width: 4,
        height: 16,
        borderRadius: 2,
        backgroundColor: "#FCB628",
        opacity: v.interpolate({ inputRange: [0, 0.15, 0.7, 1], outputRange: [0, 1, 0.9, 0] }),
        transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, -70] }) }, { rotate: `${tilt}deg` }],
      }}
    />
  );
}

/**
 * The fire, its height set by `rise`: 0 is a low fire along the bottom edge, 0.3 reaches the words,
 * 1 has engulfed the whole page (the drawings grow until their flames fill it).
 */
export function FireRise({ rise, still = false }: { rise: Animated.Value; still?: boolean }) {
  const { width, height: screen } = useWindowDimensions();
  const h = width * RATIO;
  const sway = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(sway, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(sway, { toValue: 0, duration: 700, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [still, sway]);

  // Where the top of each drawing sits: low, only its tips showing, up to its whole height showing
  // at the bottom of the screen, while it grows (from its base) until its flames fill the page.
  const top = (low: number) => rise.interpolate({ inputRange: [0, 1], outputRange: [screen - h * low, screen - h] });
  const grow = (big: number) => rise.interpolate({ inputRange: [0, 0.3, 1], outputRange: [1, 1.05, big] });
  const layer = (sources: number[], color: string, low: number, big: number, dir: number, sparks: boolean) => (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: -12,
        width: width + 24,
        transformOrigin: "bottom",
        transform: [{ translateY: top(low) }, { translateX: sway.interpolate({ inputRange: [0, 1], outputRange: [-6 * dir, 6 * dir] }) }],
      }}
    >
      <Animated.View style={{ transformOrigin: "bottom", transform: [{ scale: grow(big) }, { scaleY: sway.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1.03] }) }] }}>
        {sparks && <Sparks width={width} still={still} />}
        <Boil sources={sources} width={width + 24} height={h} still={still} />
      </Animated.View>
      <View style={{ height: screen + 40, marginTop: -2, backgroundColor: color }} />
    </Animated.View>
  );

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {layer(BACK, DEEP, 0.6, (screen * 2.1) / h, 1, true)}
      {layer(FRONT, ORANGE, 0.58, (screen * 1.7) / h, -1, false)}
    </View>
  );
}
