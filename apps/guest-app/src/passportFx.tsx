import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Haptics from "expo-haptics";
import { createAudioPlayer, setAudioModeAsync } from "expo-audio";
import type { Passport } from "./api";
import { useI18n } from "./i18n";
import { useIsFocused } from "expo-router";
import { useOpened, useReducedMotion } from "./motion";
import { useSession } from "./session";
import { postmarkDate, Stamp } from "./Stamp";

/*
 * Passport motion (Omar's brief): when the guest comes back with new pieces, the torn fragment
 * flies into its place on the stamp; when a stamp is finished, the postmark lands on it before the
 * next blank stamp shows. It plays once per change, on whichever screen shows the stamp first.
 * Reduce Motion skips it. Sounds are optional (a switch on the passport, on by default) and follow
 * the phone's silent switch.
 */

const SOUNDS = { tear: require("../assets/sounds/tear.wav"), stamp: require("../assets/sounds/stamp.wav") };
const SOUND_KEY = "passport.sounds";
const native = Platform.OS !== "web";

interface Seen {
  /** Pieces ever collected, counted across stamps. */
  total: number;
  /** Stamps in the book. */
  book: number;
}

const seenKey = (customerId: string) => `passport.seen.${customerId}`;
/** Pieces ever collected for this passport. */
export const piecesTotal = (p: Passport) => (p.stampNumber - 1) * p.piecesPerStamp + p.pieces;

/** In memory too, so Home and the passport never play the same moment twice. */
const seenNow = new Map<string, Seen>();

async function readSeen(customerId: string): Promise<Seen | null> {
  const known = seenNow.get(customerId);
  if (known) return known;
  try {
    const raw = await AsyncStorage.getItem(seenKey(customerId));
    const s = raw ? (JSON.parse(raw) as Seen) : null;
    if (s) seenNow.set(customerId, s);
    return s;
  } catch {
    return null;
  }
}

function writeSeen(customerId: string, s: Seen) {
  seenNow.set(customerId, s);
  void AsyncStorage.setItem(seenKey(customerId), JSON.stringify(s)).catch(() => undefined);
}

/* ---------- sounds ---------- */

let soundsOn: boolean | null = null;
const soundListeners = new Set<(on: boolean) => void>();
let audioReady = false;

async function loadSoundsOn(): Promise<boolean> {
  if (soundsOn !== null) return soundsOn;
  try {
    soundsOn = (await AsyncStorage.getItem(SOUND_KEY)) !== "off";
  } catch {
    soundsOn = true;
  }
  return soundsOn;
}

/** The passport's Sounds switch. On by default. */
export function usePassportSounds(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(soundsOn ?? true);
  useEffect(() => {
    void loadSoundsOn().then(setOn);
    soundListeners.add(setOn);
    return () => void soundListeners.delete(setOn);
  }, []);
  const set = useCallback((next: boolean) => {
    soundsOn = next;
    void AsyncStorage.setItem(SOUND_KEY, next ? "on" : "off").catch(() => undefined);
    soundListeners.forEach((l) => l(next));
  }, []);
  return [on, set];
}

/** A short one-off sound, quiet in silent mode and mixed under whatever else is playing. */
export async function playSound(name: keyof typeof SOUNDS) {
  if (!(await loadSoundsOn())) return;
  try {
    if (!audioReady) {
      audioReady = true;
      await setAudioModeAsync({ playsInSilentMode: false, interruptionMode: "mixWithOthers", shouldPlayInBackground: false });
    }
    const player = createAudioPlayer(SOUNDS[name]);
    player.volume = 0.7;
    player.play();
    setTimeout(() => player.release(), 2500);
  } catch {
    // A sound is a nicety; never let it break the passport.
  }
}

/** The current mystery stamp with the pieces collected so far (no motion). */
export function CurrentStamp({ p, width }: { p: Passport; width: number }) {
  const { t } = useI18n();
  return <Stamp art={p.current?.art ?? null} pieces={p.pieces} of={p.piecesPerStamp} order={p.current?.revealOrder} width={width} label={t.stampLabel(p.pieces, p.piecesPerStamp)} />;
}

/* ---------- the moment ---------- */

export interface Moment {
  /** A stamp the guest finished since they last looked: the postmark lands on it first. */
  finished: Passport["book"][number] | null;
  /** Pieces of the current stamp that are new, in reveal order. */
  fresh: number[];
}

