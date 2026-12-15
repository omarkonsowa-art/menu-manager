import { useEffect, useMemo, useRef } from "react";
import { Animated, Easing, View, type ImageSourcePropType } from "react-native";

/*
 * A drawn fire for the opening screen (Omar, 15 Dec): soft tongues of flame rise from the grill, drift
 * in, shrink and fade, layered red, orange, yellow and a pale core, with embers above. How big it is
 * follows `heat` (0 to 1), so it starts as a lick of flame and builds up while the app loads.
 * About 45 small images moved by the native driver; no video, no extra library.
 */

const RED = require("../assets/fire-red.png");
const ORANGE = require("../assets/fire-orange.png");
const YELLOW = require("../assets/fire-yellow.png");
const CORE = require("../assets/fire-core.png");

export const FIRE_W = 280;
export const FIRE_H = 380;

interface Layer {
  src: ImageSourcePropType;
  count: number;
  size: number;
  rise: number;
  spread: number;
  life: number;
  opacity: number;
}

const LAYERS: Layer[] = [
  { src: RED, count: 12, size: 140, rise: 0.74, spread: 0.3, life: 1150, opacity: 0.9 },
  { src: ORANGE, count: 14, size: 116, rise: 0.62, spread: 0.26, life: 980, opacity: 0.95 },
  { src: YELLOW, count: 12, size: 86, rise: 0.44, spread: 0.18, life: 820, opacity: 1 },
  { src: CORE, count: 7, size: 56, rise: 0.22, spread: 0.1, life: 640, opacity: 1 },
];

/** The same flame on every open: a small seeded random. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

interface Particle {
  layer: Layer;
  x: number;
  sway: number;
  phase: number;
  life: number;
  rise: number;
}

function particles(): Particle[] {
  const r = seeded(7);
  const out: Particle[] = [];
  for (const layer of LAYERS) {
    for (let i = 0; i < layer.count; i++) {
      out.push({
        layer,
        x: (r() * 2 - 1) * layer.spread * FIRE_W,
        sway: (r() * 2 - 1) * 14,
        phase: i / layer.count + r() * 0.08,
        life: layer.life * (0.85 + r() * 0.3),
        rise: layer.rise * (0.8 + r() * 0.35),
      });
    }
  }
  return out;
}

function Tongue({ p, still }: { p: Particle; still: boolean }) {
  const v = useRef(new Animated.Value(still ? 0.35 + p.phase * 0.3 : 0)).current;
  useEffect(() => {
    if (still) return;
    // Start part-way through its life, so the fire is already full on the first frame.
    v.setValue(p.phase % 1);
    const first = Animated.timing(v, { toValue: 1, duration: p.life * (1 - (p.phase % 1)), easing: Easing.linear, useNativeDriver: true });
    const loop = Animated.loop(Animated.sequence([Animated.timing(v, { toValue: 0, duration: 0, useNativeDriver: true }), Animated.timing(v, { toValue: 1, duration: p.life, easing: Easing.linear, useNativeDriver: true })]));
    first.start(({ finished }) => finished && loop.start());
    return () => {
      first.stop();
      loop.stop();
    };
  }, [still, p, v]);
  const size = p.layer.size;
  return (
    <Animated.Image
      source={p.layer.src}
      resizeMode="stretch"
      style={{
        position: "absolute",
        bottom: -size * 0.25,
        left: FIRE_W / 2 - size / 2,
        width: size,
        height: size * 1.25,
        opacity: v.interpolate({ inputRange: [0, 0.12, 0.6, 1], outputRange: [0, p.layer.opacity, p.layer.opacity * 0.7, 0] }),
        transform: [
          // Tongues lean in as they rise, so the fire comes to a point.
          { translateX: v.interpolate({ inputRange: [0, 0.5, 1], outputRange: [p.x, p.x * 0.45 + p.sway, p.x * 0.15 - p.sway * 0.5] }) },
          { translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, -p.rise * FIRE_H], easing: Easing.out(Easing.quad) }) },
          { scale: v.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0.7, 1, 0.25] }) },
        ],
      }}
    />
  );
}

function Ember({ i, still }: { i: number; still: boolean }) {
  const r = useMemo(() => seeded(100 + i), [i]);
  const { x, drift, life, delay } = useMemo(() => ({ x: (r() * 2 - 1) * 60, drift: (r() * 2 - 1) * 40, life: 1400 + r() * 900, delay: r() * 1400 }), [r]);
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) return;
    const loop = Animated.loop(Animated.sequence([Animated.timing(v, { toValue: 0, duration: 0, useNativeDriver: true }), Animated.timing(v, { toValue: 1, duration: life, easing: Easing.out(Easing.quad), useNativeDriver: true })]));
    const id = setTimeout(() => loop.start(), delay);
    return () => {
      clearTimeout(id);
      loop.stop();
    };
  }, [still, v, life, delay]);
  if (still) return null;
  return (
    <Animated.View
      style={{
        position: "absolute",
        bottom: FIRE_H * 0.3,
        left: FIRE_W / 2 - 2,
        width: 4,
        height: 4,
        borderRadius: 2,
        backgroundColor: i % 2 ? "#FFD66B" : "#FF9A3C",
        opacity: v.interpolate({ inputRange: [0, 0.1, 0.8, 1], outputRange: [0, 1, 0.8, 0] }),
        transform: [{ translateX: v.interpolate({ inputRange: [0, 1], outputRange: [x, x + drift] }) }, { translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, -FIRE_H * 0.75] }) }],
      }}
    />
  );
}

/** The fire, sized by `heat` (0: out, 1: full) and growing from its base. */
export function Fire({ heat, still = false }: { heat: Animated.Value; still?: boolean }) {
  const ps = useMemo(particles, []);
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        width: FIRE_W,
        height: FIRE_H,
        transformOrigin: "bottom",
        opacity: heat.interpolate({ inputRange: [0, 0.03, 1], outputRange: [0, 1, 1], extrapolate: "clamp" }),
        transform: [{ scaleX: heat.interpolate({ inputRange: [0, 1], outputRange: [0.25, 1] }) }, { scaleY: heat.interpolate({ inputRange: [0, 1], outputRange: [0.12, 1] }) }],
      }}
    >
      {ps.map((p, i) => (
        <Tongue key={i} p={p} still={still} />
      ))}
      {Array.from({ length: 7 }, (_, i) => (
        <Ember key={i} i={i} still={still} />
      ))}
    </Animated.View>
  );
}

