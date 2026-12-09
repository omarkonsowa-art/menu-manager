import { StrictMode, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { api, ApiError, followLive, type Branch, type Home, type Run, type ShiftAction } from "./api";
import { alertNewRun, newRunIds, prepareSound, useWakeLock } from "./alert";
import { useGps, type GpsState } from "./gps";
import { money, RunScreen } from "./RunScreen";
import { flush, forgetAll, queued, savedHome, savedRuns, saveHome, saveRuns, withQueued } from "./queue";
import { initialLang, saveLang, translate, type Lang, type Phrase } from "./i18n";
import "./styles.css";

/*
 * Crumb Dispatch driver app (Driver App PRD): sign in with phone and PIN, then start a shift, take
 * a break and end it. While they're on shift and working the phone shares its location, and a run
 * the dispatcher has locked for them takes over the screen. One screen at a time, big buttons,
 * little typing (PRD section 3).
 */

type T = (key: Phrase, vars?: Record<string, string>) => string;

/** Words a refused call in the driver's language, from its status. */
function problem(err: unknown, onConflict: Phrase): Phrase {
  if (!(err instanceof ApiError)) return "failed";
  if (err.status === 0) return "offline";
  if (err.status === 400) return "wrongPin";
  if (err.status === 429) return "locked";
  if (err.status === 409) return onConflict;
  return "failed";
}

function App() {
  const [lang, setLang] = useState<Lang>(initialLang);
  const t: T = useCallback((key, vars) => translate(lang, key, vars), [lang]);
  // undefined: still asking the API; null: signed out.
  const [home, setHome] = useState<Home | null | undefined>(undefined);
  const [error, setError] = useState<Phrase | null>(null);

  useEffect(() => saveLang(lang), [lang]);
  // Live updates while signed in: each "changed" reloads the shift and, through `tick`, the runs.
  const [live, setLive] = useState(false);
  const [tick, setTick] = useState(0);
  const signedIn = !!home;

  const load = useCallback(async () => {
    try {
      const h = await api.me();
      saveHome(h);
      setHome(h);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        forgetAll();
        setHome(null);
      } else if (err instanceof ApiError && err.status === 0 && savedHome()) {
        // No signal: carry on with the shift as last seen (PRD section 71).
        setHome((h) => h ?? savedHome());
      } else setError(problem(err, "failed"));
    }
  }, []);

  useEffect(() => {
    void load();
    // Back from the lock screen or another app: the dispatcher may have changed things.
    const onVisible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  useEffect(() => {
    if (!signedIn) return;
    return followLive(
      () => {
        void load();
        setTick((n) => n + 1);
      },
      setLive,
    );
  }, [signedIn, load]);

  const signOut = async () => {
    await api.signOut().catch(() => undefined);
    forgetAll();
    setHome(null);
  };

  return (
    <div className="app">
      <header>
        <strong>{t("appName")}</strong>
        <div className="header-actions">
          <button className="link" onClick={() => setLang(lang === "ar" ? "en" : "ar")}>
            {t("switchLang")}
          </button>
          {home && (
            <button className="link" onClick={signOut}>
              {t("signOut")}
            </button>
          )}
        </div>
      </header>
      <main>
        {home === undefined ? (
          error ? <p className="error">{t(error)}</p> : null
        ) : home === null ? (
          <SignIn t={t} onSignedIn={load} />
        ) : home.shift ? (
          <OnShift t={t} lang={lang} home={home} onChange={setHome} onReload={load} tick={tick} live={live} />
        ) : (
          <OffShift t={t} lang={lang} home={home} onChange={setHome} />
        )}
      </main>
    </div>
  );
}

function SignIn({ t, onSignedIn }: { t: T; onSignedIn: () => Promise<void> }) {
  const [phone, setPhone] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Phrase | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.signIn(phone, pin);
      await onSignedIn();
    } catch (err) {
      setError(problem(err, "inactive"));
      setPin("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card" onSubmit={submit}>
      <label>
        {t("phone")}
        <input type="tel" inputMode="tel" autoComplete="tel" dir="ltr" value={phone} onChange={(e) => setPhone(e.target.value)} required />
      </label>
      <label>
        {t("pin")}
        <input type="password" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} dir="ltr" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} required />
        <small>{t("pinHint")}</small>
      </label>
      {error && <p className="error">{t(error)}</p>}
      <button className="primary" disabled={busy || pin.length !== 6 || !phone.trim()}>
        {t("signIn")}
      </button>
    </form>
  );
}

