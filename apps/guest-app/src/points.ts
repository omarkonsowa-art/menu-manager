import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";
import { fetchPoints, type Points } from "./api";
import { useI18n } from "./i18n";
import { useSession } from "./session";

/**
 * The signed-in guest's points, fetched each time a screen showing them comes into view (points
 * land when an order is delivered, so Home picks them up on the way back). Keeps the last answer
 * when offline; null until the first one arrives.
 */
export function usePoints(): Points | null {
  const { token } = useSession();
  const { lang } = useI18n();
  const [points, setPoints] = useState<Points | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (!token) return;
      let live = true;
      fetchPoints(token, lang).then(
        (p) => live && setPoints(p),
        () => undefined,
      );
      return () => {
        live = false;
      };
    }, [token, lang]),
  );
  return points;
}

/** "x1.3" for a multiplier of 130. */
export const times = (pct: number) => `×${(pct / 100).toFixed(pct % 10 === 0 ? 1 : 2).replace(/\.0$/, "")}`;
