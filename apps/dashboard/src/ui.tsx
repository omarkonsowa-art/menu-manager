import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError } from "./api";
import { locale, t, tr, trLine } from "./i18n";

/**
 * Load data for a screen, with loading and error state, and a way to reload after a change. When
 * loads overlap, only the newest one counts. `refetch` is reload resolving with what it loaded
 * (undefined when it failed or a newer load overtook it).
 */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps);
  const refetch = useCallback(async (): Promise<T | undefined> => {
    const mine = ++latest.current;
    setLoading(true);
    try {
      const d = await run();
      if (mine !== latest.current) return undefined;
      setData(d);
      setError(null);
      return d;
    } catch (e) {
      if (mine === latest.current) setError(tr(e instanceof Error ? e.message : String(e)));
      return undefined;
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  }, [run]);
  const reload = useCallback(async () => {
    await refetch();
  }, [refetch]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload, refetch, setData };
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
      // Whole server lines with names in them ("These sections were changed …: Grills") read in Arabic too.
      setError(trLine(e instanceof ApiError || e instanceof Error ? e.message : String(e)));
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

export const money = (minor: number | null | undefined, currency = "EGP") => (minor == null ? "—" : `${currency === "EGP" ? t("EGP") : currency} ${toPounds(minor)}`);

export const dateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(locale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";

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
      <span>{t("Email isn't set up yet, so nothing was sent. Copy this link and send it to them yourself. It works once.")}</span>
      <div className="share-link">
        <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label={t("Link to send")} />
        <button type="button" className="ghost" onClick={() => void copy()}>
          {copied ? t("Copied") : t("Copy")}
        </button>
      </div>
    </div>
  );
}

export function Loading({ what }: { what?: string }) {
  return <p className="muted">{what ? t("Loading {what}…", { what }) : t("Loading…")}</p>;
}

/** Text shown in English with its Arabic beside it, Arabic set right-to-left. */
export function Bilingual({ en, ar }: { en: string; ar: string }) {
  return (
    <span className="bilingual">
      <span>{en || <em className="muted">{t("No English")}</em>}</span>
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
  catalog: "Names, descriptions and modifiers",
  menu: "Which items and menus the branch runs",
  promotion: "Promotions",
  "promotion.zero_price": "Free promotions (Owner only)",
  branding: "Menu design and banners",
};

/**
 * A button that opens a small floating panel (menus, pickers). Closes on a click outside, Escape,
 * or when the content calls close(). Opens upward when there isn't room below.
 */
export function Popover({ label, title, className = "ghost", panelClass = "", align = "start", children }: { label: ReactNode; title?: string; className?: string; panelClass?: string; align?: "start" | "end"; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  const toggle = () => {
    const r = ref.current?.getBoundingClientRect();
    setUp(!!r && window.innerHeight - r.bottom < 280 && r.top > 280);
    setOpen((o) => !o);
  };
  return (
    <span className="popover" ref={ref}>
      <button type="button" className={className} aria-haspopup="true" aria-expanded={open} title={title} aria-label={title} onClick={toggle}>
        {label}
      </button>
      {open && <div className={`popover-panel ${align}${up ? " up" : ""} ${panelClass}`}>{children(() => setOpen(false))}</div>}
    </span>
  );
}

/** One line in a Popover menu. */
export function MenuItem({ onClick, children, danger, disabled, hint }: { onClick: () => void; children: ReactNode; danger?: boolean; disabled?: boolean; hint?: ReactNode }) {
  return (
    <button type="button" role="menuitem" className={`menu-item${danger ? " danger" : ""}`} onClick={onClick} disabled={disabled}>
      <span>{children}</span>
      {hint && <small className="muted">{hint}</small>}
    </button>
  );
}

/**
 * Read and write a small preference on this device; storage can be blocked, so it never throws.
 * "session" keeps it only for this browser tab, such as a search to come back to after publishing.
 */
export function useStored<T>(key: string, initial: T, area: "local" | "session" = "local"): [T, (v: T) => void] {
  const store = () => (area === "session" ? sessionStorage : localStorage);
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = store().getItem(key);
      return raw == null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      const raw = store().getItem(key);
      setValue(raw == null ? initial : (JSON.parse(raw) as T));
    } catch {
      /* nothing stored */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const set = useCallback(
    (v: T) => {
      setValue(v);
      try {
        store().setItem(key, JSON.stringify(v));
      } catch {
        /* private mode */
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, area],
  );
  return [value, set];
}

/** A Copy button that says "Copied" for a moment, so people know it worked. */
export function CopyButton({ text, className = "ghost" }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button type="button" className={className} onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => setCopied(false))}>
      {copied ? t("Copied") : t("Copy")}
    </button>
  );
}
