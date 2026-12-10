import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { ApiError, endSession, fetchMe, saveMe, type Customer } from "./api";
import { useI18n } from "./i18n";

/**
 * The signed-in guest. The token lives in the Keychain / Keystore (SecureStore; AsyncStorage on the
 * web, which has neither), the profile in AsyncStorage so the app opens straight to Home offline.
 * On start the profile is checked with the server; only a 401 signs the guest out.
 */
const TOKEN_KEY = "mabroom.session";
const PROFILE_KEY = "account";

const tokenStore = {
  get: () => (Platform.OS === "web" ? AsyncStorage.getItem(TOKEN_KEY) : SecureStore.getItemAsync(TOKEN_KEY)),
  set: (v: string) => (Platform.OS === "web" ? AsyncStorage.setItem(TOKEN_KEY, v) : SecureStore.setItemAsync(TOKEN_KEY, v)),
  clear: () => (Platform.OS === "web" ? AsyncStorage.removeItem(TOKEN_KEY) : SecureStore.deleteItemAsync(TOKEN_KEY)),
};

interface Session {
  /** False until the saved session has been read from the phone. */
  ready: boolean;
  token: string | null;
  customer: Customer | null;
  /** Signed in with a name: the app can be used. */
  complete: boolean;
  signedIn: (token: string, customer: Customer) => Promise<void>;
  setName: (name: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const { lang } = useI18n();
  const [ready, setReady] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [customer, setCustomer] = useState<Customer | null>(null);

  const keep = useCallback(async (c: Customer) => {
    setCustomer(c);
    await AsyncStorage.setItem(PROFILE_KEY, JSON.stringify(c));
    // Checkout reads the contact it last used: keep it in step with the account.
    await AsyncStorage.setItem("contact", JSON.stringify({ name: c.name ?? "", phone: c.phone }));
  }, []);

  const forget = useCallback(async () => {
    setToken(null);
    setCustomer(null);
    await Promise.all([tokenStore.clear().catch(() => {}), AsyncStorage.removeItem(PROFILE_KEY)]);
  }, []);

  useEffect(() => {
    let live = true;
    void (async () => {
      const [t, raw] = await Promise.all([tokenStore.get().catch(() => null), AsyncStorage.getItem(PROFILE_KEY)]);
      if (!live) return;
      if (t && raw) {
        setToken(t);
        setCustomer(JSON.parse(raw) as Customer);
      }
      setReady(true);
      if (!t) return;
      try {
        const me = await fetchMe(t, lang);
        if (live) await keep(me.customer);
      } catch (err) {
        if (live && err instanceof ApiError && err.status === 401) await forget();
      }
    })();
    return () => {
      live = false;
    };
    // Only on start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const signedIn = useCallback(
    async (t: string, c: Customer) => {
      await tokenStore.set(t);
      setToken(t);
      await keep(c);
    },
    [keep],
  );

  const setName = useCallback(
    async (name: string) => {
      if (!token) return;
      const r = await saveMe(token, { name }, lang);
      await keep(r.customer);
    },
    [token, lang, keep],
  );

  const signOut = useCallback(async () => {
    if (token) void endSession(token).catch(() => {});
    await forget();
  }, [token, forget]);

  const value = useMemo<Session>(() => ({ ready, token, customer, complete: !!token && !!customer?.name, signedIn, setName, signOut }), [ready, token, customer, signedIn, setName, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): Session {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}
