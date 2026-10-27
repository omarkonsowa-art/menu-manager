import { useEffect, useState } from "react";
import { get } from "../api";
import { t, tn } from "../i18n";
import { money, useLoad } from "../ui";
import { clock, type PanelActions } from "./DispatchPanel";
import { orderRef } from "./DispatchQueue";
import type { DispatchDriver, DispatchTask } from "./dispatchModel";
import { impact, isEditable, judge, moveStop, placeStop, type Leg, type RunDetail, type Sequence } from "./dispatchRun";

const STATE_LABEL: Record<RunDetail["run"]["state"], string> = {
  draft: "Planned, not sent yet",
  locked: "Given to the driver",
  active: "Under way",
  completed: "Completed",
  cancelled: "Cancelled",
};

/** A stop being dragged within the route editor, kept apart from orders dragged onto drivers. */
const STOP_TYPE = "application/x-crumb-stop";

/** "+7 min" later or "−5 min" earlier. */
const shift = (n: number) => (n > 0 ? t("+{n} min", { n }) : t("−{n} min", { n: -n }));
/** "9 min to spare" or "3 min late". */
const margin = (n: number) => (n >= 0 ? t("{n} min to spare", { n: Math.round(n) }) : t("{n} min late", { n: Math.max(1, Math.round(-n)) }));

/**
 * One run in Live Details: driver, state, load, cash, driving time and the stops in order, each
 * drop-off with when it arrives against the SLA. On a planned run the dispatcher can move stops;
 * the effect shows at once ("#1524 −5 min, #1521 +7 min, now late. Not recommended.") before
 * anything is saved, and Crumb's own order is one button away. It explains rather than blocks.
 */
