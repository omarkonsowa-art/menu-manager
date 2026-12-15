import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { Animated, Easing, StyleSheet, useWindowDimensions, View } from "react-native";

/*
 * The opening fire, after Omar's reference (15 Dec): hand-drawn orange flames with yellow tongues and
 * a brush texture. They come up from the very bottom of the screen and stay low while the app loads.
 * Then they rise up the page (they grow upwards, nothing zooms): a band of fire travels to the top,
 * and the next screen shows up right behind the bottom of the fire, as if the fire burned the
 * loading page away.
 *
 * The drawing is made twice and the two are swapped every 130 ms like stop-motion, so it "boils".
 */

const DRAWINGS = [require("../assets/fire-0.png"), require("../assets/fire-1.png")];
/** The drawings are 1170 × 1500. */
const RATIO = 1500 / 1170;
const ORANGE = "#F0621A";

function Boil({ width, height, still }: { width: number; height: number; still: boolean }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) return;
    const loop = Animated.loop(Animated.timing(v, { toValue: 2, duration: 260, easing: (t) => Math.floor(t * 2) / 2, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [still, v]);
  return (
    <View style={{ width, height }}>
      {DRAWINGS.map((src, i) => (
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

/** Short yellow strokes flying up off the flames, like the reference. */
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
        top: 40,
        left,
        width: 4,
        height: 18,
        borderRadius: 2,
        backgroundColor: "#F7B42A",
        opacity: v.interpolate({ inputRange: [0, 0.15, 0.7, 1], outputRange: [0, 1, 0.9, 0] }),
        transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, -80] }) }, { rotate: `${tilt}deg` }],
      }}
    />
  );
}

/**
 * The loading page (`children`) with the fire over it. `rise`: 0 is no fire (below the bottom edge),
 * 0.3 a low fire along the bottom, 1 the fire has passed the top and the page is gone.
 */
export function FireRise({ rise, still = false, children }: { rise: Animated.Value; still?: boolean; children: ReactNode }) {
  const { width, height: screen } = useWindowDimensions();
  const w = width + 24;
  const h = w * RATIO;
  // Solid fire under the drawing: the band that wipes the page.
  const band = screen * 0.45;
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

  // The top of the fire: below the screen, then low (a third of the drawing showing), then past the top.
  const y = rise.interpolate({ inputRange: [0, 0.3, 1], outputRange: [screen + 30, screen - h * 0.5, -(h + band)] });
  // The page is cut off at the bottom of the fire, so the next screen shows up right behind it.
  const cut = y.interpolate({ inputRange: [-(h + band), screen - (h + band)], outputRange: [-screen, 0], extrapolate: "clamp" });
  const back = Animated.multiply(cut, -1);
  const sparks = useMemo(() => [0.1, 0.28, 0.5, 0.7, 0.9].map((x, i) => ({ left: x * width, delay: i * 230, tilt: i % 2 ? 16 : -14 })), [width]);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View style={[StyleSheet.absoluteFill, { overflow: "hidden", transform: [{ translateY: cut }] }]}>
        <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateY: back }] }]}>{children}</Animated.View>
      </Animated.View>
      <Animated.View style={{ position: "absolute", top: 0, left: -12, width: w, transform: [{ translateY: y }] }}>
        {sparks.map((s, i) => (
          <Spark key={i} left={s.left} delay={s.delay} tilt={s.tilt} still={still} />
        ))}
        <Animated.View style={{ transform: [{ translateX: sway.interpolate({ inputRange: [0, 1], outputRange: [-5, 5] }) }] }}>
          <Boil width={w} height={h} still={still} />
        </Animated.View>
        <View style={{ height: band, marginTop: -2, backgroundColor: ORANGE }} />
      </Animated.View>
    </View>
  );
}
