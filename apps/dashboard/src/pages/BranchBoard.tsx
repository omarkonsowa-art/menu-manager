import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { api, get } from "../api";
import { useSession } from "../session";
import { isDispatchHost } from "../hosts";
import { lang, LangSwitch, locale, nm, t, tr } from "../i18n";
import { Loading, Notice, useLoad, useStored } from "../ui";
import { createChime } from "./dispatchAlert";
import { BusyPanel, BusyPills, PrinterPanel } from "./BoardControls";
import { RefundPanel } from "./RefundPanel";
import { crumbBranch, drawTicket, sendTicket, ticketTarget, type PrinterSetting, type TicketLine } from "./ticketPrint";
import { arrange, arrivals, canSkipToReady, isPending, printsOnArrival, COLUMN_LABEL, COLUMNS, isLate, isLater, minutesWaiting, nextAction, SOURCE_LABEL, stillCalling, waitingFor, type BoardAnswer, type BoardOrder, type Column, type PrepAction } from "./branchBoard";

/** How often the screen asks for new orders while it's showing. */
const POLL_MS = 8_000;
/** While a new order waits for someone to start it, the chime repeats this often. */
const REPEAT_MS = 20_000;

const clock = (iso: string | Date) => new Date(iso).toLocaleTimeString(locale(), { hour: "numeric", minute: "2-digit" });
const optionList = (options: string[]) => options.join(lang() === "ar" ? "، " : ", ");

/** A phone-sized screen (a SUNMI handheld held upright): one column at a time, picked with tabs. */
const NARROW = "(max-width: 600px)";
function useNarrow() {
  const [narrow, setNarrow] = useState(() => typeof matchMedia === "function" && matchMedia(NARROW).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const q = matchMedia(NARROW);
    const on = () => setNarrow(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return narrow;
}

/** Keeps a tablet's screen on while the board is open. Some browsers only allow it after a tap. */
function useScreenOn() {
  useEffect(() => {
    type Lock = { release: () => Promise<void> };
    const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<Lock> } };
    if (!nav.wakeLock) return;
    let lock: Lock | null = null;
    let asking = false;
    const take = async () => {
      if (lock || asking || document.visibilityState !== "visible") return;
      asking = true;
      try {
        lock = await nav.wakeLock!.request("screen");
        (lock as unknown as EventTarget).addEventListener?.("release", () => (lock = null));
      } catch {
        /* refused: try again on the next tap */
      } finally {
        asking = false;
      }
    };
    const again = () => void take();
    void take();
    document.addEventListener("visibilitychange", again);
    document.addEventListener("pointerdown", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      document.removeEventListener("pointerdown", again);
      void lock?.release().catch(() => undefined);
    };
  }, []);
}

/**
 * The branch's incoming orders, for a tablet at the pass: every order from the guest app, phone and
 * WhatsApp in columns New, Preparing, Ready and Done, with its lines and one big button for the next
 * step. A new order chimes until someone starts it, and its kitchen ticket prints by itself.
 */
