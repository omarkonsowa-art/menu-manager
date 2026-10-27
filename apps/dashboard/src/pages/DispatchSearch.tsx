import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { get } from "../api";
import { t } from "../i18n";
import { useLoad } from "../ui";
import { clock, DRIVER_LABEL, type PanelActions } from "./DispatchPanel";
import { orderRef } from "./DispatchQueue";
import { CrumbMark, EXCLUDED_LABEL, margin, Route } from "./DispatchRecommend";
import type { DispatchDriver, DispatchTask, MapPoints } from "./dispatchModel";
import type { Candidate, PlanStop, Recommendation } from "./dispatchRecommend";
import { dropVerdict, localResults, mergeResults, SERVER_MIN, type Harm, type OrderHit, type SearchResult } from "./dispatchSearch";

const WHY_LABEL: Record<OrderHit["match"], string> = {
  order: "Order number",
  phone: "Customer's phone",
  name: "Customer",
  area: "Area",
  address: "Address",
};

/** Whether a key press is someone typing, which shortcuts leave alone. */
export const isTyping = (e: globalThis.KeyboardEvent) => e.target instanceof HTMLElement && (e.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName));

/**
 * The console's search (section 7), also on `/`: order number, customer phone, name, area or
 * address, and drivers. Order numbers and drivers answer at once; the rest comes from the server a
 * moment later. Choosing a result selects it, which focuses the map and opens its details.
 */
export function ConsoleSearch({ branchId, tasks, drivers, onPick }: { branchId: string; tasks: DispatchTask[]; drivers: DispatchDriver[]; onPick: (s: { kind: "order" | "driver"; id: string }) => void }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [remote, setRemote] = useState<{ q: string; hits: OrderHit[] } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useId();
  const q = query.trim();

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || isTyping(e)) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The server's half waits for a pause in typing.
  useEffect(() => {
    if (q.length < SERVER_MIN) return;
    let current = true;
    const id = setTimeout(() => {
      get<OrderHit[]>(`/dispatch/branches/${branchId}/search?q=${encodeURIComponent(q)}`)
        .then((hits) => current && setRemote({ q, hits }))
        .catch(() => current && setRemote({ q, hits: [] }));
    }, 200);
    return () => {
      current = false;
      clearTimeout(id);
    };
  }, [q, branchId]);

  const results = q ? mergeResults(localResults(q, tasks, drivers), remote?.q === q ? remote.hits : []) : [];
  const searching = q.length >= SERVER_MIN && remote?.q !== q;
  const pick = (r: SearchResult) => {
    onPick({ kind: r.kind, id: r.id });
    setQuery("");
    setOpen(false);
    input.current?.blur();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (results.length) setActive((i) => (i + (e.key === "ArrowDown" ? 1 : results.length - 1)) % results.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = results[active];
      if (r) pick(r);
    } else if (e.key === "Escape") {
      // Escape here is the search's own: it clears the text, then leaves the box, never the selection.
      e.stopPropagation();
      if (query) setQuery("");
      else input.current?.blur();
    }
  };

  return (
    <div className="ld-search">
      <input
        ref={input}
        type="search"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        placeholder={t("Search orders, customers, drivers")}
        aria-label={t("Search orders, customers, drivers")}
        role="combobox"
        aria-expanded={open && !!q}
        aria-controls={list}
        aria-activedescendant={open && results[active] ? `${list}-${active}` : undefined}
        autoComplete="off"
      />
      {!query && (
        <kbd className="ld-search-key" aria-hidden="true">
          /
        </kbd>
      )}
      {open && q && (
        // Pressing a result mustn't blur the box first, or the list closes under the pointer.
        <ul id={list} className="ld-search-results" role="listbox" onMouseDown={(e) => e.preventDefault()}>
          {results.map((r, i) => (
            <li key={`${r.kind}:${r.id}`} id={`${list}-${i}`} role="option" aria-selected={i === active} className={i === active ? "active" : undefined} onClick={() => pick(r)} onMouseEnter={() => setActive(i)}>
              {r.kind === "order" ? (
                <>
                  <strong>#{r.ref}</strong>
                  <span className="muted small">{[t(WHY_LABEL[r.why]), r.customerName, r.area].filter(Boolean).join(" · ")}</span>
                </>
              ) : (
                <>
                  <strong>{r.name}</strong>
                  <span className="muted small">
                    {t("Driver")} · {t(DRIVER_LABEL[r.status])}
                  </span>
                </>
              )}
            </li>
          ))}
          {!results.length && <li className="muted small ld-search-none">{searching ? t("Searching…") : t("Nothing matches “{q}”.", { q })}</li>}
        </ul>
      )}
    </div>
  );
}