/**
 * A match struck along a strip: it scrapes across, sparks fly, the head catches, and it dips to the
 * grill to light the fire. `onLit` fires when the match touches the grill.
 */
export function MatchStrike({ onLit, onDone }: { onLit: () => void; onDone: () => void }) {
  const slide = useRef(new Animated.Value(0)).current;
  const spark = useRef(new Animated.Value(0)).current;
  const lit = useRef(new Animated.Value(0)).current;
  const dip = useRef(new Animated.Value(0)).current;
  const gone = useRef(new Animated.Value(1)).current;
  const sparks = useMemo(() => {
    const r = seeded(42);
    return Array.from({ length: 12 }, () => ({ dx: 20 + r() * 70, dy: -(10 + r() * 60), fall: 20 + r() * 30 }));
  }, []);

  useEffect(() => {
    Animated.sequence([
      Animated.delay(120),
      Animated.timing(slide, { toValue: 1, duration: 300, easing: Easing.in(Easing.quad), useNativeDriver: true }),
      Animated.parallel([
        Animated.timing(spark, { toValue: 1, duration: 480, easing: Easing.out(Easing.quad), useNativeDriver: true }),
        Animated.timing(lit, { toValue: 1, duration: 260, easing: Easing.out(Easing.back(2)), useNativeDriver: true }),
      ]),
      Animated.timing(dip, { toValue: 1, duration: 320, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }),
    ]).start(() => {
      onLit();
      Animated.timing(gone, { toValue: 0, duration: 260, useNativeDriver: true }).start(onDone);
    });
  }, []);

  // The match: strikes left to right along the strip, then swings down to the grill in the middle.
  const x = Animated.add(slide.interpolate({ inputRange: [0, 1], outputRange: [-62, 44] }), dip.interpolate({ inputRange: [0, 1], outputRange: [0, -44] }));
  const y = dip.interpolate({ inputRange: [0, 1], outputRange: [0, 42] });
  const tilt = dip.interpolate({ inputRange: [0, 1], outputRange: ["-58deg", "-20deg"] });
  return (
    <Animated.View pointerEvents="none" style={{ position: "absolute", width: FIRE_W, height: 160, bottom: -26, left: 0, opacity: gone, transformOrigin: "bottom", transform: [{ scale: 1.6 }] }}>
      {/* The striking strip. */}
      <Animated.View style={{ position: "absolute", left: FIRE_W / 2 - 70, bottom: 58, width: 140, height: 12, borderRadius: 3, backgroundColor: "#4A2A18", borderWidth: 2, borderColor: "#14110F", opacity: dip.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }} />
      {/* Sparks from where the head left the strip. */}
      {sparks.map((s, i) => (
        <Animated.View
          key={i}
          style={{
            position: "absolute",
            left: FIRE_W / 2 + 42,
            bottom: 70,
            width: 4,
            height: 4,
            borderRadius: 2,
            backgroundColor: i % 3 ? "#FFD66B" : "#FFFFFF",
            opacity: spark.interpolate({ inputRange: [0, 0.05, 0.7, 1], outputRange: [0, 1, 0.8, 0] }),
            transform: [{ translateX: spark.interpolate({ inputRange: [0, 1], outputRange: [0, s.dx] }) }, { translateY: spark.interpolate({ inputRange: [0, 0.6, 1], outputRange: [0, s.dy, s.dy + s.fall] }) }],
          }}
        />
      ))}
      {/* The match, pivoting near its head. */}
      <Animated.View style={{ position: "absolute", left: FIRE_W / 2 - 6, bottom: -26, width: 12, height: 96, transformOrigin: "top", transform: [{ translateX: x }, { translateY: y }, { rotate: tilt }] }}>
        <View style={{ position: "absolute", top: 8, left: 3, width: 6, height: 88, borderRadius: 2, backgroundColor: "#D9A86C", borderWidth: 1.5, borderColor: "#14110F" }} />
        <View style={{ position: "absolute", top: 0, left: 0, width: 12, height: 16, borderRadius: 6, backgroundColor: "#8E1F16", borderWidth: 1.5, borderColor: "#14110F" }} />
        {/* The head catching: a small flame pointing up the screen whatever the tilt. */}
        <Animated.Image
          source={ORANGE}
          resizeMode="stretch"
          style={{ position: "absolute", top: -34, left: -14, width: 40, height: 50, opacity: lit, transform: [{ scale: lit }] }}
        />
        <Animated.Image source={YELLOW} resizeMode="stretch" style={{ position: "absolute", top: -20, left: -6, width: 24, height: 30, opacity: lit, transform: [{ scale: lit }] }} />
      </Animated.View>
    </Animated.View>
  );
}
