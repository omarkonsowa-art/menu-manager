import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { Animated, Easing, Image, StyleSheet, useWindowDimensions, View } from "react-native";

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
 * bottom, 1 the fire has passed the top and the page is gone. It is one piece: the low fire grows
 * into the tall one as it rises, the body below it is more of the same drawing stacked so each copy's
 * flames lick up over the one above (no flat colour, no seam), and it ends in the tall drawing
 * mirrored, so the trailing edge is ragged flames.
 */
export function FireRise({ rise, still = false, children }: { rise: Animated.Value; still?: boolean; children: ReactNode }) {
  const { width, height: screen } = useWindowDimensions();
  const w = width + 16;
  const lowH = w * LOW_RATIO;
  const tallH = w * TALL_RATIO;
  const step = tallH * 0.35;
  const copies = Math.max(2, Math.ceil(screen / step));
  const mid = copies * step;
  const sway = useLoop(still, 650);
  const flicker = useLoop(still, 420);

  // The band's top. Loading: the low fire comes up from below to sit along the bottom edge. Then the
  // whole band travels up past the top of the screen.
  const travel = 2 * tallH + mid;
  // While loading only the low fire is on screen, its base on the bottom edge. Staggered: first the
  // body of the fire (the big flame, with the rest of the fire under it) comes up from below and
  // swallows the low fire's base, so its edge never shows; then all of it climbs the page as one.
  const base = tallH * 0.86;
  const hold = 0.37;
  const y = rise.interpolate({ inputRange: [0, 0.3, hold, 1], outputRange: [screen - base + lowH, screen - base, screen - base, -travel - 20] });
  const bodyY = rise.interpolate({ inputRange: [0.3, hold], outputRange: [base + 20, 0], extrapolate: "clamp" });
  const lowOp = rise.interpolate({ inputRange: [hold, 0.45], outputRange: [1, 0], extrapolate: "clamp" });
  const stretch = flicker.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1.03] });
  // The page is cut off just inside the trailing flames, so the next screen shows through the gaps
  // between the downward flames and then fully behind them.
  const edge = tallH + mid + tallH * 0.1;
  const cut = y.interpolate({ inputRange: [-edge, screen - edge], outputRange: [-screen, 0], extrapolate: "clamp" });
  const back = Animated.multiply(cut, -1);
  const sparks = useMemo(() => [0.08, 0.3, 0.52, 0.74, 0.92].map((x, i) => ({ left: x * width, delay: i * 260, tilt: i % 2 ? 16 : -14 })), [width]);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View style={[StyleSheet.absoluteFill, { overflow: "hidden", transform: [{ translateY: cut }] }]}>
        <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateY: back }] }]}>{children}</Animated.View>
      </Animated.View>
      <Animated.View
        style={{ position: "absolute", top: 0, left: -8, width: w, transform: [{ translateY: y }, { translateX: sway.interpolate({ inputRange: [0, 1], outputRange: [-4, 4] }) }] }}
      >
        <Animated.Image
          source={LOW}
          resizeMode="stretch"
          style={{ position: "absolute", top: base - lowH, width: w, height: lowH, opacity: lowOp, transformOrigin: "bottom", transform: [{ scaleY: flicker.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1.03] }) }] }}
        />
        {sparks.map((s, i) => (
          <Spark key={i} left={s.left} bottom={tallH - base + lowH * 0.7} delay={s.delay} tilt={s.tilt} still={still} />
        ))}
        <Animated.View style={{ transform: [{ translateY: bodyY }] }}>
          {/* Behind the small gaps in the dense part, so the page cut never shows. */}
          <View style={{ position: "absolute", left: 0, width: w, top: tallH, height: mid + tallH * 0.3, backgroundColor: ORANGE }} />
          <View style={{ width: w, height: tallH }}>
            <Animated.Image source={TALL} resizeMode="stretch" style={{ position: "absolute", bottom: 0, width: w, height: tallH, transformOrigin: "bottom", transform: [{ scaleY: stretch }] }} />
          </View>
          {Array.from({ length: copies }, (_, i) => (
            <Animated.Image
              key={i}
              source={TALL}
              resizeMode="stretch"
              style={{ position: "absolute", left: 0, top: step * (i + 1), width: w, height: tallH, transform: i < copies - 1 && i % 2 === 0 ? [{ scaleX: -1 }] : [] }}
            />
          ))}
          {/* The trailing edge: the drawing mirrored, so the fire ends in uneven downward flames. */}
          <Image source={TALL} resizeMode="stretch" style={{ position: "absolute", left: 0, top: tallH + mid, width: w, height: tallH, transform: [{ scaleY: -1 }] }} />
        </Animated.View>
      </Animated.View>
    </View>
  );
}
