import { useEffect } from "react";

/*
 * Getting the driver's attention (Driver App PRD sections 14 and 66). A web app can't push to a
 * locked phone, so while the driver is on shift the screen is kept awake (which also keeps GPS
 * going: browsers stop location updates once the screen locks), and a newly locked run buzzes
 * and beeps, so a phone lying on the counter or in a holder still gets noticed.
 */

type WakeLockSentinelLike = { release: () => Promise<void>; addEventListener: (type: "release", fn: () => void) => void };
type WakeLockNavigator = Navigator & { wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> } };

/** Keeps the screen on while `on` is true, taking the lock again whenever the app comes back to the front. */
export function useWakeLock(on: boolean) {
  useEffect(() => {
    const nav = navigator as WakeLockNavigator;
    if (!on || !nav.wakeLock) return;
    let lock: WakeLockSentinelLike | null = null;
    let stopped = false;
    const take = async () => {
      if (stopped || lock || document.visibilityState !== "visible") return;
      try {
        lock = await nav.wakeLock!.request("screen");
        lock.addEventListener("release", () => (lock = null));
        if (stopped) void lock.release();
      } catch {
        /* refused (battery saver, or no tap yet): try again when the app is next shown */
      }
    };
    const onVisible = () => void take();
    void take();
    document.addEventListener("visibilitychange", onVisible);
    // Some browsers only grant it after a tap.
    document.addEventListener("pointerdown", onVisible);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("pointerdown", onVisible);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
}

let audio: AudioContext | null = null;

/** Browsers only play sound after a tap, so the first tap anywhere prepares it. */
export function prepareSound() {
  const unlock = () => {
    try {
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!audio && Ctx) audio = new Ctx();
      void audio?.resume();
    } catch {
      /* no sound on this phone: the buzz still works */
    }
  };
  document.addEventListener("pointerdown", unlock, { passive: true });
}

/** Three short beeps and buzzes: a new run is waiting. */
export function alertNewRun() {
  try {
    navigator.vibrate?.([400, 150, 400, 150, 400]);
  } catch {
    /* not supported (iPhone) */
  }
  if (!audio || audio.state !== "running") return;
  const start = audio.currentTime;
  for (let i = 0; i < 3; i++) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "square";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.25, start + i * 0.45);
    gain.gain.setValueAtTime(0, start + i * 0.45 + 0.3);
    osc.connect(gain).connect(audio.destination);
    osc.start(start + i * 0.45);
    osc.stop(start + i * 0.45 + 0.3);
  }
}

/** Run ids the driver hasn't seen yet. On the first load nothing counts as new: the driver is looking. */
export function newRunIds(known: Set<string> | null, now: string[]): string[] {
  return known ? now.filter((id) => !known.has(id)) : [];
}
