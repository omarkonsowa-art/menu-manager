import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";
import { fetchRedemptions, fetchRewards, type GuestReward, type Redemption, type RewardsAnswer } from "./api";
import { useI18n } from "./i18n";
import { useSession } from "./session";

/**
 * The rewards tokens buy, and the guest's own redemptions, fetched when a screen showing them comes
 * into view. Signed-out guests and brands without Crumb Loyalty get nothing (no rows to draw).
 */
export function useMarketplace() {
  const { token } = useSession();
  const { lang } = useI18n();
  const [rewards, setRewards] = useState<RewardsAnswer | null>(null);
  const [redemptions, setRedemptions] = useState<Redemption[]>([]);
  const [n, setN] = useState(0);
  const reload = useCallback(() => setN((x) => x + 1), []);
  useFocusEffect(
    useCallback(() => {
      if (!token) return;
      let live = true;
      Promise.all([fetchRewards(token, lang), fetchRedemptions(token, lang)]).then(
        ([r, d]) => {
          if (!live) return;
          setRewards(r);
          setRedemptions(d.redemptions);
        },
        () => live && setRewards((r) => r ?? { enabled: false }),
      );
      return () => {
        live = false;
      };
    }, [token, lang, n]),
  );
  return { rewards, redemptions, reload };
}

/** A discount reward still held for checkout: the newest one, if any. */
export const heldDiscount = (list: Redemption[], now = Date.now()) => list.find((r) => r.state === "reserved" && r.kind === "discount" && Date.parse(r.reservedUntil) > now) ?? null;

/** Discount rewards the guest can take right now (for the "use your tokens" row on the order page). */
export const affordableDiscounts = (a: RewardsAnswer | null): GuestReward[] => (a && a.enabled ? a.rewards.filter((r) => r.kind === "discount" && r.blocked === null) : []);

/** Rewards the guest holds or used recently, shown under "Your rewards". */
export const liveRedemptions = (list: Redemption[], now = Date.now()) =>
  list.filter((r) => (r.state === "reserved" && Date.parse(r.reservedUntil) > now) || r.state === "confirmed" || r.state === "fulfilled").slice(0, 10);

/** A key for one "Use": kept until it succeeds, so a retry after a dropped answer is the same redemption. */
export const redeemKey = () => `app-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
