import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ApiError } from "./api";

/** Load data for a screen, with loading and error state, and a way to reload after a change. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await run());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [run]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}

/** Run an action from a button: tracks busy state and shows the server's message on failure. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : String(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}

/** Prices are stored in piastres; staff type and read pounds. */
export const toPounds = (minor: number | null | undefined) => (minor == null ? "" : (minor / 100).toFixed(minor % 100 ? 2 : 0));

/** Parse a typed price. Empty = null (no price / no override). Returns undefined when it isn't a valid amount. */
export function parsePounds(text: string): number | null | undefined {
  const t = text.trim().replace(/,/g, "");
  if (!t) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return undefined;
  return Math.round(Number(t) * 100);
}

export const money = (minor: number | null | undefined, currency = "EGP") => (minor == null ? "—" : `${currency} ${toPounds(minor)}`);

export const dateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";

export function Notice({ kind = "info", children }: { kind?: "info" | "error" | "success" | "warning"; children: ReactNode }) {
  if (!children) return null;
  return (
    <div className={`notice notice-${kind}`} role={kind === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

/** The link an API answer carries when email isn't set up (invites and password resets), else null. */
export const linkOf = (r: unknown): string | null => (r && typeof r === "object" && "link" in r && typeof r.link === "string" ? r.link : null);

/** Shown instead of "we emailed them" while email isn't set up: the link to pass on by hand. */
export function ShareLink({ link }: { link: string | null }) {
  const [copied, setCopied] = useState(false);
  if (!link) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="notice notice-warning stack" role="status">
      <span>Email isn't set up yet, so nothing was sent. Copy this link and send it to them yourself. It works once.</span>
      <div className="share-link">
        <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Link to send" />
        <button type="button" className="ghost" onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

export function Loading({ what }: { what?: string }) {
  return <p className="muted">Loading{what ? ` ${what}` : ""}…</p>;
}

/** Text shown in English with its Arabic beside it, Arabic set right-to-left. */
export function Bilingual({ en, ar }: { en: string; ar: string }) {
  return (
    <span className="bilingual">
      <span>{en || <em className="muted">No English</em>}</span>
      <span dir="rtl" lang="ar" className="ar">
        {ar || <em className="muted">لا يوجد</em>}
      </span>
    </span>
  );
}

export const CATEGORY_LABELS: Record<string, string> = {
  "price.master": "Master prices",
  "price.branch": "Branch prices",
  availability: "Sold out / hidden",
  catalog: "Names, descriptions and options",
  menu: "Which dishes and menus the branch runs",
  promotion: "Offers",
  "promotion.zero_price": "Free offers (Owner only)",
  branding: "Design and banners",
};
