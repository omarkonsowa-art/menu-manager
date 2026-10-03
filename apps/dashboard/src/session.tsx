import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiError, SUPPORT_ENDED, api, get, setSupportOrg, type Me } from "./api";

interface Session {
  me: Me | null;
  loading: boolean;
  reload: () => Promise<void>;
  signOut: () => Promise<void>;
  /** Whether the person holds this capability somewhere. The server still checks every request against the exact brand or branch. */
  can: (capability: string) => boolean;
}

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    try {
      try {
        setMe(await get<Me>("/auth/me"));
      } catch (e) {
        // Support access ended (expired or revoked): api() has left support mode and is heading to
        // the console; load the admin's own session meanwhile.
        if (!(e instanceof ApiError) || e.status !== 403 || e.body.code !== SUPPORT_ENDED) throw e;
        setSupportOrg(null);
        setMe(await get<Me>("/auth/me"));
      }
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401) console.error(e);
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const signOut = useCallback(async () => {
    setSupportOrg(null);
    await api("POST", "/auth/logout").catch(() => {});
    setMe(null);
  }, []);

  const can = useCallback((capability: string) => !!me?.capabilities.includes(capability), [me]);

  return <SessionContext.Provider value={{ me, loading, reload, signOut, can }}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error("useSession outside SessionProvider");
  return s;
}
