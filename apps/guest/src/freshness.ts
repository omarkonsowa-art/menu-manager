import { localParts, localToInstant, menuAt, type MenuSnapshot } from "@menu/core";

/*
 * How long a copy of the menu stays true (PRD section 15). Shared by the worker, which sends it with
 * the page for the service worker to keep, and the browser, which re-arms it after a live update.
 * Keep this file free of Node and DOM APIs.
 */

/** The next midnight on the branch's wall clock. */
export function nextLocalMidnight(at: Date, tz: string): Date {
  const today = new Date(`${localParts(at, tz).date}T00:00:00Z`);
  today.setUTCDate(today.getUTCDate() + 1);
  return localToInstant(`${today.toISOString().slice(0, 10)}T00:00`, tz);
}

/**
 * When a copy drawn at `at` stops being today's menu: the earlier of the branch's next midnight and
 * the next moment a scheduled menu or offer switches. A saved copy is never shown past this.
 */
export function menuExpiry(snap: MenuSnapshot, at: Date): Date {
  const view = menuAt(snap, at);
  const midnight = nextLocalMidnight(at, view.timezone);
  return view.nextChange && view.nextChange < midnight ? view.nextChange : midnight;
}
