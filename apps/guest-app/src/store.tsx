import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { priceAt, reconcileLine, sameLine, unitPrice, type MenuSnapshot, type OrderLine } from "@menu/core";
import { FINAL, fetchBranches, fetchMenu, type BrandBranches, type PublicBranch, type TrackStatus } from "./api";

/** A delivery address saved on this phone. The pin decides the branch and the fee (delivery zones). */
export interface SavedAddress {
  id: string;
  label: string;
  street: string;
  building: string;
  floor: string;
  flat: string;
  landmark: string;
  lat: number | null;
  lng: number | null;
}

/** An order placed from this phone, for Home (while it's on its way) and Account (history, reorder). */
export interface PastOrder {
  number: string;
  total: number;
  channel: "delivery" | "pickup";
  placedAt: string;
  branchId: string;
  branchName: { en: string; ar: string };
  currency: string;
  lines: OrderLine[];
  /** Dish names at the time, so history reads well even after the menu changes. */
  names: { en: string; ar: string }[];
  /** Live tracking key (delivery orders, when the branch runs Dispatch). */
  trackToken?: string | null;
  /** The last status seen while tracking, so Home drops an order once it's delivered. */
  status?: TrackStatus;
}

/** What "Start an order" settled: delivery to a saved address, or pickup from a branch. */
export type OrderMode = { channel: "delivery"; addressId: string; branchId: string } | { channel: "pickup"; branchId: string };

export type MenuState = { state: "idle" } | { state: "loading" } | { state: "error" } | { state: "ready"; branch: PublicBranch; snap: MenuSnapshot };

interface Store {
  /** The brand's ordering branches (null while loading, or when they couldn't be fetched). */
  brand: BrandBranches | null;
  brandError: boolean;
  reloadBrand: () => Promise<void>;
  menu: MenuState;
  openMenu: (branch: PublicBranch) => Promise<boolean>;
  mode: OrderMode | null;
  setMode: (m: OrderMode) => void;
  addresses: SavedAddress[];
  saveAddress: (a: SavedAddress) => void;
  orders: PastOrder[];
  recordOrder: (o: PastOrder) => void;
  noteStatus: (number: string, status: TrackStatus) => void;
  lines: OrderLine[];
  add: (line: OrderLine) => void;
  setQty: (index: number, qty: number) => void;
  /** Lines to put on the order when the next menu opens (Reorder from Home or Account). */
  queueReorder: (lines: OrderLine[]) => void;
  clear: () => void;
  count: number;
  /** What the app adds up now; the server prices every line again when the guest orders. */
  subtotal: number;
}

