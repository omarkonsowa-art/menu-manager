import { StrictMode, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { ApiError, followLive, loadTracking, tokenFromPath, type LatLng, type Tracking } from "./api";
import { applyLang, hasSavedLang, initialLang, translate, type Lang, type Phrase } from "./i18n";
import "./styles.css";

/*
 * Crumb Dispatch customer tracking (Customer PRD): one mobile page that answers "has my order been
 * accepted, what is happening, when will it arrive, and what do I do if something is wrong". It
 * shows only what /api/track gives it, follows the order's live socket, and falls back to polling.
 */

type T = (key: Phrase, vars?: Record<string, string>) => string;

/** Without a live socket the page asks again this often. */
const POLL_MS = 30_000;
/** GPS-only updates reload the view at most this often. */
const GPS_RELOAD_MS = 10_000;
/** Older than this, the page says when it was last updated (section 90). */
const STALE_MS = 2 * 60_000;

function distanceMeters(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const locale = (lang: Lang) => (lang === "ar" ? "ar-EG" : "en-GB");
const time = (lang: Lang, iso: string) => new Intl.DateTimeFormat(locale(lang), { hour: "numeric", minute: "2-digit" }).format(new Date(iso));
const money = (lang: Lang, minor: number, currency: string) => new Intl.NumberFormat(locale(lang), { style: "currency", currency, maximumFractionDigits: minor % 100 ? 2 : 0 }).format(minor / 100);
const number = (lang: Lang, n: number) => new Intl.NumberFormat(locale(lang), { maximumFractionDigits: 1 }).format(n);
const telHref = (phone: string) => `tel:${phone.replace(/[^\d+]/g, "")}`;
const whatsappHref = (phone: string) => {
  let d = phone.replace(/\D/g, "");
  if (d.startsWith("0")) d = `20${d.slice(1)}`; // Egyptian local numbers
  return `https://wa.me/${d}`;
};

type LoadError = "expired" | "notFound" | "offline" | "failedLoad";

function App({ token }: { token: string }) {
  const [view, setView] = useState<Tracking | null>(null);
  const [error, setError] = useState<LoadError | null>(null);
  const [lang, setLang] = useState<Lang>(() => initialLang());
  const [live, setLive] = useState(false);
  const [loadedAt, setLoadedAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const chosen = useRef(hasSavedLang());
  const gone = useRef(false);
  const lastGps = useRef(0);
  const t: T = useCallback((key, vars) => translate(lang, key, vars), [lang]);

  useEffect(() => applyLang(lang, chosen.current), [lang]);

  const load = useCallback(
    async (reload: boolean) => {
      if (gone.current) return;
      try {
        const v = await loadTracking(token, reload);
        setView(v);
        setError(null);
        setLoadedAt(Date.now());
        if (!chosen.current) setLang(initialLang(v.brand.defaultLocale));
      } catch (err) {
        const status = err instanceof ApiError ? err.status : -1;
        if (status === 410 || status === 404) {
          gone.current = true;
          setView(null);
        }
        setError(status === 410 ? "expired" : status === 404 ? "notFound" : status === 0 ? "offline" : "failedLoad");
      }
    },
    [token],
  );

  useEffect(() => {
    void load(false);
    const stop = followLive(
      token,
      (ephemeral) => {
        if (ephemeral) {
          if (Date.now() - lastGps.current < GPS_RELOAD_MS) return;
          lastGps.current = Date.now();
        }
        void load(true);
      },
      setLive,
    );
    const onVisible = () => document.visibilityState === "visible" && void load(true);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [token, load]);

  // Poll while the socket is down; tick the clock for "updated N min ago" and the minutes countdown.
  useEffect(() => {
    const poll = setInterval(() => !live && document.visibilityState === "visible" && void load(true), POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [live, load]);

  const accent = view?.brand.accent ?? undefined;
  const style = accent ? ({ "--brand": accent } as CSSProperties) : undefined;
  const switchLang = () => {
    chosen.current = true;
    setLang(lang === "ar" ? "en" : "ar");
  };

  return (
    <div className="app" style={style}>
      <header>
        <strong className="brand">{view ? view.brand.name[lang] : ""}</strong>
        <button className="link" onClick={switchLang}>
          {t("switchLang")}
        </button>
      </header>
      <main>
        {view ? <Order view={view} t={t} lang={lang} now={now} /> : error ? <p className="card message">{t(error)}</p> : <p className="card message muted">{t("updating")}</p>}
        {view && error && error !== "expired" && error !== "notFound" ? <p className="muted small" role="status">{t(error)}</p> : null}
        {view && !error && now - loadedAt > STALE_MS ? (
          <p className="muted small" role="status">
            {t("lastUpdate", { n: number(lang, Math.floor((now - loadedAt) / 60_000)) })}
          </p>
        ) : null}
      </main>
      <footer className="muted small">{t("poweredBy")}</footer>
    </div>
  );
}

function Order({ view, t, lang, now }: { view: Tracking; t: T; lang: Lang; now: number }) {
  const { status, eta, driver, map, order, branch } = view;
  const ended = status === "delivered" || status === "failed" || status === "cancelled";
  const onTheWay = status === "on_the_way" || status === "arriving" || status === "arrived";
  return (
    <>
      <section className="card hero" aria-live="polite">
        <p className="muted">{t("order", { number: order.number })}</p>
        <h1>{t(status)}</h1>
        {status === "failed" ? <p>{t("failedNext")}</p> : null}
        {eta ? <Eta eta={eta} t={t} lang={lang} now={now} near={onTheWay} /> : null}
        {status === "delivered" && view.deliveredAt ? <p className="muted">{t("deliveredAt", { time: time(lang, view.deliveredAt) })}</p> : null}
      </section>

      {view.notices.filter((n) => n !== "location_unavailable" || !!map).map((n) => (
        <p key={n} className={`card notice ${n === "other_delivery_first" || n === "location_unavailable" ? "" : "warn"}`} role="status">
          {t(n)}
        </p>
      ))}

      {status !== "cancelled" && status !== "failed" ? <Timeline view={view} t={t} /> : null}

      {driver ? (
        <section className="card driver">
          <p>{driver.firstName ? t("driverIs", { name: driver.firstName }) : t("driverAnon")}</p>
          <p className="muted">{t(driver.vehicle)}</p>
          {map?.driver && map.destination ? <p>{t("away", { distance: distance(lang, t, distanceMeters(map.driver, map.destination)) })}</p> : null}
          {driver.phone ? (
            <a className="button" href={telHref(driver.phone)}>
              {t("callDriver")}
            </a>
          ) : null}
        </section>
      ) : null}

      {order.payment && !ended ? <Payment payment={order.payment} t={t} lang={lang} currency={view.brand.currency} near={status === "arriving" || status === "arrived"} /> : null}

      <details className="card">
        <summary>{t("details")}</summary>
        <ul className="items">
          {order.items.map((i, n) => (
            <li key={n}>
              <span>
                {number(lang, i.quantity)} × {i.name}
              </span>
              {i.options.length ? <span className="muted small">{i.options.join(lang === "ar" ? "، " : ", ")}</span> : null}
            </li>
          ))}
        </ul>
        <p className="row">
          <span>{t("total")}</span>
          <strong>{money(lang, order.total, view.brand.currency)}</strong>
        </p>
      </details>

      {branch.phone || branch.whatsapp ? (
        <section className="card help">
          <p>{t("help")}</p>
          <div className="actions">
            {branch.phone ? (
              <a className="button secondary" href={telHref(branch.phone)}>
                {t("callRestaurant", { name: view.brand.name[lang] })}
              </a>
            ) : null}
            {branch.whatsapp ? (
              <a className="button secondary" href={whatsappHref(branch.whatsapp)} target="_blank" rel="noreferrer noopener">
                {t("whatsapp")}
              </a>
            ) : null}
          </div>
        </section>
      ) : null}
    </>
  );
}

function distance(lang: Lang, t: T, meters: number): string {
  if (meters < 1000) return t("meters", { n: number(lang, Math.max(50, Math.round(meters / 50) * 50)) });
  return t("km", { n: number(lang, Math.round(meters / 100) / 10) });
}

function Eta({ eta, t, lang, now, near }: { eta: NonNullable<Tracking["eta"]>; t: T; lang: Lang; now: number; near: boolean }) {
  const from = Math.max(1, Math.round((Date.parse(eta.earliest) - now) / 60_000));
  const to = Math.max(from + 1, Math.round((Date.parse(eta.latest) - now) / 60_000));
  // Close by, minutes read better than clock times (section 11, "arriving in about 3–5 min").
  const minutes = near && to <= 15;
  return (
    <div className="eta">
      <p className="muted">{t("eta")}</p>
      <p className="eta-value">{minutes ? t("etaMinutes", { from: number(lang, from), to: number(lang, to) }) : t("etaRange", { from: time(lang, eta.earliest), to: time(lang, eta.latest) })}</p>
    </div>
  );
}

function Timeline({ view, t }: { view: Tracking; t: T }) {
  return (
    <ol className="card timeline">
      {view.timeline.map((s, i) => {
        const state = i < view.step || view.status === "delivered" ? "done" : i === view.step ? "now" : "later";
        return (
          <li key={s} className={state} aria-current={state === "now" ? "step" : undefined}>
            <span className="dot" aria-hidden="true">
              {state === "done" ? "✓" : ""}
            </span>
            <span>{t(`step_${s}` as Phrase)}</span>
            <span className="sr-only">({t(state === "done" ? "stepDone" : state === "now" ? "stepNow" : "stepLater")})</span>
          </li>
        );
      })}
    </ol>
  );
}

function Payment({ payment, t, lang, currency, near }: { payment: NonNullable<Tracking["order"]["payment"]>; t: T; lang: Lang; currency: string; near: boolean }) {
  return (
    <section className="card">
      {payment.kind === "cash" ? (
        <>
          <p>
            <strong>{t("cashDue", { amount: money(lang, payment.amountDue, currency) })}</strong>
          </p>
          {near ? <p className="muted">{t("haveCash")}</p> : null}
        </>
      ) : (
        <p>{t(payment.kind === "paid" ? "paid" : "card")}</p>
      )}
    </section>
  );
}

const token = tokenFromPath(location.pathname);
const root = createRoot(document.getElementById("root")!);
if (token) {
  root.render(
    <StrictMode>
      <App token={token} />
    </StrictMode>,
  );
} else {
  const lang = initialLang();
  applyLang(lang, false);
  root.render(
    <div className="app">
      <main>
        <p className="card message">{translate(lang, "notFound")}</p>
      </main>
    </div>,
  );
}