const branchName = (lang: Lang, b: Branch | undefined) => (b ? (lang === "ar" ? b.nameAr || b.nameEn : b.nameEn || b.nameAr) : "");

function OffShift({ t, lang, home, onChange }: { t: T; lang: Lang; home: Home; onChange: (h: Home) => void }) {
  const [branchId, setBranchId] = useState(home.driver.homeBranchId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Phrase | null>(null);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      onChange(await api.startShift(branchId));
    } catch (err) {
      setError(problem(err, "wrongBranch"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h1>{t("hello", { name: home.driver.name })}</h1>
      <p className="state off">{t("offShift")}</p>
      {home.branches.length > 1 ? (
        <fieldset>
          <legend>{t("chooseBranch")}</legend>
          {home.branches.map((b) => (
            <label key={b.id} className="choice">
              <input type="radio" name="branch" checked={branchId === b.id} onChange={() => setBranchId(b.id)} />
              {branchName(lang, b)}
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="muted">{branchName(lang, home.branches[0])}</p>
      )}
      {error && <p className="error">{t(error)}</p>}
      <button className="primary big" onClick={start} disabled={busy}>
        {t("startShift")}
      </button>
    </section>
  );
}

/** Location sharing, in a line. A missing permission gets the PRD's explanation (section 66). */
function GpsLine({ t, state }: { t: T; state: GpsState }) {
  if (state === "denied")
    return (
      <div className="gps-needed" role="alert">
        <strong>{t("gpsNeeded")}</strong>
        <p>{t("gpsWhy")}</p>
        <p className="muted">{t("gpsHowTo")}</p>
      </div>
    );
  const key: Record<Exclude<GpsState, "denied">, Phrase> = { starting: "gpsStarting", sharing: "gpsSharing", weak: "gpsWeak", unavailable: "gpsUnavailable" };
  return <p className={`gps ${state}`}>{t(key[state])}</p>;
}

function OnShift({ t, lang, home, onChange, onReload, tick, live }: { t: T; lang: Lang; home: Home; onChange: (h: Home) => void; onReload: () => Promise<void>; tick: number; live: boolean }) {
  const shift = home.shift!;
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<Phrase | null>(null);
  const onBreak = shift.state === "on_break";
  // undefined until the first answer; only locked and active runs ever come back.
  const [runs, setRuns] = useState<Run[] | undefined>(undefined);
  const run = runs?.[0];
  // Shared only while working: a break pauses it (unless a run is still going), ending the shift stops it.
  const gps = useGps(!onBreak || !!run, () => void onReload());

  const [held, setHeld] = useState(0);
  // The screen stays on while working, so GPS keeps going and a new run is seen (alert.ts).
  useWakeLock(!onBreak || !!run);
  const known = useRef<Set<string> | null>(null);

  // A route change dispatch made is announced, not slipped in (PRD sections 44 and 45).
  const [updated, setUpdated] = useState(false);
  const shape = useRef<string | null>(null);

  // Steps still on the phone, and whether Crumb answered the last time we asked.
  const [waiting, setWaiting] = useState(() => queued().length);
  const [offline, setOffline] = useState(false);

  const loadRuns = useCallback(async () => {
    try {
      // Waiting steps go first, so what comes back already includes them.
      await flush();
      const fetched = (await api.runs()).runs;
      saveRuns(fetched);
      setOffline(false);
      const next = withQueued(fetched);
      const now = next[0] ? `${next[0].id}:${next[0].stops.map((x) => x.id).join(",")}` : "";
      if (shape.current !== null && shape.current !== "" && now !== shape.current) setUpdated(true);
      shape.current = now;
      if (newRunIds(known.current, fetched.map((r) => r.id)).length) alertNewRun();
      known.current = new Set(fetched.map((r) => r.id));
      setRuns(next);
      setHeld((await api.cash()).held);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) void onReload();
      else if (err instanceof ApiError && err.status === 0) {
        // No signal: the run as last seen, moved on by the steps waiting to go.
        setOffline(true);
        const last = savedRuns();
        if (last) setRuns(withQueued(last));
      }
    } finally {
      setWaiting(queued().length);
    }
  }, [onReload]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns, tick]);

  useEffect(() => {
    // Live updates bring new and changed runs at once; without them, look every 20 seconds.
    // Steps waiting for signal are retried on the same beat, and as soon as the phone is back online.
    const timer = setInterval(() => document.visibilityState === "visible" && (!live || queued().length > 0) && void loadRuns(), 20_000);
    const onVisible = () => document.visibilityState === "visible" && void loadRuns();
    const onOnline = () => void loadRuns();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
  }, [loadRuns, live]);
  const since = new Date(shift.startedAt).toLocaleTimeString(lang === "ar" ? "ar-EG" : "en-GB", { hour: "2-digit", minute: "2-digit" });

  const act = async (action: ShiftAction) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await api.shiftAction(action));
    } catch (err) {
      setError(problem(err, action !== "END_SHIFT" ? "failed" : err instanceof ApiError && /cash/i.test(err.message) ? "handInCash" : "stillOnRun"));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  if (run)
    return (
      <>
        {(offline || waiting > 0) && <p className="offline-banner">{t(offline ? "offlineBanner" : "syncing", { n: String(waiting) })}</p>}
        <GpsLine t={t} state={gps} />
        {updated && (
          <button className="notice" onClick={() => setUpdated(false)}>
            {t("runUpdated")}
          </button>
        )}
        <RunScreen t={t} lang={lang} run={run} onChanged={loadRuns} />
        {runs!.length > 1 && <p className="muted">{t("moreRuns", { n: String(runs!.length - 1) })}</p>}
      </>
    );

  return (
    <section className="card">
      <p className={`state ${onBreak ? "break" : "available"}`}>{t(onBreak ? "onBreak" : "available")}</p>
      <h1>{branchName(lang, home.branches.find((b) => b.id === shift.branchId))}</h1>
      <p className="muted">{t(onBreak ? "breakNote" : "waiting")}</p>
      <p className="muted">{t("since", { time: since })}</p>
      {onBreak ? <p className="gps paused">{t("gpsPaused")}</p> : <GpsLine t={t} state={gps} />}
      {held > 0 && <p className="pay cod">{t("cashHeld", { amount: money(lang, held) })}</p>}
      {error && <p className="error">{t(error)}</p>}
      {confirming ? (
        <div className="confirm">
          <p>{t("confirmEnd")}</p>
          <button className="danger big" onClick={() => act("END_SHIFT")} disabled={busy}>
            {t("confirmEndYes")}
          </button>
          <button className="secondary" onClick={() => setConfirming(false)} disabled={busy}>
            {t("cancel")}
          </button>
        </div>
      ) : (
        <>
          <button className="primary big" onClick={() => act(onBreak ? "END_BREAK" : "START_BREAK")} disabled={busy}>
            {t(onBreak ? "endBreak" : "takeBreak")}
          </button>
          <button className="secondary" onClick={() => setConfirming(true)} disabled={busy}>
            {t("endShift")}
          </button>
        </>
      )}
    </section>
  );
}

prepareSound();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
