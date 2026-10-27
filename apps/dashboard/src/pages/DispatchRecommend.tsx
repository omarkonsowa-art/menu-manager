import { Fragment, useState, type ReactNode } from "react";
import { get } from "../api";
import { lang, t, tr } from "../i18n";
import { useLoad } from "../ui";
import { clock, type PanelActions } from "./DispatchPanel";
import { partnerOf, routeOf, wholeMinutes, type BatchProposal, type Candidate, type ExclusionReason, type Factor, type PlanStop, type Recommendation } from "./dispatchRecommend";

export const EXCLUDED_LABEL: Record<ExclusionReason, string> = {
  unavailable: "Off shift",
  on_break: "On break",
  gps_stale: "No recent location",
  not_authorized: "Not allowed at this branch",
  over_capacity: "Not enough room",
  over_cash_limit: "Over their cash limit",
  batch_full: "Their run is full",
  batch_rules: "Would hold up their other orders",
};

/** One reason for or against, in words. */
function factorText(f: Factor): string {
  switch (f.code) {
    case "healthy_sla":
      return t("Arrives {n} min inside the SLA", { n: wholeMinutes(f.minutes) });
    case "at_branch_on_time":
      return wholeMinutes(f.minutes) ? t("Reaches the branch {n} min before the food is ready", { n: wholeMinutes(f.minutes) }) : t("Reaches the branch as the food is ready");
    case "joins_run":
      return t("Joins the run they already have");
    case "saves_fleet_time":
      return t("Saves {n} min of driving against a separate run", { n: wholeMinutes(f.minutes) });
    case "sla_risk":
      return t("Arrives {n} min past the SLA", { n: wholeMinutes(f.minutes) });
    case "driver_waits":
      return t("Waits {n} min at the branch for the food", { n: wholeMinutes(f.minutes) });
    case "food_waits":
      return t("Food waits {n} min for the driver", { n: wholeMinutes(f.minutes) });
    case "delays_other_orders":
      return t("Their other orders arrive up to {n} min later", { n: wholeMinutes(f.minutes) });
    case "changes_locked_run":
      return t("Changes a run the driver already accepted");
    case "warning":
      return tr(f.text);
  }
}

/** "9 min to spare" before the SLA target, or "3 min late". */
export const margin = (n: number) => (n >= 0 ? t("{n} min to spare", { n: Math.round(n) }) : t("{n} min late", { n: wholeMinutes(-n) }));

/** The one Crumb mark every recommendation carries. */
export const CrumbMark = () => <span className="ld-crumb-mark" aria-hidden="true" />;

export function Route({ stops, refOf }: { stops: PlanStop[]; refOf: (taskId: string) => string }) {
  return (
    <span className="ld-route">
      {routeOf(stops, refOf).map((s, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="ld-route-arrow" aria-hidden="true" />}
          <span className={s.kind === "branch" ? "muted" : undefined}>{s.kind === "branch" ? t("Branch") : s.ref}</span>
        </Fragment>
      ))}
    </span>
  );
}

/** The drivers Crumb left out, each with why. */
function NotOffered({ excluded }: { excluded: Recommendation["excluded"] }) {
  const list = excluded.map((e) => `${e.name ?? t("Driver")} (${t(EXCLUDED_LABEL[e.reason])})`).join(lang() === "ar" ? "، " : ", ");
  return (
    <p className="muted small">
      {t("Not offered")}: {list}
    </p>
  );
}