export function RunPanel({ runId, stamp, tasks, drivers, branchName, act, onSelectOrder }: { runId: string; stamp: number; tasks: DispatchTask[]; drivers: DispatchDriver[]; branchName: (id: string | null) => string; act: PanelActions; onSelectOrder: (taskId: string) => void }) {
  const detail = useLoad(() => get<RunDetail>(`/dispatch/runs/${encodeURIComponent(runId)}`), [runId, stamp]);
  const state = detail.data?.run.state;
  // Only planned runs have a sequence to compare; a run under way shows its stops alone.
  const seq = useLoad(() => (state && isEditable(state) ? get<Sequence>(`/dispatch/runs/${encodeURIComponent(runId)}/sequence`) : Promise.resolve(null)), [runId, stamp, state]);
  const [draft, setDraft] = useState<string[] | null>(null);
  // The stop being dragged to a new place, by its position in the order.
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  // A new version of the run (saved here or changed elsewhere) starts the editor over.
  const version = detail.data?.run.version;
  useEffect(() => setDraft(null), [version]);
  const proposal = useLoad(
    () => (draft ? get<Sequence>(`/dispatch/runs/${encodeURIComponent(runId)}/sequence?stopIds=${draft.map(encodeURIComponent).join(",")}`) : Promise.resolve(null)),
    [runId, draft?.join(",")],
  );

  if (!detail.data) return detail.error ? <p className="muted small">{detail.error}</p> : <p className="muted small">{t("Loading the run…")}</p>;
  const { run, stops } = detail.data;
  const driver = drivers.find((d) => d.driver.id === run.driverId);
  const taskOf = (id: string | null) => tasks.find((x) => x.task.id === id);
  const refOf = (id: string | null) => {
    const x = taskOf(id);
    return x ? orderRef(x) : `#${(id ?? "").slice(-6)}`;
  };
  const sequence = seq.data;
  const proposed = draft ? (proposal.data?.proposed ?? null) : null;
  const leg: Leg | null = proposed ?? sequence?.current ?? null;
  const order = draft ?? sequence?.current.stopIds ?? stops.map((s) => s.id);
  const byId = (id: string) => stops.find((s) => s.id === id)!;
  const dropoffs = stops.filter((s) => s.kind === "dropoff");
  const units = dropoffs.reduce((n, s) => n + (taskOf(s.deliveryTaskId)?.task.capacityUnits ?? 1), 0);
  const cash = dropoffs.reduce((n, s) => n + (taskOf(s.deliveryTaskId)?.task.codAmount ?? 0), 0);
  const editable = isEditable(run.state) && act.mayBatch && !!sequence;
  const verdict = proposed && sequence ? judge(sequence.recommended, proposed) : null;
  const changes = proposed && sequence ? impact(sequence.current, proposed) : [];
  const crumbSaves = sequence && !draft && sequence.changed ? Math.round(sequence.current.drivingMinutes - sequence.recommended.drivingMinutes) : 0;

  return (
    <>
      <header className="ld-panel-head">
        <h2>{t("Run")}</h2>
        <span className="muted small">
          {driver?.name ?? t("Driver")} · {t(STATE_LABEL[run.state])}
        </span>
      </header>

      <section className="ld-block">
        <div className="ld-line">
          <span className="muted">{t("Load")}</span>
          <span className="num">
            {tn(units, "{n} unit", "{n} units")}
            {driver ? ` / ${driver.driver.capacityUnits}` : ""}
          </span>
        </div>
        <div className="ld-line">
          <span className="muted">{t("Cash on delivery")}</span>
          <span className="num">{cash > 0 ? money(cash) : t("None")}</span>
        </div>
        {leg && (
          <>
            <div className="ld-line">
              <span className="muted">{t("Driving")}</span>
              <span className="num">{t("About {n} min", { n: Math.round(leg.drivingMinutes) })}</span>
            </div>
            <div className="ld-line">
              <span className="muted">{t("Last drop-off")}</span>
              <span className="num">{clock(leg.finishAt)}</span>
            </div>
          </>
        )}
      </section>

      <section className="ld-block">
        <h3>{t("Stops")}</h3>
        <ol className="ld-stops">
          {order.map((id, i) => {
            const s = byId(id);
            if (!s) return null;
            const at = s.deliveryTaskId ? leg?.tasks[s.deliveryTaskId] : undefined;
            const up = editable ? moveStop(order, stops, i, -1) : null;
            const down = editable ? moveStop(order, stops, i, 1) : null;
            return (
              <li
                key={id}
                className={`ld-stop stop-${s.kind}${s.completedAt ? " done" : ""}${dragFrom === i ? " dragging" : ""}${dragFrom !== null && dragFrom !== i && placeStop(order, stops, dragFrom, i) ? " drop-target" : ""}`}
                // Dragging a stop is the quick way; ↑ and ↓ do the same from the keyboard.
                draggable={editable && !s.completedAt && !act.busy}
                onDragStart={(e) => {
                  e.dataTransfer.setData(STOP_TYPE, id);
                  e.dataTransfer.effectAllowed = "move";
                  setDragFrom(i);
                }}
                onDragEnd={() => setDragFrom(null)}
                onDragOver={(e) => {
                  if (dragFrom === null || !placeStop(order, stops, dragFrom, i)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                }}
                onDrop={(e) => {
                  const next = dragFrom === null ? null : placeStop(order, stops, dragFrom, i);
                  setDragFrom(null);
                  if (!next) return;
                  e.preventDefault();
                  setDraft(next);
                }}
              >
                <span className="ld-stop-mark" aria-hidden="true" />
                <span className="ld-stop-what">
                  {s.kind === "pickup" ? (
                    <span>{t("Pick up at {branch}", { branch: branchName(s.branchId) })}</span>
                  ) : (
                    <button type="button" className="link" onClick={() => s.deliveryTaskId && onSelectOrder(s.deliveryTaskId)}>
                      {refOf(s.deliveryTaskId)}
                    </button>
                  )}
                  {s.completedAt && <span className="muted small"> · {t("Done")}</span>}
                </span>
                {at && !s.completedAt && (
                  <span className={`ld-stop-when num${at.marginMinutes < 0 ? " tone-danger" : ""}`}>
                    {clock(at.deliveredAt)} · {margin(at.marginMinutes)}
                  </span>
                )}
                {editable && (up || down) && (
                  <span className="ld-stop-move">
                    <button type="button" className="ghost icon-button" disabled={!up || act.busy} onClick={() => up && setDraft(up)} aria-label={t("Move {stop} earlier", { stop: s.kind === "pickup" ? t("the pickup") : refOf(s.deliveryTaskId) })}>
                      ↑
                    </button>
                    <button type="button" className="ghost icon-button" disabled={!down || act.busy} onClick={() => down && setDraft(down)} aria-label={t("Move {stop} later", { stop: s.kind === "pickup" ? t("the pickup") : refOf(s.deliveryTaskId) })}>
                      ↓
                    </button>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
        {run.state === "active" && <p className="muted small">{t("This run is under way, so its stops can't be moved here.")}</p>}
      </section>

      {draft && (
        <section className={`ld-block ld-impact${verdict && !verdict.ok ? " not-recommended" : ""}`} aria-live="polite">
          <h3>{t("Effect of this order")}</h3>
          {proposal.error ? (
            <p className="small tone-danger">{proposal.error}</p>
          ) : !proposed || !verdict ? (
            <p className="muted small">{t("Working out the effect…")}</p>
          ) : (
            <>
              {changes.length ? (
                <ul className="plain-list small">
                  {changes.map((c) => (
                    <li key={c.taskId} className={c.newlyLate ? "tone-danger" : c.deltaMinutes > 0 ? "tone-warn" : undefined}>
                      {refOf(c.taskId)} {shift(c.deltaMinutes)}
                      {c.newlyLate ? ` · ${t("now late")}` : ""}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted small">{t("No customer's time changes.")}</p>
              )}
              {verdict.ok ? (
                <p className="small">{t("Every order stays within its SLA.")}</p>
              ) : (
                <p className="small ld-verdict">
                  <strong>{t("Not recommended.")}</strong>{" "}
                  {verdict.newlyLate.length > 0 && t("{orders} would be late.", { orders: verdict.newlyLate.map(refOf).join(", ") })}
                  {verdict.newlyLate.length > 0 && verdict.extraDrivingMinutes > 1 && " "}
                  {verdict.extraDrivingMinutes > 1 && t("{n} min more driving than Crumb's order.", { n: verdict.extraDrivingMinutes })}
                </p>
              )}
            </>
          )}
          <div className="row-end inline">
            <button type="button" className="ghost small-button" disabled={act.busy} onClick={() => setDraft(null)}>
              {t("Undo")}
            </button>
            {sequence && draft.join() !== sequence.recommended.stopIds.join() && (
              <button type="button" className="ghost small-button" disabled={act.busy} onClick={() => setDraft(sequence.recommended.stopIds)}>
                {t("Use Crumb's order")}
              </button>
            )}
            <button type="button" className={`${verdict?.ok === false ? "ghost" : "primary"} small-button`} disabled={act.busy || !proposed} onClick={() => sequence && act.reorder(runId, draft, run.version)}>
              {verdict?.ok === false ? t("Save anyway") : t("Save order")}
            </button>
          </div>
        </section>
      )}

      {editable && crumbSaves > 0 && (
        <section className="ld-block ld-crumb">
          <p className="small">{t("Crumb's order saves {n} min of driving.", { n: crumbSaves })}</p>
          <div className="row-end inline">
            <button type="button" className="ghost small-button" disabled={act.busy} onClick={() => setDraft(sequence!.recommended.stopIds)}>
              {t("Preview Crumb's order")}
            </button>
          </div>
        </section>
      )}
    </>
  );
}
