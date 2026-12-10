import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { priceAt, reconcileLine, sameLine, unitPrice, type MenuSnapshot, type OrderLine } from "@menu/core";
import { fetchBranches, fetchMenu, type PublicBranch } from "./api";

export type MenuState =
  | { state: "loading" }
  | { state: "error" }
  | { state: "closed" }
  | { state: "choose"; branches: PublicBranch[] }
  | { state: "ready"; branch: PublicBranch; branches: PublicBranch[]; snap: MenuSnapshot };

interface Store {
  menu: MenuState;
  reload: () => Promise<void>;
  openBranch: (b: PublicBranch) => Promise<void>;
  lines: OrderLine[];
  add: (line: OrderLine) => void;
  setQty: (index: number, qty: number) => void;
  clear: () => void;
  /** Items on the order (quantities added up). */
  count: number;
  /** What the app adds up now; the server prices every line again when the guest orders. */
  subtotal: number;
}

const Ctx = createContext<Store | null>(null);
const cartKey = (token: string) => `cart:${token}`;
const BRANCH_KEY = "branch";

/** Prices now, at the branch's time zone (offers and schedules). */
export const priceLines = (snap: MenuSnapshot, lines: OrderLine[], at = new Date()) => {
  const tz = snap.branch.timezone ?? "Africa/Cairo";
  return lines.map((line) => {
    const p = snap.products[line.pid];
    return p ? unitPrice(p, line.sel, priceAt(p, at, tz)) * line.qty : 0;
  });
};

/**
 * The menu and the guest's order. First open: the brand's ordering branches; the last branch used
 * opens again, otherwise the only one, otherwise the guest picks. The order is kept per branch on the
 * phone and fitted to the menu again (reconcileLine) whenever the menu loads.
 */
export function StoreProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<MenuState>({ state: "loading" });
  const [lines, setLines] = useState<OrderLine[]>([]);
  const token = menu.state === "ready" ? menu.branch.token : null;

  const openWith = useCallback(async (branch: PublicBranch, branches: PublicBranch[]) => {
    setMenu({ state: "loading" });
    try {
      const snap = await fetchMenu(branch.token);
      const saved = JSON.parse((await AsyncStorage.getItem(cartKey(branch.token))) ?? "[]") as OrderLine[];
      setLines(saved.map((l) => reconcileLine(l, snap)).filter((l): l is OrderLine => !!l && snap.products[l.pid]?.availability !== "sold_out"));
      await AsyncStorage.setItem(BRANCH_KEY, branch.id);
      setMenu({ state: "ready", branch, branches, snap });
    } catch {
      setMenu({ state: "error" });
    }
  }, []);

  const reload = useCallback(async () => {
    setMenu({ state: "loading" });
    try {
      const { branches } = await fetchBranches();
      if (!branches.length) return setMenu({ state: "closed" });
      const last = await AsyncStorage.getItem(BRANCH_KEY);
      const pick = branches.find((b) => b.id === last) ?? (branches.length === 1 ? branches[0] : undefined);
      if (pick) return openWith(pick, branches);
      setMenu({ state: "choose", branches });
    } catch {
      setMenu({ state: "error" });
    }
  }, [openWith]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Keep the order on the phone, so closing the app doesn't lose it.
  useEffect(() => {
    if (token) void AsyncStorage.setItem(cartKey(token), JSON.stringify(lines));
  }, [token, lines]);

  const add = useCallback((line: OrderLine) => {
    setLines((cur) => {
      const i = cur.findIndex((l) => sameLine(l, line));
      if (i < 0) return [...cur, line];
      return cur.map((l, j) => (j === i ? { ...l, qty: Math.min(99, l.qty + line.qty) } : l));
    });
  }, []);

  const setQty = useCallback((index: number, qty: number) => {
    setLines((cur) => (qty < 1 ? cur.filter((_, j) => j !== index) : cur.map((l, j) => (j === index ? { ...l, qty: Math.min(99, qty) } : l))));
  }, []);

  const clear = useCallback(() => setLines([]), []);

  const value = useMemo<Store>(() => {
    const subtotal = menu.state === "ready" ? priceLines(menu.snap, lines).reduce((a, b) => a + b, 0) : 0;
    const openBranch = (b: PublicBranch) => openWith(b, menu.state === "choose" || menu.state === "ready" ? menu.branches : [b]);
    return { menu, reload, openBranch, lines, add, setQty, clear, count: lines.reduce((n, l) => n + l.qty, 0), subtotal };
  }, [menu, reload, openWith, lines, add, setQty, clear]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const v = useContext(Ctx);
  if (!v) throw new Error("useStore outside StoreProvider");
  return v;
}

/** The ready menu, for screens that only open once it has loaded. */
export function useReady() {
  const s = useStore();
  return s.menu.state === "ready" ? { ...s, ready: s.menu } : null;
}
