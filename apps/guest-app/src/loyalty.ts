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
export function useLoyalty(): LoyaltyAnswer | null {
  const { token } = useSession();
  const { lang } = useI18n();
  const [answer, setAnswer] = useState<LoyaltyAnswer | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (!token) return;
      let live = true;
      fetchLoyalty(token, lang).then(
        (a) => live && setAnswer(a),
        (err) => {
          if (!live) return;
          // A failed first request must not leave the shimmer running indefinitely. Keep an
          // already loaded answer on transient errors, as before.
          if (err instanceof ApiError && err.status === 404) setAnswer({ enabled: false });
          else setAnswer((previous) => previous ?? { enabled: false });
        },
      );
      return () => {
        live = false;
      };
    }, [token, lang]),
  );
  return answer;
}

export const isOn = (a: LoyaltyAnswer | null): a is Loyalty => !!a && a.enabled;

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