/** What one harm costs, in words. */
function harmText(h: Harm, ref: string, best: string): string {
  switch (h.code) {
    case "late":
      return t("{order} would arrive {n} min past its SLA.", { order: ref, n: h.minutes });
    case "delays_others":
      return t("Their other orders would arrive up to {n} min later.", { n: h.minutes });
    case "slower":
      return t("{n} min later than with {driver}.", { n: h.minutes, driver: best });
    case "changes_locked_run":
      return t("It changes a run the driver already accepted.");
  }
}

/** The stops still ahead on a run, as a plan. */
const ahead = (run: MapPoints["runs"][number]): PlanStop[] => run.stops.filter((s) => !s.done).map((s) => (s.kind === "pickup" ? { kind: "pickup", branchId: s.id } : { kind: "dropoff", taskId: s.id }));

/**
 * An order dropped on a driver (section 7), before anything is sent: the driver's route now and with
 * the order, when the order arrives against its SLA, and what it costs. Crumb's own pick or as good
 * gets [Confirm]; worse gets "Not recommended", the harm, Crumb's driver as the alternative, and
 * [Assign anyway]; a driver Crumb rules out says why and offers only the alternative.
 */
export function DropPreview({ taskId, driverId, tasks, drivers, runs, act, onClose }: { taskId: string; driverId: string; tasks: DispatchTask[]; drivers: DispatchDriver[]; runs: MapPoints["runs"]; act: PanelActions; onClose: () => void }) {
  const rec = useLoad(() => get<Recommendation>(`/dispatch/tasks/${encodeURIComponent(taskId)}/recommendations`), [taskId]);
  const confirm = useRef<HTMLButtonElement>(null);
  const x = tasks.find((y) => y.task.id === taskId);
  const d = drivers.find((y) => y.driver.id === driverId);
  const ref = x ? orderRef(x) : `#${taskId.slice(-6)}`;
  const refOf = (id: string) => {
    const y = tasks.find((z) => z.task.id === id);
    return y ? orderRef(y) : `#${id.slice(-6)}`;
  };
  const verdict = rec.data && !rec.data.externalOnly ? dropVerdict(rec.data, driverId) : null;
  useEffect(() => confirm.current?.focus(), [verdict?.kind]);

  const may = (c: Candidate) => act.mayAssign && (!c.runId || act.mayBatch);
  const commit = (c: Candidate) => {
    if (c.runId) act.join(c.driverId, c.runId, taskId);
    else act.assign(c.driverId, [taskId]);
    onClose();
  };
  // The run the order would join, as it stands now; a new run has no "now".
  const runId = verdict && verdict.kind !== "excluded" ? verdict.candidate.runId : null;
  const run = runId ? runs.find((r) => r.id === runId) : undefined;
  const now = run ? ahead(run) : [];
  const alternative = verdict && verdict.kind !== "ok" && verdict.best && verdict.best.driverId !== driverId ? verdict.best : null;

  return (
    <aside className={`ld-drop${verdict?.kind === "not_recommended" || verdict?.kind === "excluded" ? " not-recommended" : ""}`} role="dialog" aria-label={t("Give {order} to {driver}?", { order: ref, driver: d?.name ?? t("Driver") })} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onClose())}>
      <header className="ld-drawer-head">
        <h2>{t("Give {order} to {driver}?", { order: ref, driver: d?.name ?? t("Driver") })}</h2>
      </header>
      {!rec.data ? (
        rec.error ? <p className="small tone-danger">{rec.error}</p> : <p className="muted small">{t("Crumb is checking the effect…")}</p>
      ) : !verdict ? (
        <p className="muted small">{t("This branch sends its orders to external couriers.")}</p>
      ) : verdict.kind === "excluded" ? (
        <p className="small">{t("{driver} can't take it: {reason}.", { driver: d?.name ?? t("Driver"), reason: t(EXCLUDED_LABEL[verdict.reason as keyof typeof EXCLUDED_LABEL] ?? "Off shift") })}</p>
      ) : (
        <>
          {verdict.kind === "not_recommended" && (
            <p className="small ld-verdict">
              <strong>⚠ {t("Not recommended.")}</strong>
            </p>
          )}
          {now.length > 0 && (
            <div className="ld-line">
              <span className="muted">{t("Route now")}</span>
              <Route stops={now} refOf={refOf} />
            </div>
          )}
          <div className="ld-line">
            <span className="muted">{verdict.candidate.runId ? t("With {order}", { order: ref }) : t("New run")}</span>
            <Route stops={verdict.candidate.stops} refOf={refOf} />
          </div>
          <div className="ld-line">
            <span className="muted">{t("{order} arrives", { order: ref })}</span>
            <span className={`num${verdict.candidate.marginMinutes < 0 ? " tone-danger" : ""}`}>
              {clock(verdict.candidate.deliveredAt)} · {margin(verdict.candidate.marginMinutes)}
            </span>
          </div>
          {verdict.harms.length ? (
            <ul className="plain-list small ld-harms">
              {verdict.harms.map((h) => (
                <li key={h.code}>{harmText(h, ref, verdict.best?.name ?? t("Crumb's driver"))}</li>
              ))}
            </ul>
          ) : (
            <p className="small">{now.length ? t("Every order on the run stays within its SLA.") : t("Within its SLA.")}</p>
          )}
        </>
      )}
      {alternative && (
        <div className="ld-crumb ld-drop-alternative">
          <p className="small">
            <CrumbMark /> {t("Crumb recommends {driver}: arrives {time} · {margin}.", { driver: alternative.name ?? t("Driver"), time: clock(alternative.deliveredAt), margin: margin(alternative.marginMinutes) })}
          </p>
          {may(alternative) && (
            <div className="row-end inline">
              <button type="button" className="primary small-button" disabled={act.busy} onClick={() => commit(alternative)}>
                {t("Give it to {driver}", { driver: alternative.name ?? t("Driver") })}
              </button>
            </div>
          )}
        </div>
      )}
      <div className="row-end inline">
        <button type="button" className="ghost small-button" onClick={onClose}>
          {t("Cancel")}
        </button>
        {verdict && verdict.kind !== "excluded" && may(verdict.candidate) && (
          <button ref={confirm} type="button" className={`${verdict.kind === "ok" ? "primary" : "ghost"} small-button`} disabled={act.busy} onClick={() => commit(verdict.candidate)}>
            {verdict.kind === "ok" ? t("Confirm") : t("Assign anyway")}
          </button>
        )}
      </div>
    </aside>
  );
}

const KEYS: [string, string][] = [
  ["/", "Search"],
  ["A", "Go to Approve for what's selected"],
  ["E", "Exceptions"],
  ["M", "Fit the map"],
  ["Esc", "Close or clear the selection"],
  ["?", "These shortcuts"],
];

/** The console's keyboard shortcuts, on `?`. */
export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  return (
    <aside className="ld-shortcuts" aria-label={t("Keyboard shortcuts")}>
      <header className="ld-drawer-head">
        <h2>{t("Keyboard shortcuts")}</h2>
        <span className="spacer" />
        <button type="button" className="ghost small-button" onClick={onClose}>
          {t("Close")}
        </button>
      </header>
      <dl>
        {KEYS.map(([key, what]) => (
          <div key={key} className="ld-line">
            <dt>
              <kbd>{key}</kbd>
            </dt>
            <dd>{t(what)}</dd>
          </div>
        ))}
      </dl>
      <p className="muted small">{t("Drag an order onto a driver on the map or in the drivers list to see the effect before assigning.")}</p>
    </aside>
  );
}
