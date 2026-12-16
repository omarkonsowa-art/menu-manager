import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";
import { fetchNoticePrefs, fetchNotices, readNotices, type GuestNotice, type NoticeKind, type NoticePrefs } from "./api";
import { useSession } from "./session";

/**
 * The signed-in guest's rewards messages (loyalty-notify.ts), fetched when a screen showing them
 * comes into view. Empty while signed out, while the program is off, or offline.
 */
export function useNotices() {
  const { token } = useSession();
  const [list, setList] = useState<GuestNotice[]>([]);
  const [unread, setUnread] = useState(0);
  const [loaded, setLoaded] = useState(false);
  useFocusEffect(
    useCallback(() => {
      if (!token) return;
      let live = true;
      fetchNotices(token).then(
        (a) => {
          if (!live) return;
          setList(a.notifications);
          setUnread(a.unread);
          setLoaded(true);
        },
        () => live && setLoaded(true),
      );
      return () => {
        live = false;
      };
    }, [token]),
  );
  /** Opening the inbox reads it all; the rows keep their "new" dot until the guest leaves. */
  const readAll = useCallback(() => {
    if (!token) return;
    setUnread(0);
    readNotices(token, "all").catch(() => undefined);
  }, [token]);
  return { list, unread, loaded, readAll };
}

/** The guest's notification choices, or null until loaded. */
export function useNoticePrefs() {
  const { token } = useSession();
  const [prefs, setPrefs] = useState<NoticePrefs | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (!token) return;
      let live = true;
      fetchNoticePrefs(token).then(
        (a) => live && setPrefs(a.prefs),
        () => undefined,
      );
      return () => {
        live = false;
      };
    }, [token]),
  );
  return [prefs, setPrefs] as const;
}

export const NOTICE_KINDS: NoticeKind[] = ["tokens", "level", "rank", "badge", "challenge", "expiring", "stamp"];

/** Quiet-hours presets the app offers, in minutes after midnight. */
export const QUIET = {
  night: { quietStart: 22 * 60, quietEnd: 9 * 60 },
  late: { quietStart: 23 * 60, quietEnd: 8 * 60 },
  none: { quietStart: 0, quietEnd: 0 },
} as const;
export type QuietChoice = keyof typeof QUIET;
export const quietChoice = (p: Pick<NoticePrefs, "quietStart" | "quietEnd">): QuietChoice | null =>
  (Object.keys(QUIET) as QuietChoice[]).find((k) => QUIET[k].quietStart === p.quietStart && QUIET[k].quietEnd === p.quietEnd) ?? (p.quietStart === p.quietEnd ? "none" : null);
