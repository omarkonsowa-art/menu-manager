import { useCallback, useEffect, useState } from "react";
import type { MenuSnapshot } from "@menu/core";
import { fetchBranches, fetchMenu, type PublicBranch } from "./api";

export type MenuState =
  | { state: "loading" }
  | { state: "error" }
  | { state: "closed" }
  | { state: "choose"; branches: PublicBranch[] }
  | { state: "ready"; branch: PublicBranch; branches: PublicBranch[]; snap: MenuSnapshot };

/**
 * First open: the brand's ordering branches, then the chosen branch's live menu. With one branch it
 * opens straight away; with several the guest picks (finding the branch from a pin comes with the
 * first-open screen).
 */
export function useMenu() {
  const [s, set] = useState<MenuState>({ state: "loading" });

  const open = useCallback(async (branch: PublicBranch, branches: PublicBranch[]) => {
    set({ state: "loading" });
    try {
      set({ state: "ready", branch, branches, snap: await fetchMenu(branch.token) });
    } catch {
      set({ state: "error" });
    }
  }, []);

  const load = useCallback(async () => {
    set({ state: "loading" });
    try {
      const { branches } = await fetchBranches();
      if (!branches.length) return set({ state: "closed" });
      if (branches.length === 1) return open(branches[0]!, branches);
      set({ state: "choose", branches });
    } catch {
      set({ state: "error" });
    }
  }, [open]);

  useEffect(() => {
    void load();
  }, [load]);

  return { ...s, reload: load, open } as MenuState & { reload: () => Promise<void>; open: typeof open };
}
