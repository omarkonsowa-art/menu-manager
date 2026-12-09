import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { alertPhrase, alertTitle, createChime, newArrivals, rememberedMute, rememberMute } from "./dispatchAlert";
import type { DispatchTask } from "./dispatchModel";

/** While new orders wait to be acknowledged, the chime repeats this often, so an order left alone keeps calling. */
const REPEAT_MS = 20_000;

const notificationsAllowed = () => typeof Notification !== "undefined" && Notification.permission === "granted";

/**
 * Watches a branch's queue for orders that weren't there before and keeps them as "new" until someone
 * acknowledges them. Switching branch starts again with nothing new.
 */
export function useNewOrders(branchId: string, tasks: DispatchTask[] | undefined) {
  const seen = useRef<{ branchId: string; ids: Set<string> } | null>(null);
  const [fresh, setFresh] = useState<DispatchTask[]>([]);
  const [muted, setMuted] = useState(rememberedMute);
  const [chime] = useState(createChime);
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    if (!tasks) return;
    const known = seen.current?.branchId === branchId ? seen.current.ids : null;
    const { seen: ids, fresh: arrived } = newArrivals(known, tasks);
    seen.current = { branchId, ids };
    if (!known) {
      setFresh([]);
      return;
    }
    const open = new Set(tasks.map((x) => x.task.id));
    // Orders that left the queue (cancelled, delivered) stop calling; the others keep their newest data.
    setFresh((prev) => [...prev.filter((x) => open.has(x.task.id)).map((x) => tasks.find((y) => y.task.id === x.task.id)!), ...arrived]);
    if (!arrived.length) return;
    if (!muted) setLocked(!chime.play() && chime.supported);
    if (notificationsAllowed() && document.visibilityState !== "visible") {
      for (const x of arrived) {
        const { phrase, ref } = alertPhrase(x);
        try {
          new Notification(t(phrase, { ref }), { tag: `order-${x.task.id}` });
        } catch {
          /* some browsers only allow notifications from a service worker: the banner and title still show */
        }
      }
    }
  }, [branchId, tasks, muted, chime]);

  // Keep ringing while something waits, unless muted.
  const waiting = fresh.length > 0;
  useEffect(() => {
    if (!waiting || muted) return;
    const id = setInterval(() => setLocked(!chime.play() && chime.supported), REPEAT_MS);
    return () => clearInterval(id);
  }, [waiting, muted, chime]);

  // Any click or key on the page unlocks audio, so the prompt usually goes away by itself.
  useEffect(() => {
    if (!chime.supported) return;
    setLocked(chime.locked);
    const unlock = () => void chime.unlock().then((ok) => ok && setLocked(false));
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, [chime]);

  // The tab title counts new orders while the tab is hidden, and goes back once it's seen.
  const count = fresh.length;
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\) [^·]+ · /, "");
    const show = () => {
      document.title = document.visibilityState === "hidden" ? alertTitle(base, count, t("New orders")) : base;
    };
    show();
    document.addEventListener("visibilitychange", show);
    return () => {
      document.removeEventListener("visibilitychange", show);
      document.title = base;
    };
  }, [count]);

  return {
    fresh,
    freshIds: new Set(fresh.map((x) => x.task.id)),
    acknowledge: (taskId?: string) => setFresh((prev) => (taskId ? prev.filter((x) => x.task.id !== taskId) : [])),
    muted,
    toggleMute: () => {
      const next = !muted;
      setMuted(next);
      rememberMute(next);
      if (!next) void chime.unlock().then((ok) => setLocked(!ok));
    },
    locked: locked && !muted,
    enableSound: () => void chime.unlock().then((ok) => setLocked(!ok)),
  };
}

export type NewOrders = ReturnType<typeof useNewOrders>;

/** The sound switch in the console's top bar. */
export function SoundSwitch({ alert }: { alert: NewOrders }) {
  const [permission, setPermission] = useState(() => (typeof Notification === "undefined" ? "denied" : Notification.permission));
  return (
    <>
      {alert.locked ? (
        <button type="button" className="ld-sound locked" onClick={alert.enableSound} title={t("Turn on sound so new orders ring.")}>
          <span aria-hidden="true">🔔</span> {t("Enable sound")}
        </button>
      ) : (
        <button type="button" className={`ld-sound${alert.muted ? " muted" : ""}`} aria-pressed={!alert.muted} onClick={alert.toggleMute}>
          <span aria-hidden="true">{alert.muted ? "🔕" : "🔔"}</span> {alert.muted ? t("Sound off") : t("Sound on")}
        </button>
      )}
      {permission === "default" && (
        <button type="button" className="ghost small-button" onClick={() => void Notification.requestPermission().then(setPermission)}>
          {t("Desktop alerts")}
        </button>
      )}
    </>
  );
}

/** The banner over the queue: one line per new order, until someone acknowledges it. */
export function NewOrderBanner({ alert, onOpen }: { alert: NewOrders; onOpen: (taskId: string) => void }) {
  if (!alert.fresh.length) return null;
  return (
    <div className="ld-new-orders" role="alert">
      <ul>
        {alert.fresh.map((x) => {
          const { phrase, ref } = alertPhrase(x);
          return (
            <li key={x.task.id}>
              <button
                type="button"
                className="ld-new-order"
                onClick={() => {
                  alert.acknowledge(x.task.id);
                  onOpen(x.task.id);
                }}
              >
                {t(phrase, { ref })}
              </button>
            </li>
          );
        })}
      </ul>
      <button type="button" className="primary small-button" onClick={() => alert.acknowledge()}>
        {t("Got it")}
      </button>
    </div>
  );
}
