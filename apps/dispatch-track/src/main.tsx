import { StrictMode, useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { ApiError, REASONS, followLive, loadTracking, saveInstructions, sayComing, sendFeedback, sendLocation, tokenFromPath, type Instructions, type LatLng, type Rating, type Reason, type Tracking } from "./api";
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
        {view ? <Order view={view} t={t} lang={lang} now={now} token={token} onView={setView} /> : error ? <p className="card message">{t(error)}</p> : <p className="card message muted">{t("updating")}</p>}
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

function Order({ view, t, lang, now, token, onView }: { view: Tracking; t: T; lang: Lang; now: number; token: string; onView: (v: Tracking) => void }) {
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

      {view.pin ? (
        <section className="card pin" aria-labelledby="pin-title">
          <p id="pin-title" className="muted">{t("pinTitle")}</p>
          <p className="pin-value" dir="ltr">{view.pin}</p>
          <p>{t("pinHint")}</p>
        </section>
      ) : null}

      {view.notices.filter((n) => n !== "location_unavailable" || !!map).map((n) => (
        <div key={n} className={`card notice ${CALM_NOTICES.has(n) ? "" : "warn"}`} role="status">
          <p>{t(n)}</p>
          {n === "driver_trying_to_reach_you" && view.can.sayComing ? <ComingButton token={token} t={t} onView={onView} /> : null}
          {(n === "driver_cant_find_you" || n === "share_location") && view.can.shareLocation ? <ShareLocation token={token} t={t} onView={onView} /> : null}
        </div>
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

      {view.feedback.given || (view.feedback.askAt && now >= Date.parse(view.feedback.askAt)) ? <Feedback view={view} token={token} t={t} onView={onView} /> : null}

      {view.can.shareLocation && !view.notices.some((n) => n === "driver_cant_find_you" || n === "share_location") ? <LocationCard view={view} token={token} t={t} onView={onView} /> : null}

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

const CALM_NOTICES = new Set(["other_delivery_first", "location_unavailable", "confirming_location", "coming"]);

/**
 * "How was your order?" (sections 47 to 51). Great sends at once; Okay and Not good ask what to
 * improve or what happened first. The answer goes to the restaurant's team (Crumb Care).
 */
function Feedback({ view, token, t, onView }: { view: Tracking; token: string; t: T; onView: (v: Tracking) => void }) {
  const [rating, setRating] = useState<Rating | null>(null);
  const [reasons, setReasons] = useState<Reason[]>([]);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const given = view.feedback.given;
  if (given) return <section className="card"><p>{t(given === "great" ? "thanksGreat" : "thanksSent")}</p></section>;
  const send = async (r: Rating, e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setFailed(false);
    try {
      onView(await sendFeedback(token, { rating: r, reasons: r === "great" ? [] : reasons, comment: r === "great" ? "" : comment }));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const pick = (r: Rating) => {
    if (r === "great") return void send(r);
    setRating(r);
    setReasons([]);
  };
  const toggle = (r: Reason) => setReasons((now) => (now.includes(r) ? now.filter((x) => x !== r) : [...now, r]));
  return (
    <section className="card feedback" aria-labelledby="feedback-title">
      <h2 id="feedback-title">{t("howWasIt")}</h2>
      <div className="choices" role="group" aria-label={t("howWasIt")}>
        {(["great", "okay", "not_good"] as const).map((r) => (
          <button key={r} type="button" className={`button secondary ${rating === r ? "chosen" : ""}`} aria-pressed={rating === r} disabled={busy} onClick={() => pick(r)}>
            {t(r)}
          </button>
        ))}
      </div>
      {rating && rating !== "great" ? (
        <form className="instructions" onSubmit={(e) => void send(rating, e)}>
          <p>{t(rating === "okay" ? "improve" : "whatHappened")}</p>
          <div className="choices">
            {REASONS[rating].map((r) => (
              <button key={r} type="button" className={`chip ${reasons.includes(r) ? "chosen" : ""}`} aria-pressed={reasons.includes(r)} onClick={() => toggle(r)}>
                {t(`r_${r}` as Phrase)}
              </button>
            ))}
          </div>
          <label className="field">
            {t("commentLabel")}
            <textarea value={comment} maxLength={1000} rows={3} onChange={(e) => setComment(e.target.value)} />
          </label>
          <button className="button" disabled={busy}>
            {t("send")}
          </button>
        </form>
      ) : null}
      {failed ? <p className="small">{t("failedLoad")}</p> : null}
    </section>
  );
}

/** Tells the driver the customer is on their way down (section 33). */
function ComingButton({ token, t, onView }: { token: string; t: T; onView: (v: Tracking) => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const press = async () => {
    setBusy(true);
    try {
      onView(await sayComing(token));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button className="button" disabled={busy} onClick={() => void press()}>
        {t("imComing")}
      </button>
      {failed ? <p className="small">{t("failedLoad")}</p> : null}
    </>
  );
}

/** Sends the phone's position as the drop-off point (section 23). */
function ShareLocation({ token, t, onView }: { token: string; t: T; onView: (v: Tracking) => void }) {
  const [state, setState] = useState<"idle" | "busy" | "saved" | "denied" | "failed">("idle");
  const share = () => {
    if (!("geolocation" in navigator)) return setState("denied");
    setState("busy");
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const r = await sendLocation(token, { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracyM: Math.round(pos.coords.accuracy) });
          onView(r.view);
          setState("saved");
        } catch (err) {
          setState(err instanceof ApiError && err.status === 409 ? "denied" : "failed");
        }
      },
      () => setState("denied"),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 },
    );
  };
  return (
    <>
      <button className="button" disabled={state === "busy"} onClick={share}>
        {state === "busy" ? t("sharing") : t("shareLocation")}
      </button>
      {state === "saved" ? <p className="small">{t("locationSaved")}</p> : null}
      {state === "denied" ? <p className="small">{t("locationDenied")}</p> : null}
      {state === "failed" ? <p className="small">{t("failedLoad")}</p> : null}
    </>
  );
}

/** Location and floor/apartment/landmark, folded away until needed (sections 22 and 23). */
function LocationCard({ view, token, t, onView }: { view: Tracking; token: string; t: T; onView: (v: Tracking) => void }) {
  const [form, setForm] = useState<Instructions>(view.instructions);
  const [state, setState] = useState<"idle" | "busy" | "saved" | "tooLate" | "failed">("idle");
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setState("busy");
    try {
      onView(await saveInstructions(token, form));
      setState("saved");
    } catch (err) {
      setState(err instanceof ApiError && err.status === 409 ? "tooLate" : "failed");
    }
  };
  const field = (key: "floor" | "apartment" | "landmark", max: number) => (
    <label className="field">
      <span>{t(key)}</span>
      <input value={form[key] ?? ""} maxLength={max} onChange={(e) => setForm({ ...form, [key]: e.target.value })} autoComplete="off" />
    </label>
  );
  return (
    <details className="card">
      <summary>{t("fixLocation")}</summary>
      <p className="muted small">{t("fixLocationHint")}</p>
      <ShareLocation token={token} t={t} onView={onView} />
      {view.can.editInstructions ? (
        <form className="instructions" onSubmit={(e) => void save(e)}>
          <div className="pair">
            {field("floor", 40)}
            {field("apartment", 40)}
          </div>
          {field("landmark", 200)}
          <label className="check">
            <input type="checkbox" checked={!!form.callOnArrival} onChange={(e) => setForm({ ...form, callOnArrival: e.target.checked })} />
            <span>{t("callOnArrival")}</span>
          </label>
          <button className="button secondary" disabled={state === "busy"}>
            {t("save")}
          </button>
          {state === "saved" ? <p className="small">{t("saved")}</p> : null}
          {state === "tooLate" ? <p className="small">{t("tooLate")}</p> : null}
          {state === "failed" ? <p className="small">{t("failedLoad")}</p> : null}
        </form>
      ) : null}
    </details>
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
