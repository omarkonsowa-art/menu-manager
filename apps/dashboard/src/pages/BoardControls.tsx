import { useState } from "react";
import { api } from "../api";
import { locale, t, tr } from "../i18n";
import { Notice } from "../ui";
import { crumbBranch, drawTicket, printerHostOk, sendTicket, type PrinterSetting, type TicketLine, type TicketTarget } from "./ticketPrint";

/** Busy mode as the board answer carries it (apps/api/src/branch-busy.ts). */
export interface BranchBusy {
  pausedUntil: string | null;
  extraMinutes: number;
  extraUntil: string | null;
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString(locale(), { hour: "numeric", minute: "2-digit" });

/** What staff see in the bar while busy mode is on. */
export function BusyPills({ busy }: { busy: BranchBusy | undefined }) {
  if (!busy) return null;
  return (
    <>
      {busy.pausedUntil && <span className="pill warn">{t("Online orders paused until {time}", { time: clock(busy.pausedUntil) })}</span>}
      {busy.extraMinutes > 0 && busy.extraUntil && <span className="pill warn">{t("+{n} min prep until {time}", { n: busy.extraMinutes, time: clock(busy.extraUntil) })}</span>}
    </>
  );
}

/**
 * The kitchen is swamped: pause online orders for 15, 30 or 60 minutes, or add minutes to new orders'
 * preparation (for an hour) so drivers come later and guests see a later time. Both end by themselves.
 */
export function BusyPanel({ branchId, busy, onChanged, onClose }: { branchId: string; busy: BranchBusy | undefined; onChanged: () => void; onClose: () => void }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (body: { pauseMinutes?: number; extraMinutes?: number }) => {
    setSaving(true);
    setError(null);
    try {
      await api("PUT", `/prep/branches/${encodeURIComponent(branchId)}/busy`, body);
      onChanged();
    } catch (e) {
      setError(tr(e instanceof Error ? e.message : String(e)));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="board-panel no-print" aria-label={t("Busy mode")}>
      <div className="board-panel-row">
        <strong>{t("Pause online orders")}</strong>
        {[15, 30, 60].map((m) => (
          <button key={m} className="ghost" disabled={saving} onClick={() => void change({ pauseMinutes: m })}>
            {t("{n} min", { n: m })}
          </button>
        ))}
        {busy?.pausedUntil && (
          <button className="primary" disabled={saving} onClick={() => void change({ pauseMinutes: 0 })}>
            {t("Take orders again")}
          </button>
        )}
      </div>
      <p className="muted small">{t("Guests can't order from this branch in the app until then. Phone and WhatsApp orders still come in.")}</p>
      <div className="board-panel-row">
        <strong>{t("Add to preparation time")}</strong>
        {[10, 20, 30].map((m) => (
          <button key={m} className="ghost" disabled={saving} onClick={() => void change({ extraMinutes: m })}>
            {t("+{n} min", { n: m })}
          </button>
        ))}
        {busy && busy.extraMinutes > 0 && (
          <button className="primary" disabled={saving} onClick={() => void change({ extraMinutes: 0 })}>
            {t("Stop adding time")}
          </button>
        )}
      </div>
      <p className="muted small">{t("For the next hour, new orders get this much longer: drivers come later and guests see the later time.")}</p>
      {error && <Notice kind="error">{error}</Notice>}
      <div className="board-panel-row">
        <button className="ghost small-button" onClick={onClose}>
          {t("Close")}
        </button>
      </div>
    </section>
  );
}

/** Where this device's tickets go, when the board runs inside the Crumb Branch app. */
export function PrinterPanel({ printer, builtIn, onSave, onClose }: { printer: PrinterSetting | null; builtIn: { paper: 58 | 80 } | null; onSave: (p: PrinterSetting | null) => void; onClose: () => void }) {
  const [host, setHost] = useState(printer?.host ?? "");
  const [port, setPort] = useState(String(printer?.port ?? 9100));
  const [paper, setPaper] = useState<PrinterSetting["paper"]>(printer?.paper ?? 80);
  const [note, setNote] = useState<{ kind: "error" | "ok"; text: string } | null>(null);
  const read = (): PrinterSetting | null => {
    const p = Number(port);
    if (!printerHostOk(host)) {
      setNote({ kind: "error", text: t("Type the printer's address on this branch's network, like 192.168.1.50.") });
      return null;
    }
    if (!Number.isInteger(p) || p < 9100 || p > 9109) {
      setNote({ kind: "error", text: t("The printer port must be 9100 to 9109") });
      return null;
    }
    return { host: host.trim(), port: p, paper };
  };
  const test = async (to: TicketTarget) => {
    const app = crumbBranch();
    if (!app) return;
    setNote(null);
    try {
      await sendTicket(app, to, drawTicket(TEST_TICKET(), to.paper, document.documentElement.dir === "rtl"));
      setNote({ kind: "ok", text: t("Sent to the printer.") });
    } catch (e) {
      setNote({ kind: "error", text: t("The ticket didn't print: {reason}", { reason: tr(e instanceof Error ? e.message : String(e)) }) });
    }
  };
  const testNetwork = () => {
    const s = read();
    if (s) void test({ kind: "network", host: s.host, port: s.port, paper: s.paper });
  };
  return (
    <section className="board-panel no-print" aria-label={t("Printer")}>
      {builtIn && (
        <>
          <p>{printer ? t("This device has its own printer. Tickets go to the network printer below while one is set.") : t("Tickets print on this device's own printer.")}</p>
          <div className="board-panel-row">
            <button className="ghost" onClick={() => void test({ kind: "builtin", paper: builtIn.paper })}>
              {t("Print a test here")}
            </button>
          </div>
          <strong>{t("Or use a printer on the network")}</strong>
        </>
      )}
      <div className="board-panel-row">
        <label className="board-field">
          {t("Printer address")}
          <input dir="ltr" inputMode="decimal" placeholder="192.168.1.50" value={host} onChange={(e) => setHost(e.target.value)} />
        </label>
        <label className="board-field">
          {t("Port")}
          <input dir="ltr" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} />
        </label>
        <label className="board-field">
          {t("Paper")}
          <select value={paper} onChange={(e) => setPaper(Number(e.target.value) as PrinterSetting["paper"])}>
            <option value={80}>80 mm</option>
            <option value={58}>58 mm</option>
          </select>
        </label>
      </div>
      <p className="muted small">{t("The receipt printer's address is on its settings slip: hold its feed button while switching it on.")}</p>
      {note && <Notice kind={note.kind === "error" ? "error" : "success"}>{note.text}</Notice>}
      <div className="board-panel-row">
        <button
          className="primary"
          onClick={() => {
            const s = read();
            if (s) {
              onSave(s);
              setNote({ kind: "ok", text: t("Saved on this device.") });
            }
          }}
        >
          {t("Save")}
        </button>
        <button className="ghost" onClick={testNetwork}>
          {t("Print a test")}
        </button>
        {printer && (
          <button className="ghost" onClick={() => onSave(null)}>
            {t("Forget this printer")}
          </button>
        )}
        <button className="ghost small-button" onClick={onClose}>
          {t("Close")}
        </button>
      </div>
    </section>
  );
}

/** A short ticket to check the printer, with Arabic so joined letters show. */
const TEST_TICKET = (): TicketLine[] => [
  { text: "Crumb", size: 44, bold: true, ltr: true },
  { text: t("Test ticket"), size: 30 },
  { text: "", size: 0, rule: true },
  { text: t("If you can read this, the printer is ready."), size: 26 },
  { text: "١٢٣ 123", size: 26 },
];
