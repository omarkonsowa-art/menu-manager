import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";
import { ApiError, fetchLoyalty, type Loyalty, type LoyaltyAnswer } from "./api";
import { useI18n } from "./i18n";
import { useSession } from "./session";

/**
 * The signed-in guest's rewards, fetched each time a screen showing them comes into view (XP and
 * tokens land when an order is delivered, so Home picks them up on the way back). Keeps the last
 * answer when offline. null until the first answer; { enabled: false } while the program is off.
 */
export type LoyaltyState = LoyaltyAnswer | null | "error";

export function useLoyalty(): { loyalty: LoyaltyState; retry: () => void } {
  const { token, ready } = useSession();
  const { lang } = useI18n();
  const [answer, setAnswer] = useState<LoyaltyState>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => { setAnswer(null); setAttempt((n) => n + 1); }, []);
  useFocusEffect(
    useCallback(() => {
      if (!token) { if (ready) setAnswer("error"); return; }
      let live = true;
      let timedOut = false;
      const controller = new AbortController();
      // A request may never settle after a rapid screen transition or a network interruption.
      // Bound it, and show a retry instead of leaving the screen loading indefinitely.
      const timeout = setTimeout(() => {
        if (!live) return;
        timedOut = true;
        controller.abort();
        setAnswer((previous) => previous && previous !== "error" ? previous : "error");
      }, 10000);
      fetchLoyalty(token, lang, controller.signal).then(
        (a) => live && !timedOut && setAnswer(a),
        (err) => {
          if (!live) return;
          if (err instanceof ApiError && err.status === 404) setAnswer({ enabled: false });
          else setAnswer((previous) => previous && previous !== "error" ? previous : "error");
        },
      ).finally(() => clearTimeout(timeout));
      return () => {
        live = false;
        clearTimeout(timeout);
        controller.abort();
      };
    }, [token, lang, ready, attempt]),
  );
  return { loyalty: answer, retry };
}

export const isOn = (a: LoyaltyState): a is Loyalty => !!a && a !== "error" && a.enabled;

/** "×1.25" for 125, "×3" for 300. */
export const times = (pct: number) => `×${String(Math.round(pct) / 100)}`;

/** Whole numbers with Latin digits in both languages, like prices. */
export const count = (n: number) => n.toLocaleString("en-US");

/** 0..1 through the current level; 1 at the top level. */
export const levelShare = (l: Loyalty["level"]) => (l.nextXp === null ? 1 : Math.max(0, Math.min(1, (l.xp - l.levelXp) / Math.max(1, l.nextXp - l.levelXp))));

/** 0..1 toward the next token drop; null when tokens are given right away. */
export const dropShare = (t: Loyalty["tokens"]) => (t.milestoneMinor && t.progressMinor !== null ? Math.max(0, Math.min(1, t.progressMinor / t.milestoneMinor)) : null);

/** Ink or cream text, whichever reads better on a rank's color (WCAG relative luminance). */
export function textOn(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#14110F";
  const n = parseInt(m[1]!, 16);
  const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  // Contrast against ink (#14110F, L≈0.006) vs cream card (#FFFBF0, L≈0.96).
  return (l + 0.05) / 0.056 >= 1.01 / (l + 0.05) ? "#14110F" : "#FFFBF0";
}
