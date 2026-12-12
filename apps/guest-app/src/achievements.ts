import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";
import { fetchAchievements, markAchievementsSeen, type GuestAchievement } from "./api";
import { useSession } from "./session";

/**
 * The signed-in guest's badges, fetched when a screen showing them comes into view (an unlock
 * lands when an order is delivered, so Home picks it up on the way back). Empty while signed out,
 * while the program is off, or offline.
 */
export function useAchievements() {
  const { token } = useSession();
  const [list, setList] = useState<GuestAchievement[]>([]);
  useFocusEffect(
    useCallback(() => {
      if (!token) return;
      let live = true;
      fetchAchievements(token).then(
        (a) => live && setList(a.achievements),
        () => undefined,
      );
      return () => {
        live = false;
      };
    }, [token]),
  );
  /** The celebration was shown (or the guest looked at their badges): don't show these again. */
  const markSeen = useCallback(
    (ids: string[]) => {
      if (!token || !ids.length) return;
      setList((l) => l.map((a) => (ids.includes(a.id) ? { ...a, seen: true } : a)));
      markAchievementsSeen(token, ids).catch(() => undefined);
    },
    [token],
  );
  return { list, markSeen };
}

/** Unlocked badges the guest hasn't been shown yet, newest first. */
export const unseen = (list: GuestAchievement[]) => list.filter((a) => a.unlockedAt && a.seen === false).sort((a, b) => Date.parse(b.unlockedAt!) - Date.parse(a.unlockedAt!));

/** Unlocked first (newest first), then the rest, closest to done first. */
export const ordered = (list: GuestAchievement[]) =>
  [...list].sort((a, b) => {
    if (a.unlockedAt && b.unlockedAt) return Date.parse(b.unlockedAt) - Date.parse(a.unlockedAt);
    if (a.unlockedAt || b.unlockedAt) return a.unlockedAt ? -1 : 1;
    return b.progress / b.target - a.progress / a.target;
  });

/** "3 / 10"; spending in whole pounds ("4,120 / 10,000"), since the badge's description names the currency. */
export const progressText = (a: GuestAchievement) => {
  const n = (x: number) => (a.kind === "spend" ? Math.floor(x / 100) : x).toLocaleString("en-US");
  return `${n(a.progress)} / ${n(a.target)}`;
};
