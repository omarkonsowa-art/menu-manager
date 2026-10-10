import { useCallback } from "react";
import type { Locale, MenuSnapshot } from "@menu/core";
import { renderMenu } from "@menu/guest/src/render";
import { useSession } from "./session";

/**
 * The guest page exactly as guests get it, its script included, for a preview frame. The frame is
 * sandboxed without the dashboard's origin, so photos and the logo come from the guest site.
 */
export function usePreviewPage() {
  const guestBaseUrl = useSession().me?.guestBaseUrl ?? "";
  return useCallback((snap: MenuSnapshot, lang: Locale, at: Date) => renderMenu(snap, lang, "preview", at, { preview: { guestBaseUrl } }), [guestBaseUrl]);
}