/** What changed since the guest last saw their passport, or null while loading / nothing new. */
export function usePassportMoment(p: Passport): [Moment | null, () => void] {
  const { customer } = useSession();
  const id = customer?.id ?? "guest";
  const [moment, setMoment] = useState<Moment | null>(null);
  const total = piecesTotal(p);
  const book = p.book.length;
  // Only once the opening fire has gone and this screen is the one on top, so it is seen.
  const opened = useOpened();
  const focused = useIsFocused();
  const visible = opened && focused;
  useEffect(() => {
    if (!visible) return;
    let live = true;
    void readSeen(id).then((seen) => {
      if (!live) return;
      if (!seen || total < seen.total) {
        // First look on this phone, or a refund set things back: remember quietly.
        writeSeen(id, { total, book });
        return;
      }
      const finished = book > seen.book ? (p.book[0] ?? null) : null;
      const k = Math.max(0, Math.min(p.pieces, total - seen.total));
      if (!finished && k === 0) return;
      const order = p.current?.revealOrder ?? Array.from({ length: p.piecesPerStamp }, (_, i) => i);
      // Claim the moment at once so another screen showing the stamp does not play it too.
      writeSeen(id, { total, book });
      setMoment({ finished, fresh: order.slice(p.pieces - k, p.pieces) });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, total, book, visible]);
  return [moment, useCallback(() => setMoment(null), [])];
}

/**
 * The current stamp, alive: plays the postmark and the flying pieces when something is new, then
 * settles into the plain CurrentStamp.
 */
export function LiveStamp({ p, width }: { p: Passport; width: number }) {
  const reduced = useReducedMotion();
  const [moment, done] = usePassportMoment(p);
  const [phase, setPhase] = useState<"postmark" | "pieces" | null>(null);
  const play = moment && !reduced ? moment : null;

  useEffect(() => {
    if (!moment) return;
    if (reduced) {
      done();
      return;
    }
    setPhase(moment.finished ? "postmark" : moment.fresh.length ? "pieces" : null);
    if (!moment.finished && !moment.fresh.length) done();
  }, [moment, reduced, done]);

  if (play && phase === "postmark" && play.finished) {
    return (
      <PostmarkLands
        b={play.finished}
        width={width}
        onEnd={() => {
          if (play.fresh.length) setPhase("pieces");
          else {
            setPhase(null);
            done();
          }
        }}
      />
    );
  }
  if (play && phase === "pieces" && play.fresh.length) {
    return (
      <PiecesFlyIn
        p={p}
        fresh={play.fresh}
        width={width}
        onEnd={() => {
          setPhase(null);
          done();
        }}
      />
    );
  }
  return <CurrentStamp p={p} width={width} />;
}

/** The finished stamp, then the postmark comes down hard on it, then a beat to look at it. */
function PostmarkLands({ b, width, onEnd }: { b: Passport["book"][number]; width: number; onEnd: () => void }) {
  const { t, lang } = useI18n();
  const drop = useRef(new Animated.Value(0)).current;
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    const run = Animated.sequence([
      Animated.delay(450),
      Animated.timing(drop, { toValue: 1, duration: 230, easing: Easing.in(Easing.quad), useNativeDriver: native }),
      Animated.delay(1100),
    ]);
    const hit = setTimeout(() => {
      void playSound("stamp");
      if (native) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => undefined);
    }, 450 + 210);
    run.start(({ finished }) => finished && end.current());
    return () => {
      clearTimeout(hit);
      run.stop();
    };
  }, [drop]);
  const label = b.name ? b.name[lang] || b.name.en : t.aStamp(b.number);
  return (
    <View style={{ width }}>
      <Stamp art={b.art} pieces={1} of={1} name={b.name} width={width} label={label} />
      <Animated.View
        pointerEvents="none"
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          opacity: drop.interpolate({ inputRange: [0, 0.6, 1], outputRange: [0, 0.6, 1] }),
          transform: [{ scale: drop.interpolate({ inputRange: [0, 1], outputRange: [1.9, 1] }) }, { rotate: drop.interpolate({ inputRange: [0, 1], outputRange: ["-10deg", "0deg"] }) }],
        }}
      >
        <Stamp art={b.art} pieces={1} of={1} name={b.name} width={width} label={label} layer="postmark" postmark={postmarkDate(b.completedAt)} />
      </Animated.View>
    </View>
  );
}

/** The stamp without the new pieces, then each new torn piece flies in and drops into its place. */
function PiecesFlyIn({ p, fresh, width, onEnd }: { p: Passport; fresh: number[]; width: number; onEnd: () => void }) {
  const { t } = useI18n();
  const [landed, setLanded] = useState(0);
  const fly = useRef(new Animated.Value(0)).current;
  const end = useRef(onEnd);
  end.current = onEnd;
  const piece = fresh[landed];

  useEffect(() => {
    if (piece === undefined) {
      end.current();
      return;
    }
    fly.setValue(0);
    const run = Animated.sequence([
      Animated.delay(landed === 0 ? 500 : 120),
      Animated.timing(fly, { toValue: 1, duration: 620, easing: Easing.out(Easing.back(1.4)), useNativeDriver: native }),
    ]);
    const tear = setTimeout(() => void playSound("tear"), landed === 0 ? 500 : 120);
    run.start(({ finished }) => {
      if (!finished) return;
      if (native) void Haptics.selectionAsync().catch(() => undefined);
      setLanded((n) => n + 1);
    });
    return () => {
      clearTimeout(tear);
      run.stop();
    };
  }, [piece, landed, fly]);

  const before = { ...p, pieces: p.pieces - fresh.length + landed };
  // Each piece comes from a different side, so a run of them does not look mechanical.
  const from = [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ][landed % 4]!;
  return (
    <View style={{ width }}>
      <CurrentStamp p={before} width={width} />
      {piece !== undefined && (
        <Animated.View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            opacity: fly.interpolate({ inputRange: [0, 0.25, 1], outputRange: [0, 1, 1] }),
            transform: [
              { translateX: fly.interpolate({ inputRange: [0, 1], outputRange: [from[0]! * width * 0.55, 0] }) },
              { translateY: fly.interpolate({ inputRange: [0, 1], outputRange: [from[1]! * width * 0.45, 0] }) },
              { rotate: fly.interpolate({ inputRange: [0, 1], outputRange: [`${from[0]! * 28}deg`, "0deg"] }) },
              { scale: fly.interpolate({ inputRange: [0, 1], outputRange: [1.35, 1] }) },
            ],
          }}
        >
          <Stamp art={p.current?.art ?? null} pieces={p.pieces} of={p.piecesPerStamp} order={p.current?.revealOrder} width={width} label={t.stampLabel(p.pieces, p.piecesPerStamp)} layer="pieces" only={[piece]} />
        </Animated.View>
      )}
    </View>
  );
}
