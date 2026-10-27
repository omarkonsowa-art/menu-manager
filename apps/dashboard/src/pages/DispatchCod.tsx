import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { api, get } from "../api";
import { useConfirm } from "../Confirm";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { nm, t, tn } from "../i18n";
import { Loading, money, Notice, useAction, useLoad } from "../ui";
import { clock } from "./DispatchPanel";
import { localMidnight } from "./dispatchDrivers";
import { cashRows, cashState, cashSummary, countIsCurrent, minorOf, type CashState, type ShiftCash } from "./dispatchCod";

const STATE_LABEL: Record<CashState, string> = { review: "Needs review", active: "Cash out", ready: "Ready to close", closed: "Closed" };
const STATE_PILL: Record<CashState, string> = { review: "pill danger", active: "pill warn", ready: "pill ok", closed: "pill" };

/** A counted difference in words: short or over, never a bare minus sign. */
function Difference({ minor }: { minor: number }) {
  if (minor === 0) return <span className="muted">{t("None")}</span>;
  return <span className="tone-danger">{t(minor < 0 ? "{amount} short" : "{amount} over", { amount: money(Math.abs(minor)) })}</span>;
}

/** One driver's shift close-out: the cash, the count, accepting a difference and closing the shift. */
function Reconcile({ shift, reload }: { shift: ShiftCash; reload: () => Promise<void> }) {
  const { can } = useSession();
  const ask = useConfirm();
  const action = useAction();
  const [handed, setHanded] = useState("");
  const [notes, setNotes] = useState("");
  const [accept, setAccept] = useState("");
  const state = cashState(shift);
  const r = shift.reconciliation;
  const mayCount = can("dispatch.assign");
  const submitted = minorOf(handed);
  const differs = submitted != null && submitted !== shift.expected;
  const handled = shift.totals.collected > 0 || shift.totals.returned > 0 || shift.totals.deposited > 0;
  const stale = !!r && !countIsCurrent(shift);

  const count = async () => {
    if (submitted == null) return;
    const done = await action.run(() => api("POST", `/dispatch/shifts/${shift.shiftId}/reconciliation`, { submitted, notes: notes.trim() || undefined }));
    if (done === undefined) return;
    setHanded("");
    setNotes("");
    await reload();
  };

  const approve = async () => {
    if (!r) return;
    const done = await action.run(() => api("POST", `/dispatch/shifts/${shift.shiftId}/reconciliation/approve`, { version: r.version, notes: accept.trim() }));
    if (done === undefined) return;
    setAccept("");
    await reload();
  };

  const close = async () => {
    const ok = await ask({ title: t("Close {name}'s shift?", { name: shift.name }), body: t("They go off shift and can't be given orders until they start a new one."), confirmLabel: t("Close shift") });
    if (!ok) return;
    await action.run(() => api("POST", `/dispatch/shifts/${shift.shiftId}/actions`, { action: "END_SHIFT" }));
    await reload();
  };

  return (
    <section className="card stack dispatch-cod-shift" aria-label={t("{name}'s cash", { name: shift.name })}>
      <div className="page-head">
        <div>
          <h2>{t("{name}'s cash", { name: shift.name })}</h2>
          <p className="muted small num-inline">
            {shift.endedAt ? t("Shift {start} to {end}", { start: clock(shift.startedAt), end: clock(shift.endedAt) }) : t("On shift since {time}", { time: clock(shift.startedAt) })}
          </p>
        </div>
        <span className={STATE_PILL[state]}>{t(STATE_LABEL[state])}</span>
      </div>
      {action.error && <Notice kind="error">{action.error}</Notice>}
      <dl className="dispatch-cod-lines num-inline">
        <dt>{t("Collected")}</dt>
        <dd>{money(shift.totals.collected)}</dd>
        <dt>{t("Returned to customers")}</dt>
        <dd>{shift.totals.returned ? `− ${money(shift.totals.returned)}` : money(0)}</dd>
        <dt>{t("Dropped at the branch")}</dt>
        <dd>{shift.totals.deposited ? `− ${money(shift.totals.deposited)}` : money(0)}</dd>
        <dt className="strong">{t("Expected")}</dt>
        <dd className="strong">{money(shift.expected)}</dd>
        {r && (
          <>
            <dt>{t("Handed in")}</dt>
            <dd>{money(r.submitted)}</dd>
            <dt>{t("Difference")}</dt>
            <dd>
              <Difference minor={r.difference} />
            </dd>
          </>
        )}
      </dl>
      {r?.notes && <p className="small muted dispatch-cod-notes">{r.notes}</p>}
      {stale && <Notice kind="warning">{t("Cash moved since the count. Count it again.")}</Notice>}

      {shift.state !== "ended" && handled && r?.state !== "approved" && (stale || !r || r.state === "discrepancy") && mayCount && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void count();
          }}
        >
          <div className="grid-2">
            <label>
              {t("Cash handed in (EGP)")}
              <input inputMode="decimal" value={handed} onChange={(e) => setHanded(e.target.value)} placeholder={(shift.expected / 100).toString()} required />
            </label>
            <label>
              {t("Notes")}
              <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} required={differs} placeholder={differs ? t("Why it differs") : undefined} />
            </label>
          </div>
          {differs && (
            <p className="small tone-danger">
              {t(submitted! < shift.expected ? "That's {amount} less than expected. Say why in the notes." : "That's {amount} more than expected. Say why in the notes.", { amount: money(Math.abs(submitted! - shift.expected)) })}
            </p>
          )}
          <div className="row-end inline">
            <button className="primary" disabled={action.busy || submitted == null || (differs && !notes.trim())}>
              {r ? t("Count again") : t("Record count")}
            </button>
          </div>
        </form>
      )}

      {state === "review" &&
        (can("dispatch.cod.close") ? (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void approve();
            }}
          >
            <label>
              {t("Why the difference is accepted")}
              <input value={accept} onChange={(e) => setAccept(e.target.value)} maxLength={500} required />
            </label>
            <div className="row-end inline">
              <button className="primary" disabled={action.busy || !accept.trim()}>
                {t("Accept the difference")}
              </button>
            </div>
          </form>
        ) : (
          <p className="muted small">{t("A supervisor with cash approval accepts the difference before the shift can close.")}</p>
        ))}

      {shift.state !== "ended" && mayCount && (
        <div className="row-end inline">
          {state !== "ready" && <span className="muted small">{state === "review" ? t("Close the shift once the difference is accepted.") : t("Count the cash before closing the shift.")}</span>}
          <button className={state === "ready" ? "primary" : "ghost"} disabled={action.busy || state !== "ready"} onClick={() => void close()}>
            {t("Close shift")}
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * Cash on delivery at the branch (section 13): what each driver collected, returned and dropped at
 * the branch today, what they should hand in, the count, and closing their shift once it's settled.
 */
export function DispatchCod() {
  const { branchId = "" } = useParams();
  const { branches } = useOrg();
  const [params, setParams] = useSearchParams();
  const branch = branches.find((b) => b.id === branchId);
  const { data, error, reload } = useLoad(() => get<ShiftCash[]>(`/dispatch/branches/${branchId}/cod/shifts?since=${encodeURIComponent(localMidnight().toISOString())}`), [branchId]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;

  const rows = cashRows(data);
  const summary = cashSummary(data);
  const picked = data.find((s) => s.shiftId === params.get("shift")) ?? null;
  const pick = (id: string | null) => setParams(id ? { shift: id } : {}, { replace: true });

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>{t("Cash on delivery")}</h1>
          <p className="muted">
            {t("Today's shifts at {branch}: the cash each driver should hand in, the count, and closing the shift.", { branch: nm(branch) })}{" "}
            {summary.drivers > 0 && <span className="num-inline">{t("{amount} with {n} drivers on shift.", { amount: money(summary.held), n: summary.drivers })}</span>}
          </p>
        </div>
        {summary.review > 0 && <span className="pill danger">{tn(summary.review, "{n} count to review", "{n} counts to review")}</span>}
      </div>
      {picked && <Reconcile key={picked.shiftId} shift={picked} reload={reload} />}
      {!rows.length ? (
        <Notice>
          {t("No shifts at this branch today.")} <Link to={`/branches/${branchId}/drivers`}>{t("See the drivers")}</Link>
        </Notice>
      ) : (
        <div className="table-scroll">
          <table className="table card dispatch-cod">
            <thead>
              <tr>
                <th>{t("Driver")}</th>
                <th>{t("Shift")}</th>
                <th className="num">{t("Collected")}</th>
                <th className="num">{t("Expected")}</th>
                <th className="num">{t("Handed in")}</th>
                <th className="num">{t("Difference")}</th>
                <th>{t("State")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => {
                const state = cashState(s);
                return (
                  <tr key={s.shiftId} className={picked?.shiftId === s.shiftId ? "selected" : undefined}>
                    <td>
                      <button type="button" className="link" onClick={() => pick(picked?.shiftId === s.shiftId ? null : s.shiftId)} aria-pressed={picked?.shiftId === s.shiftId}>
                        <strong>{s.name}</strong>
                      </button>
                    </td>
                    <td className="num-inline">
                      {s.endedAt ? t("Ended {time}", { time: clock(s.endedAt) }) : t(s.state === "on_break" ? "On break" : "On shift")}
                      <span className="muted small block">{s.endedAt ? t("Started {time}", { time: clock(s.startedAt) }) : t("Since {time}", { time: clock(s.startedAt) })}</span>
                    </td>
                    <td className="num">{money(s.totals.collected)}</td>
                    <td className="num">
                      <strong>{money(s.expected)}</strong>
                    </td>
                    <td className="num">{s.reconciliation ? money(s.reconciliation.submitted) : <span className="muted">—</span>}</td>
                    <td className="num">{s.reconciliation ? <Difference minor={s.reconciliation.difference} /> : <span className="muted">—</span>}</td>
                    <td>
                      <span className={STATE_PILL[state]}>{t(STATE_LABEL[state])}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