const Ctx = createContext<Store | null>(null);
const KEYS = { addresses: "addresses", orders: "orders", mode: "mode", cart: (branchId: string) => `cart:${branchId}` };
const readJson = async <T,>(key: string, fallback: T): Promise<T> => {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** Prices now, at the branch's time zone (offers and schedules). */
export const priceLines = (snap: MenuSnapshot, lines: OrderLine[], at = new Date()) => {
  const tz = snap.branch.timezone ?? "Africa/Cairo";
  return lines.map((line) => {
    const p = snap.products[line.pid];
    return p ? unitPrice(p, line.sel, priceAt(p, at, tz)) * line.qty : 0;
  });
};

/** An order still worth showing on Home: placed in the last 90 minutes (until tracking tells us it's delivered). */
/** On Home while it can still change: until a tracked order ends (6 h at most), else 90 minutes. */
export const isActive = (o: PastOrder, now = Date.now()) => {
  if (o.status && FINAL.includes(o.status)) return false;
  return now - Date.parse(o.placedAt) < (o.trackToken ? 6 * 60 : 90) * 60_000;
};

/**
 * Everything the app keeps: the brand's branches, the order mode, saved addresses, orders placed
 * here, and the cart (per branch, fitted to the live menu again whenever it loads).
 */
export function StoreProvider({ children }: { children: ReactNode }) {
  const [brand, setBrand] = useState<BrandBranches | null>(null);
  const [brandError, setBrandError] = useState(false);
  const [menu, setMenu] = useState<MenuState>({ state: "idle" });
  const [mode, setModeState] = useState<OrderMode | null>(null);
  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  const [orders, setOrders] = useState<PastOrder[]>([]);
  const [lines, setLinesState] = useState<OrderLine[]>([]);
  const pending = useRef<OrderLine[] | null>(null);
  const branchId = menu.state === "ready" ? menu.branch.id : null;

  const reloadBrand = useCallback(async () => {
    setBrandError(false);
    try {
      setBrand(await fetchBranches());
    } catch {
      setBrandError(true);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const [a, o, m] = await Promise.all([readJson<SavedAddress[]>(KEYS.addresses, []), readJson<PastOrder[]>(KEYS.orders, []), readJson<OrderMode | null>(KEYS.mode, null)]);
      setAddresses(a);
      setOrders(o);
      setModeState(m);
    })();
    void reloadBrand();
  }, [reloadBrand]);

  const openMenu = useCallback(async (branch: PublicBranch) => {
    setMenu({ state: "loading" });
    try {
      const snap = await fetchMenu(branch.token);
      const saved = pending.current ?? (await readJson<OrderLine[]>(KEYS.cart(branch.id), []));
      pending.current = null;
      setLinesState(saved.map((l) => reconcileLine(l, snap)).filter((l): l is OrderLine => !!l && snap.products[l.pid]?.availability !== "sold_out"));
      setMenu({ state: "ready", branch, snap });
      return true;
    } catch {
      setMenu({ state: "error" });
      return false;
    }
  }, []);

  // Keep the cart on the phone, so closing the app doesn't lose it.
  useEffect(() => {
    if (branchId) void AsyncStorage.setItem(KEYS.cart(branchId), JSON.stringify(lines));
  }, [branchId, lines]);

  const setMode = useCallback((m: OrderMode) => {
    setModeState(m);
    void AsyncStorage.setItem(KEYS.mode, JSON.stringify(m));
  }, []);

  const saveAddress = useCallback((a: SavedAddress) => {
    setAddresses((cur) => {
      const next = [a, ...cur.filter((x) => x.id !== a.id)].slice(0, 10);
      void AsyncStorage.setItem(KEYS.addresses, JSON.stringify(next));
      return next;
    });
  }, []);

  const recordOrder = useCallback((o: PastOrder) => {
    setOrders((cur) => {
      const next = [o, ...cur].slice(0, 30);
      void AsyncStorage.setItem(KEYS.orders, JSON.stringify(next));
      return next;
    });
  }, []);

  const noteStatus = useCallback((number: string, status: TrackStatus) => {
    setOrders((cur) => {
      if (!cur.some((o) => o.number === number && o.status !== status)) return cur;
      const next = cur.map((o) => (o.number === number ? { ...o, status } : o));
      void AsyncStorage.setItem(KEYS.orders, JSON.stringify(next));
      return next;
    });
  }, []);

  const add = useCallback((line: OrderLine) => {
    setLinesState((cur) => {
      const i = cur.findIndex((l) => sameLine(l, line));
      if (i < 0) return [...cur, line];
      return cur.map((l, j) => (j === i ? { ...l, qty: Math.min(99, l.qty + line.qty) } : l));
    });
  }, []);

  const setQty = useCallback((index: number, qty: number) => {
    setLinesState((cur) => (qty < 1 ? cur.filter((_, j) => j !== index) : cur.map((l, j) => (j === index ? { ...l, qty: Math.min(99, qty) } : l))));
  }, []);

  const value = useMemo<Store>(() => {
    const subtotal = menu.state === "ready" ? priceLines(menu.snap, lines).reduce((a, b) => a + b, 0) : 0;
    return {
      brand,
      brandError,
      reloadBrand,
      menu,
      openMenu,
      mode,
      setMode,
      addresses,
      saveAddress,
      orders,
      recordOrder,
      noteStatus,
      lines,
      add,
      setQty,
      queueReorder: (l: OrderLine[]) => void (pending.current = l),
      clear: () => setLinesState([]),
      count: lines.reduce((n, l) => n + l.qty, 0),
      subtotal,
    };
  }, [brand, brandError, reloadBrand, menu, openMenu, mode, setMode, addresses, saveAddress, orders, recordOrder, noteStatus, lines, add, setQty]);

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

/** Straight-line meters, for "closest" (the server decides delivery by zones). */
export function meters(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
