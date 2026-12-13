import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";
import { fetchChallenges, markChallengesSeen, type GuestChallenge } from "./api";
import { useSession } from "./session";

/**
 * The signed-in guest's live challenges, fetched when a screen showing them comes into view. Empty
 * while signed out, while the program is off (or the API doesn't have challenges yet), or offline.
 */
export function useChallenges() {
  const { token } = useSession();
  const [list, setList] = useState<GuestChallenge[]>([]);
  useFocusEffect(
    useCallback(() => {
      if (!token) return;
      let live = true;
      fetchChallenges(token).then(
        (a) => live && setList(a.challenges),
        () => undefined,
      );
      return () => {
        live = false;
      };
    }, [token]),
  );
  const markSeen = useCallback(
    (ids: string[]) => {
      if (!token || !ids.length) return;
      setList((l) => l.map((c) => (ids.includes(c.id) ? { ...c, seen: true } : c)));
      markChallengesSeen(token, ids).catch(() => undefined);
    },
    [token],
  );
  return { list, markSeen };
}

/** Challenges finished in this run that the guest hasn't been shown yet, newest first. */
export const unseenDone = (list: GuestChallenge[]) => list.filter((c) => c.completedAt && c.seen === false).sort((a, b) => Date.parse(b.completedAt!) - Date.parse(a.completedAt!));

/** Open ones first (closest to done first), finished ones last. */
export const orderedChallenges = (list: GuestChallenge[]) => {
  const share = (c: GuestChallenge) => c.steps.reduce((n, s) => n + Math.min(1, s.progress / Math.max(1, s.target)), 0) / Math.max(1, c.steps.length);
  return [...list].sort((a, b) => (!!a.completedAt === !!b.completedAt ? share(b) - share(a) : a.completedAt ? 1 : -1));
};

/** A step's count: whole pounds for spending (the label names the currency). */
export const stepCount = (s: GuestChallenge["steps"][number]) => {
  const n = (x: number) => (s.kind === "spend" ? Math.floor(x / 100) : x).toLocaleString("en-US");
  return `${n(s.progress)} / ${n(s.target)}`;
};