export function BranchBoard() {
  const { branchId = "" } = useParams();
  const { can } = useSession();
  const { data, error, refetch } = useLoad(() => get<BoardAnswer>(`/prep/branches/${encodeURIComponent(branchId)}/orders`), [branchId]);
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [autoPrint, setAutoPrint] = useStored("crumb-board:auto-print", true);
  const [muted, setMuted] = useStored("crumb-board:muted", false);
  const [chime] = useState(createChime);
  const [soundLocked, setSoundLocked] = useState(false);
  const [calling, setCalling] = useState<Set<string>>(() => new Set());
  const [printing, setPrinting] = useState<BoardOrder[]>([]);
  const [printer, setPrinter] = useStored<PrinterSetting | null>("crumb-board:printer", null);
  const [panel, setPanel] = useState<"busy" | "printer" | "more" | null>(null);
  const [app] = useState(crumbBranch);
  const narrow = useNarrow();
  const [shown, setShown] = useState<Column>("new");
  const seen = useRef<{ branchId: string; ids: Set<string> } | null>(null);
  useScreenOn();

  // New orders come in by asking every few seconds while the screen shows, and at once when it comes back.
  useEffect(() => {
    const tick = () => {
      setNow(new Date());
      if (document.visibilityState === "visible") void refetch();
    };
    const id = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [refetch]);

  // Which orders just arrived: they chime, call until started, and print.
  useEffect(() => {
    if (!data || data.branch.id !== branchId) return;
    const known = seen.current?.branchId === branchId ? seen.current.ids : null;
    const { seen: ids, fresh } = arrivals(known, data.orders);
    seen.current = { branchId, ids };
    if (!known) setCalling(new Set());
    if (!fresh.length) return;
    setCalling((prev) => new Set([...prev, ...fresh.map((o) => o.id)]));
    setShown("new");
    if (!muted) setSoundLocked(!chime.play() && chime.supported);
    const print = fresh.filter(printsOnArrival);
    if (autoPrint && print.length) setPrinting((prev) => [...prev, ...print]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, branchId]);

  const orders = data?.branch.id === branchId ? data.orders : [];
  // Orders waiting to be accepted call until someone answers them, even ones there before the screen opened.
  const callingNow = [...stillCalling(calling, orders), ...orders.filter((o) => isPending(o) && !calling.has(o.id))];
  const ringing = callingNow.length > 0;

  // An order nobody has started keeps calling.
  useEffect(() => {
    if (!ringing || muted) return;
    const id = window.setInterval(() => setSoundLocked(!chime.play() && chime.supported), REPEAT_MS);
    return () => window.clearInterval(id);
  }, [ringing, muted, chime]);

  // The tab's title counts the orders waiting, for a screen left on another tab.
  useEffect(() => {
    const before = document.title;
    if (ringing) document.title = `(${callingNow.length}) ${t("New orders")}`;
    return () => {
      document.title = before;
    };
  }, [ringing, callingNow.length]);

  // Inside the Crumb Branch app with a printer set, tickets go straight to the printer. Otherwise
  // they go through the browser's print dialog once they're on the page.
  useEffect(() => {
    if (!printing.length) return;
    const to = ticketTarget(app, printer);
    if (app && to) {
      const jobs = printing;
      setPrinting([]);
      void (async () => {
        for (const o of jobs) {
          try {
            await sendTicket(app, to, drawTicket(ticketLines(o), to.paper, lang() === "ar"));
          } catch (e) {
            setFailed(t("Ticket {ref} didn't print: {reason}", { ref: o.number, reason: tr(e instanceof Error ? e.message : String(e)) }));
          }
        }
      })();
      return;
    }
    const id = window.setTimeout(() => {
      window.print();
      setPrinting([]);
    }, 100);
    return () => window.clearTimeout(id);
  }, [printing, app, printer]);

  const turnSoundOn = useCallback(async () => {
    setMuted(false);
    setSoundLocked(!(await chime.unlock()));
    chime.play();
  }, [chime, setMuted]);

  const act = async (o: BoardOrder, action: PrepAction) => {
    setBusy(o.id);
    setFailed(null);
    setCalling((prev) => {
      const next = new Set(prev);
      next.delete(o.id);
      return next;
    });
    try {
      await api<{ version: number }>("POST", `/prep/orders/${encodeURIComponent(o.id)}`, { action, version: o.prep.version });
      await refetch();
    } catch (e) {
      setFailed(tr(e instanceof Error ? e.message : String(e)));
      void refetch();
    } finally {
      setBusy(null);
    }
  };

  // Manual accept: Accept prints the kitchen ticket; Reject cancels the order and the guest is told.
  const respond = async (o: BoardOrder, verb: "accept" | "reject", reason?: string) => {
    setBusy(o.id);
    setFailed(null);
    setCalling((prev) => {
      const next = new Set(prev);
      next.delete(o.id);
      return next;
    });
    try {
      await api("POST", `/prep/orders/${encodeURIComponent(o.id)}/${verb}`, verb === "reject" ? { reason: reason ?? "" } : {});
      if (verb === "accept" && autoPrint) setPrinting((prev) => [...prev, { ...o, state: "accepted" }]);
      await refetch();
    } catch (e) {
      setFailed(tr(e instanceof Error ? e.message : String(e)));
      void refetch();
    } finally {
      setBusy(null);
    }
  };

  const [savingMode, setSavingMode] = useState(false);
  const setManual = async (manual: boolean) => {
    setSavingMode(true);
    setFailed(null);
    try {
      await api("PUT", `/prep/branches/${encodeURIComponent(branchId)}/accept-mode`, { manual });
      await refetch();
    } catch (e) {
      setFailed(tr(e instanceof Error ? e.message : String(e)));
    } finally {
      setSavingMode(false);
    }
  };

  const columns = useMemo(() => arrange(orders, now), [orders, now]);

  if (!can("orders.prepare"))
    return (
      <main className="page">
        <Notice>{t("Your account can't receive the branch's orders yet. Ask a manager for the right to receive and prepare orders.")}</Notice>
      </main>
    );
  if (!data && error)
    return (
      <main className="page">
        <Notice kind="error">{error}</Notice>
      </main>
    );
  if (!data) return <main className="page"><Loading /></main>;

  // The bar's controls; on a handheld they fold into Settings so the orders get the screen.
  const settings = (
    <>
      <button className={panel === "busy" ? "primary small-button" : "ghost small-button"} onClick={() => setPanel(panel === "busy" ? null : "busy")}>
        {t("Busy?")}
      </button>
      {app && (
        <button className={printer || app.builtIn ? "ghost small-button" : "primary small-button"} onClick={() => setPanel(panel === "printer" ? null : "printer")}>
          {printer || app.builtIn ? t("Printer") : t("Set up the printer")}
        </button>
      )}
      <label className="check board-toggle" title={t("When on, online orders wait here until someone taps Accept. When off, they're accepted as they come in.")}>
        <input type="checkbox" checked={!!data.manualAccept} disabled={savingMode} onChange={(e) => void setManual(e.target.checked)} />
        {t("Accept online orders by hand")}
      </label>
      <label className="check board-toggle">
        <input type="checkbox" checked={autoPrint} onChange={(e) => setAutoPrint(e.target.checked)} />
        {t("Print new orders")}
      </label>
    </>
  );

  return (
    <div className="board">
      <header className="board-bar no-print">
        <Link className="button ghost small-button" to={isDispatchHost() ? `/branches/${branchId}` : `/branches/${branchId}/menu`}>
          {t("Back")}
        </Link>
        <h1 className="board-title">
          {t("Incoming orders")} · {nm(data.branch)}
        </h1>
        <span className="board-clock num-inline">{clock(now)}</span>
        <span className="spacer" />
        {error && <span className="pill warn">{t("Can't reach Crumb. Trying again…")}</span>}
        <span className="board-pills">
          <BusyPills busy={data.busy} />
        </span>
        {narrow ? (
          <button className={panel === "more" ? "primary small-button" : "ghost small-button"} aria-expanded={panel === "more"} onClick={() => setPanel(panel === "more" ? null : "more")}>
            {t("Settings")}
          </button>
        ) : (
          settings
        )}
        {muted || soundLocked ? (
          <button className="primary small-button" onClick={() => void turnSoundOn()}>
            {t("Turn sound on")}
          </button>
        ) : (
          <button className="ghost small-button" onClick={() => setMuted(true)}>
            {t("Sound on")}
          </button>
        )}
        {!narrow && <LangSwitch />}
      </header>
      {narrow && panel === "more" && (
        <section className="board-panel board-more no-print" aria-label={t("Settings")}>
          {settings}
          <LangSwitch />
        </section>
      )}

      {panel === "busy" && <BusyPanel branchId={branchId} busy={data.busy} onChanged={() => void refetch()} onClose={() => setPanel(null)} />}
      {panel === "printer" && <PrinterPanel printer={printer} builtIn={app?.builtIn ?? null} onSave={setPrinter} onClose={() => setPanel(null)} />}

      {ringing && (
        <div className="board-alert no-print" role="alert">
          <strong>{callingNow.length === 1 ? t("New order {ref}", { ref: callingNow[0]!.number }) : t("{n} new orders", { n: callingNow.length })}</strong>
          <button className="ghost small-button" onClick={() => setCalling(new Set())}>
            {t("Stop the alert")}
          </button>
        </div>
      )}
      {failed && (
        <div className="no-print">
          <Notice kind="error">{failed}</Notice>
        </div>
      )}
      {data.truncated && <p className="muted small no-print">{t("Showing the latest 200 orders.")}</p>}

      {narrow && (
        <nav className="board-tabs no-print" aria-label={t("Incoming orders")}>
          {COLUMNS.map((c) => (
            <button key={c} className={c === shown ? "board-tab active" : "board-tab"} aria-pressed={c === shown} onClick={() => setShown(c)}>
              {t(COLUMN_LABEL[c])} <span className="board-count num-inline">{columns[c].length}</span>
            </button>
          ))}
        </nav>
      )}
      <div className={narrow ? "board-cols board-cols-one no-print" : "board-cols no-print"}>
        {COLUMNS.filter((c) => !narrow || c === shown).map((c) => (
          <section key={c} className={`board-col board-col-${c}`} aria-label={t(COLUMN_LABEL[c])}>
            <h2 className={narrow ? "board-col-title sr-only" : "board-col-title"}>
              {t(COLUMN_LABEL[c])} <span className="board-count num-inline">{columns[c].length}</span>
            </h2>
            {columns[c].length === 0 && <p className="muted small">{t(c === "new" ? "No new orders." : "Nothing here.")}</p>}
            {columns[c].map((o) => (
              <OrderCard key={o.id} o={o} now={now} calling={calling.has(o.id) || isPending(o)} busy={busy === o.id} onAct={(a) => void act(o, a)} onRespond={(v, r) => void respond(o, v, r)} onPrint={() => setPrinting([o])} canRefund={o.paymentType === "online" && can("orders.refund")} />
            ))}
          </section>
        ))}
      </div>

      <div className="board-print" aria-hidden>
        {printing.map((o) => (
          <Ticket key={o.id} o={o} />
        ))}
      </div>
    </div>
  );
}

function OrderCard({ o, now, calling, busy, onAct, onRespond, onPrint, canRefund }: { o: BoardOrder; now: Date; calling: boolean; busy: boolean; onAct: (a: PrepAction) => void; onRespond: (verb: "accept" | "reject", reason?: string) => void; onPrint: () => void; canRefund: boolean }) {
  const [rejecting, setRejecting] = useState(false);
  // Paid online: the payment and its Refund button, opened on demand (orders.refund only).
  const [showPay, setShowPay] = useState(false);
  const [reason, setReason] = useState("");
  const pending = isPending(o);
  const next = nextAction(o);
  const cancelled = o.state === "cancelled" || o.prep.state === "cancelled";
  const later = isLater(o, now);
  const waiting = waitingFor(o);
  const late = isLate(o, now);
  return (
    <article className={["board-card", calling && "calling", late && "late", cancelled && "cancelled", later && "later"].filter(Boolean).join(" ")}>
      <header className="board-card-head">
        <span className="board-number num-inline" dir="ltr">
          {o.number}
        </span>
        <span className="pill">{t(SOURCE_LABEL[o.source] ?? o.source)}</span>
        <span className="pill">{t(o.channel === "delivery" ? "Delivery" : "Pickup")}</span>
        {pending && <span className="pill warn">{t("Waiting to be accepted")}</span>}
        <span className="spacer" />
        <span className={`board-time num-inline ${late ? "warn" : ""}`}>{o.scheduledFor ? t("For {time}", { time: clock(o.scheduledFor) }) : t("{n} min", { n: minutesWaiting(o, now) })}</span>
      </header>
      {(o.customer?.name || o.area) && <p className="board-who">{[o.customer?.name, o.area].filter(Boolean).join(" · ")}</p>}
      <ul className="board-items">
        {o.items.map((i) => (
          <li key={i.id}>
            <span className="board-qty num-inline">{i.quantity}×</span>
            <span>
              {i.name}
              {i.options.length > 0 && <span className="block muted small">{optionList(i.options)}</span>}
              {i.notes && <span className="block board-note">{i.notes}</span>}
            </span>
          </li>
        ))}
      </ul>
      {o.notes && <p className="board-note">{o.notes}</p>}
      {cancelled && <p className="pill warn">{t("Cancelled")}</p>}
      {waiting && <p className="muted small">{t(waiting)}</p>}
      {pending && rejecting && (
        <div className="board-reject">
          <label className="board-field">
            {t("Why? (kept in the order's history)")}
            <input value={reason} maxLength={500} placeholder={t("Out of an item, closing soon…")} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className="board-card-foot">
            <button className="danger" disabled={busy} onClick={() => onRespond("reject", reason)}>
              {t("Reject order")}
            </button>
            <button className="ghost" disabled={busy} onClick={() => setRejecting(false)}>
              {t("Keep it")}
            </button>
          </div>
        </div>
      )}
      {pending && !rejecting && (
        <footer className="board-card-foot">
          <button className="primary board-go" disabled={busy} onClick={() => onRespond("accept")}>
            {t("Accept")}
          </button>
          <button className="ghost" disabled={busy} onClick={() => setRejecting(true)}>
            {t("Reject")}
          </button>
        </footer>
      )}
      {!pending && (
      <footer className="board-card-foot">
        {next && (
          <button className="primary board-go" disabled={busy} onClick={() => onAct(next.action)}>
            {t(next.label)}
          </button>
        )}
        {canSkipToReady(o) && (
          <button className="ghost" disabled={busy} onClick={() => onAct("MARK_READY")}>
            {t("Ready")}
          </button>
        )}
        <button className="ghost small-button" onClick={onPrint}>
          {t("Print")}
        </button>
        {canRefund && (
          <button className={showPay ? "primary small-button" : "ghost small-button"} aria-expanded={showPay} onClick={() => setShowPay(!showPay)}>
            {t("Payment")}
          </button>
        )}
      </footer>
      )}
      {showPay && <RefundPanel orderId={o.id} />}
    </article>
  );
}

/** The kitchen ticket as the Crumb Branch app prints it: the same as Ticket below, drawn as a picture. */
function ticketLines(o: BoardOrder): TicketLine[] {
  const lines: TicketLine[] = [
    { text: o.number, size: 52, bold: true, ltr: true },
    { text: [t(SOURCE_LABEL[o.source] ?? o.source), t(o.channel === "delivery" ? "Delivery" : "Pickup"), o.scheduledFor ? t("For {time}", { time: clock(o.scheduledFor) }) : clock(o.placedAt)].join(" · "), size: 26 },
  ];
  if (o.customer?.name) lines.push({ text: o.customer.name, size: 28, bold: true });
  lines.push({ text: "", size: 0, rule: true });
  for (const i of o.items) {
    lines.push({ text: `${i.quantity}× ${i.name}`, size: 34, bold: true });
    if (i.options.length) lines.push({ text: optionList(i.options), size: 26 });
    if (i.notes) lines.push({ text: `** ${i.notes}`, size: 28, bold: true });
  }
  if (o.notes) lines.push({ text: "", size: 0, rule: true }, { text: `** ${o.notes}`, size: 28, bold: true });
  return lines;
}

/** The kitchen ticket: number, how it goes out, who, and the lines in large type. No prices. */
function Ticket({ o }: { o: BoardOrder }) {
  return (
    <section className="board-ticket">
      <p className="board-ticket-number" dir="ltr">
        {o.number}
      </p>
      <p>
        {t(SOURCE_LABEL[o.source] ?? o.source)} · {t(o.channel === "delivery" ? "Delivery" : "Pickup")} · {o.scheduledFor ? t("For {time}", { time: clock(o.scheduledFor) }) : clock(o.placedAt)}
      </p>
      {o.customer?.name && <p>{o.customer.name}</p>}
      <ul>
        {o.items.map((i) => (
          <li key={i.id}>
            <strong>{i.quantity}×</strong> {i.name}
            {i.options.length > 0 && <span className="block">{optionList(i.options)}</span>}
            {i.notes && <span className="block">** {i.notes}</span>}
          </li>
        ))}
      </ul>
      {o.notes && <p>** {o.notes}</p>}
    </section>
  );
}
