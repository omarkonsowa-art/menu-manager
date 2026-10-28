import { useState } from "react";
import { get } from "../api";
import { t, tr } from "../i18n";
import { CATEGORY_LABEL, SEVERITY_LABEL, minutesAgo, type PanelActions } from "./DispatchPanel";
import { nextStep, stepTarget, type NextStep } from "./dispatchExceptions";
import type { DispatchException, Selection } from "./dispatchModel";

const STEP_LABEL: Record<Exclude<NextStep, "resolve">, string> = {
  contact_driver: "Contact driver",
  rescue: "Rescue",
  reassign: "Reassign",
  review: "Review",
};

/** How an exception was settled, as the server names it (resolutionsFor in @crumb/dispatch). */
const RESOLUTION_LABEL: Record<string, string> = {
  gps_restored: "Location is back",
  reassigned: "Reassigned",
  transferred: "Moved to another driver",
  returned_to_branch: "Returned to the branch",
  confirmed_with_driver: "Checked with the driver",
  driver_recovered: "Driver is back on the road",
  delivered_after_wait: "Delivered after waiting",
  retried: "Tried again",
  address_corrected: "Address corrected",
  cancelled: "Cancelled",
  remade: "Remade",
  refunded: "Refunded",
  delivered_anyway: "Delivered anyway",
  paid: "Paid",
  partial_payment: "Partly paid",
  rebooked: "Booked another courier",
  waited: "Waited for the kitchen",
  rescued: "Rescued",
  accepted_late: "Accepted it late",
  pooled_driver: "Borrowed a driver",
  external_courier: "External courier",
  accepted_delay: "Accepted the delay",
  disposed: "Thrown away",
  other: "Other",
};

/**
 * One exception: what it is, about whom, how long it's been open, the playbook's next action, and
 * the buttons to take it (the next step, Acknowledge, Resolve with how). Resolving asks the server
 * which outcomes the kind allows, so the list never drifts from it.
 */
export function ExceptionRow({ e, subject, now, act, onStep }: { e: DispatchException; subject: string | null; now: Date; act: PanelActions; onStep: (s: Selection) => void }) {
  const [resolutions, setResolutions] = useState<string[] | null>(null);
  const [resolution, setResolution] = useState("");
  const [note, setNote] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const step = nextStep(e);
  const target = stepTarget(e);
  const startResolve = async () => {
    setLoadError(null);
    try {
      const full = await get<{ resolutions: string[] }>(`/dispatch/exceptions/${e.id}`);
      setResolutions(full.resolutions);
      setResolution(full.resolutions[0] ?? "other");
    } catch (err) {
      setLoadError(err instanceof Error ? tr(err.message) : String(err));
    }
  };
  return (
    <li className={`ld-exception severity-${e.severity}${e.state === "acknowledged" ? " acknowledged" : ""}`}>
      <div className="ld-exception-head">
        <strong>{t(CATEGORY_LABEL[e.category] ?? "Other")}</strong>
        <span className="muted small">{t("{n} min ago", { n: minutesAgo(e.openedAt, now) })}</span>
      </div>
      <div className="small">
        <span className={`ld-severity severity-${e.severity}`}>{t(SEVERITY_LABEL[e.severity])}</span>
        {subject && <span> · {subject}</span>}
        {e.state === "acknowledged" && <span className="muted"> · {t("Acknowledged")}</span>}
      </div>
      {e.details && <p className="small ld-exception-details">{e.details}</p>}
      <p className="small muted">{tr(e.recommendedAction)}</p>
      {loadError && <p className="small tone-danger">{loadError}</p>}
      {resolutions ? (
        <form
          className="stack ld-resolve"
          onSubmit={(ev) => {
            ev.preventDefault();
            act.exception(e, "RESOLVE", { resolution, note: note.trim() || undefined });
          }}
        >
          <select value={resolution} onChange={(ev) => setResolution(ev.target.value)} aria-label={t("How it was resolved")}>
            {resolutions.map((r) => (
              <option key={r} value={r}>
                {t(RESOLUTION_LABEL[r] ?? r)}
              </option>
            ))}
          </select>
          <input value={note} onChange={(ev) => setNote(ev.target.value)} placeholder={resolution === "other" ? t("Say how it was resolved") : t("Note (optional)")} aria-label={t("Note")} required={resolution === "other"} />
          <div className="row-end inline">
            <button type="button" className="ghost small-button" onClick={() => setResolutions(null)}>
              {t("Cancel")}
            </button>
            <button className="primary small-button" disabled={act.busy || (resolution === "other" && !note.trim())}>
              {t("Resolve")}
            </button>
          </div>
        </form>
      ) : (
        <div className="row-end inline">
          {step !== "resolve" && target && (
            <button type="button" className="ghost small-button" onClick={() => onStep(target)}>
              {t(STEP_LABEL[step])}
            </button>
          )}
          {step === "resolve" && target && (
            <button type="button" className="ghost small-button" onClick={() => onStep(target)}>
              {target.kind === "order" ? t("Open order") : t("Open driver")}
            </button>
          )}
          {act.mayAssign && e.state === "open" && (
            <button type="button" className="ghost small-button" disabled={act.busy} onClick={() => act.exception(e, "ACKNOWLEDGE")}>
              {t("Acknowledge")}
            </button>
          )}
          {act.mayAssign && (
            <button type="button" className="ghost small-button" disabled={act.busy} onClick={() => void startResolve()}>
              {t("Resolve")}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * The Exception Center (section 10): a drawer from the ⚠ button over the map, not permanent
 * clutter. Most severe first, as the server sorts them; each row says what to do next.
 */
export function ExceptionDrawer({ exceptions, subjectOf, now, act, onStep, onClose }: { exceptions: DispatchException[]; subjectOf: (e: DispatchException) => string | null; now: Date; act: PanelActions; onStep: (s: Selection) => void; onClose: () => void }) {
  const open = exceptions.filter((e) => e.state !== "resolved");
  return (
    <aside className="ld-drawer" aria-label={t("Exceptions")}>
      <header className="ld-drawer-head">
        <h2>{t("Exceptions")}</h2>
        <span className="muted small">{open.length}</span>
        <span className="spacer" />
        <button type="button" className="ghost small-button" onClick={onClose}>
          {t("Close")}
        </button>
      </header>
      {!open.length ? (
        <p className="muted small">{t("No open exceptions.")}</p>
      ) : (
        <ul className="plain-list ld-exception-list">
          {open.map((e) => (
            <ExceptionRow key={e.id} e={e} subject={subjectOf(e)} now={now} act={act} onStep={onStep} />
          ))}
        </ul>
      )}
    </aside>
  );
}