function Reasons({ title, items, tone }: { title: string; items: Factor[]; tone?: "warn" }) {
  if (!items.length) return null;
  return (
    <div className={`ld-reasons${tone ? ` tone-${tone}` : ""}`}>
      <span className="ld-reasons-title">{title}</span>
      <ul className="plain-list">
        {items.map((f, i) => (
          <li key={i}>{factorText(f)}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Crumb's recommendation for a waiting order in the order panel: the best driver with the route,
 * when the order would arrive, why and what it costs, and [Approve]; the other drivers side by side
 * under "Compare options"; and, when the order pairs well with another, that batch as a second plan.
 * Reloads with the console, so it never shows a plan from before the last change. Without a plan
 * (no coordinates, or the request failed) it shows `fallback`, the plain list of free drivers.
 */
export function CrumbRecommends({ taskId, stamp, pair, refOf, act, fallback }: { taskId: string; stamp: number; pair: BatchProposal | undefined; refOf: (taskId: string) => string; act: PanelActions; fallback: ReactNode }) {
  const rec = useLoad(() => get<Recommendation>(`/dispatch/tasks/${encodeURIComponent(taskId)}/recommendations`), [taskId, stamp]);
  const [comparing, setComparing] = useState(false);
  if (!rec.data) {
    if (rec.error && !rec.loading) return <>{fallback}</>;
    return <p className="muted small">{t("Crumb is working out the best driver…")}</p>;
  }
  const r = rec.data;
  if (r.externalOnly) return <p className="muted small">{t("This branch sends its orders to external couriers.")}</p>;
  const best = r.candidates[0];
  const approve = (c: Candidate) => (c.runId ? act.join(c.driverId, c.runId, taskId) : act.assign(c.driverId, [taskId]));
  // Joining a run is building a batch, which needs the batch permission.
  const mayApprove = (c: Candidate) => act.mayAssign && (!c.runId || act.mayBatch);
  const buttonLabel = (c: Candidate, label: string) => (act.assigning === c.driverId ? t("Assigning…") : label);

  return (
    <div className="ld-recommend">
      {best ? (
        <div className="ld-plan">
          <div className="ld-plan-head">
            <strong>{best.name ?? t("Driver")}</strong>
            <span className="muted small">{best.runId ? t("Joins their run") : t("New run")}</span>
          </div>
          <Route stops={best.stops} refOf={refOf} />
          <div className="ld-line">
            <span className="muted">{t("Arrives about")}</span>
            <span className="num">
              {clock(best.deliveredAt)} · {margin(best.marginMinutes)}
            </span>
          </div>
          <Reasons title={t("Why")} items={best.positives} />
          <Reasons title={t("Tradeoff")} items={best.tradeoffs} tone="warn" />
          <div className="row-end inline">
            {r.candidates.length > 1 && (
              <button type="button" className="ghost small-button" aria-expanded={comparing} onClick={() => setComparing((c) => !c)}>
                {comparing ? t("Hide options") : t("Compare options")}
              </button>
            )}
            {mayApprove(best) && (
              <button type="button" className="primary small-button" data-shortcut="assign" disabled={act.busy} onClick={() => approve(best)}>
                {buttonLabel(best, t("Approve"))}
              </button>
            )}
          </div>
        </div>
      ) : (
        <p className="muted small">{t("No driver can take this order right now.")}</p>
      )}

      {pair && (
        <div className="ld-plan ld-plan-batch">
          <div className="ld-plan-head">
            <strong>{t("Send with {order}", { order: refOf(partnerOf(pair, taskId)) })}</strong>
            <span className="muted small">{pair.name ?? t("Driver")}</span>
          </div>
          <Route stops={pair.stops} refOf={refOf} />
          <p className="small">{t("Saves {n} min of driving", { n: wholeMinutes(pair.savingMinutes) })}</p>
          {pair.taskIds.some((id) => wholeMinutes(pair.delayMinutes[id] ?? 0) > 0) && (
            <p className="small tone-warn">
              {pair.taskIds
                .filter((id) => wholeMinutes(pair.delayMinutes[id] ?? 0) > 0)
                .map((id) => t("{order} arrives {n} min later", { order: refOf(id), n: wholeMinutes(pair.delayMinutes[id]!) }))
                .join(" · ")}
            </p>
          )}
          {act.mayAssign && act.mayBatch && (
            <div className="row-end inline">
              <button type="button" className="ghost small-button" disabled={act.busy} onClick={() => act.assign(pair.driverId, pair.taskIds)}>
                {act.assigning === pair.driverId ? t("Assigning…") : t("Approve batch")}
              </button>
            </div>
          )}
        </div>
      )}

      {comparing && (
        <div className="ld-compare">
          <table>
            <thead>
              <tr>
                <th>{t("Driver")}</th>
                <th>{t("Arrives")}</th>
                <th>{t("SLA")}</th>
                <th>{t("Extra driving")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {r.candidates.map((c) => (
                <Fragment key={c.driverId}>
                  <tr className={`${c.recommended ? "recommended" : ""}${c.tradeoffs.length ? " has-notes" : ""}`}>
                    <td>
                      {c.name ?? t("Driver")}
                      {c.recommended && (
                        <span className="ld-crumb-tag">
                          <CrumbMark /> {t("Recommended")}
                        </span>
                      )}
                    </td>
                    <td className="num">{clock(c.deliveredAt)}</td>
                    <td className={`num${c.marginMinutes < 0 ? " tone-danger" : ""}`}>{c.marginMinutes >= 0 ? t("+{n} min", { n: Math.round(c.marginMinutes) }) : t("{n} min late", { n: wholeMinutes(-c.marginMinutes) })}</td>
                    <td className="num">{t("{n} min", { n: wholeMinutes(c.addedDrivingMinutes) })}</td>
                    <td>
                      {mayApprove(c) && (
                        <button type="button" className={`${c.recommended ? "primary" : "ghost"} small-button`} disabled={act.busy} onClick={() => approve(c)}>
                          {buttonLabel(c, t("Assign"))}
                        </button>
                      )}
                    </td>
                  </tr>
                  {/* What it costs gets the table's full width, so the columns stay narrow. */}
                  {c.tradeoffs.length > 0 && (
                    <tr className={`ld-compare-notes${c.recommended ? " recommended" : ""}`}>
                      <td colSpan={5}>{c.tradeoffs.map(factorText).join(" · ")}</td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          {r.excluded.length > 0 && <NotOffered excluded={r.excluded} />}
        </div>
      )}
      {!best && r.excluded.length > 0 && <NotOffered excluded={r.excluded} />}
    </div>
  );
}
