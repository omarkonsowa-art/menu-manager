import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { Animated, Easing, StyleSheet, useWindowDimensions, View } from "react-native";

/*
 * The opening fire, from Omar's two reference panels (15 Dec), used as the drawings themselves: the
 * low fire burns along the bottom of the loading page while the app loads; then the tall fire rises
 * up the page (it travels upwards, nothing zooms) and the next screen shows up behind it. The fire's
 * trailing edge is ragged like the flames (the tall drawing turned upside down), never a straight line.
 */

const LOW = require("../assets/fire-low.webp");
const TALL = require("../assets/fire-tall.webp");
/** Drawing sizes: low 1200 × 724, tall 1204 × 1764. */
const LOW_RATIO = 724 / 1200;
const TALL_RATIO = 1764 / 1204;
const ORANGE = "#F25608";

function useLoop(still: boolean, ms: number) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 1, duration: ms, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(v, { toValue: 0, duration: ms, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [still, v, ms]);
  return v;
}

/** Short yellow strokes flying up off the flames, like the reference. */
function Spark({ left, bottom, delay, still, tilt }: { left: number; bottom: number; delay: number; still: boolean; tilt: number }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) return;
    const loop = Animated.loop(Animated.sequence([Animated.timing(v, { toValue: 0, duration: 0, useNativeDriver: true }), Animated.timing(v, { toValue: 1, duration: 1200, easing: Easing.out(Easing.quad), useNativeDriver: true })]));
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
        bottom,
        left,
        width: 4,
        height: 16,
        borderRadius: 2,
        backgroundColor: "#F2B33A",
        opacity: v.interpolate({ inputRange: [0, 0.15, 0.7, 1], outputRange: [0, 1, 0.9, 0] }),
        transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, -70] }) }, { rotate: `${tilt}deg` }],
      }}
    />
  );
}

/**
 * The loading page (`children`) with the fire. `rise`: 0 no fire, 0.3 the low fire is up along the
 * bottom, 1 the tall fire has passed the top and the page is gone.
 */
export function FireRise({ rise, still = false, children }: { rise: Animated.Value; still?: boolean; children: ReactNode }) {
  const { width, height: screen } = useWindowDimensions();
  const w = width + 16;
  const lowH = w * LOW_RATIO;
  const tallH = w * TALL_RATIO;
  const solid = screen * 0.2;
  const sway = useLoop(still, 650);
  const flicker = useLoop(still, 420);

  // The low fire comes up from below the bottom edge.
  const lowY = rise.interpolate({ inputRange: [0, 0.3, 1], outputRange: [lowH, 0, 0], extrapolate: "clamp" });
  // The tall fire's top: below the screen until loading is done, then up past the top of the screen.
  const travel = 2 * tallH + solid;
  const y = rise.interpolate({ inputRange: [0, 0.3, 1], outputRange: [screen + 20, screen + 20, -travel] });
  // The page is cut off where the ragged trailing edge starts to open up, so the next screen shows
  // through the gaps between the downward flames and then fully behind them.
  const edge = tallH + solid + 4;
  const cut = y.interpolate({ inputRange: [-edge, screen - edge], outputRange: [-screen, 0], extrapolate: "clamp" });
  const back = Animated.multiply(cut, -1);
  const sparks = useMemo(() => [0.08, 0.3, 0.52, 0.74, 0.92].map((x, i) => ({ left: x * width, delay: i * 260, tilt: i % 2 ? 16 : -14 })), [width]);
  const lick = { transformOrigin: "bottom" as const, transform: [{ translateX: sway.interpolate({ inputRange: [0, 1], outputRange: [-4, 4] }) }, { scaleY: flicker.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1.03] }) }] };

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View style={[StyleSheet.absoluteFill, { overflow: "hidden", transform: [{ translateY: cut }] }]}>
        <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateY: back }] }]}>
          {children}
          <Animated.View style={{ position: "absolute", left: -8, bottom: 0, width: w, height: lowH, transform: [{ translateY: lowY }] }}>
            <Animated.Image source={LOW} resizeMode="stretch" style={[{ width: w, height: lowH }, lick]} />
            {sparks.map((s, i) => (
              <Spark key={i} left={s.left} bottom={lowH * 0.7} delay={s.delay} tilt={s.tilt} still={still} />
            ))}
          </Animated.View>
        </Animated.View>
      </Animated.View>
      <Animated.View style={{ position: "absolute", top: 0, left: -8, width: w, transform: [{ translateY: y }] }}>
        <Animated.Image source={TALL} resizeMode="stretch" style={[{ width: w, height: tallH }, lick]} />
        <View style={{ height: solid, marginTop: -2, backgroundColor: ORANGE }} />
        {/* The trailing edge: the same fire upside down, so it ends in uneven flames. */}
        <Animated.Image source={TALL} resizeMode="stretch" style={{ width: w, height: tallH, marginTop: -2, transform: [{ rotate: "180deg" }] }} />
      </Animated.View>
    </View>
  );
}
