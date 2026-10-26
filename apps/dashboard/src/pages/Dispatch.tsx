import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError, api, get } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { locale, nm, t, tn } from "../i18n";
import { Loading, Notice, money, useAction, useLoad } from "../ui";

/* ----- what the Dispatch API returns (apps/api/src/dispatch.ts openTasks and branchDrivers) ----- */

type Queue = "at_risk" | "ready_unassigned" | "preparing" | "assigned" | "on_route";
type SlaState = "healthy" | "warning" | "critical" | "late";
type Rescue = "predicted_late" | "sla_critical" | "ready_wait";

/** Mirrors PIN_MAX_ATTEMPTS in @crumb/dispatch: past it, only a dispatcher can finish the order. */
const PIN_MAX_ATTEMPTS = 5;

export interface DispatchTask {
  task: {
    id: string;
    deliveryState: string;
    kitchenState: string;
    predictedReadyAt: string | null;
    readyAt: string | null;
    codAmount: number;
    version: number;
    instructions: { floor?: string; apartment?: string; landmark?: string; callOnArrival?: boolean } | null;
    customerComingAt: string | null;
    /** Whether the order needs the customer's delivery PIN; staff never see the PIN itself. */
    pin: { needed: boolean; waived: boolean; verified: boolean; attempts: number } | null;
  };
  order: { id: string; externalRef: string | null; total: number; placedAt: string };
  sla: { state: SlaState; remainingMinutes: number } | null;
  predictedDeliveryAt: string;
  readyWaitMinutes: number | null;
  rescue: Rescue | null;
  queue: Queue;
}

/** A drop-off point a customer moved too far to apply by itself (apps/api/src/dispatch-track.ts). */
interface LocationUpdate {
  id: number;
  deliveryTaskId: string;
  metersMoved: number | null;
  createdAt: string;
}

/** A customer's answer on the tracking page (apps/api/src/dispatch-feedback.ts). */
interface Feedback {
  deliveryTaskId: string;
  orderId: string;
  orderRef: string | null;
  rating: "great" | "okay" | "not_good";
  reasons: string[];
  comment: string | null;
  createdAt: string;
}

const REASON_LABEL: Record<string, string> = {
  food: "Food",
  delivery: "Delivery",
  packaging: "Packaging",
  missing_item: "Missing item",
  service: "Service",
  other: "Other",
  food_quality: "Food quality",
  temperature: "Temperature",
  wrong_item: "Wrong item",
  late_delivery: "Late delivery",
  driver: "Driver",
  payment: "Payment",
};

type DriverStatus = "available" | "reserved" | "at_pickup" | "on_run" | "on_break" | "unavailable" | "gps_stale";

export interface DispatchDriver {
  driver: { id: string; homeBranchId: string; capacityUnits: number };
  name: string;
  phone: string | null;
  status: DriverStatus;
  shift: { id: string; state: "on_shift" | "on_break"; branchId: string } | null;
  run: { id: string; state: string } | null;
}

/** The console's lanes, most urgent first (PRD section 14). */
const QUEUES: { key: Queue; label: string }[] = [
  { key: "at_risk", label: "At risk" },
  { key: "ready_unassigned", label: "Ready, no driver" },
  { key: "preparing", label: "In the kitchen" },
  { key: "assigned", label: "Assigned" },
  { key: "on_route", label: "On the road" },
];

const SLA_LABEL: Record<SlaState, string> = { healthy: "On time", warning: "Warning", critical: "Critical", late: "Late" };
const SLA_PILL: Record<SlaState, string> = { healthy: "pill ok", warning: "pill warn", critical: "pill danger", late: "pill danger" };
const RESCUE_LABEL: Record<Rescue, string> = {
  predicted_late: "Predicted to arrive late",
  sla_critical: "Close to its delivery time",
  ready_wait: "Ready food is waiting",
};
const KITCHEN_LABEL: Record<string, string> = { queued: "Queued", preparing: "Preparing", ready: "Ready", handed_off: "Handed to driver", cancelled: "Cancelled" };
const DELIVERY_LABEL: Record<string, string> = { planning: "Not assigned", assigned: "Assigned", at_pickup: "Driver at the branch", picked_up: "Picked up", at_customer: "At the customer" };
const DRIVER_LABEL: Record<DriverStatus, string> = {
  available: "Available",
  reserved: "Reserved",
  at_pickup: "At pickup",
  on_run: "On a run",
  on_break: "On break",
  unavailable: "Off shift",
  gps_stale: "No recent location",
};

/** How often the console reloads while it has no live connection (support view, or live updates not set up). */
const REFRESH_MS = 15_000;
/** Keep-alive on the live socket; the topic answers "ping" with "pong". */
const PING_MS = 30_000;

/**
 * The branch's live updates (apps/dispatch-live through GET /dispatch/branches/:id/live). Calls
 * onChange after each change at the branch, and on "reset" when missed updates are gone. Reconnects
 * with ?since=<last seq> so nothing is missed, backing off up to a minute. Returns whether it's connected.
 */
function useLive(branchId: string, onChange: () => void): boolean {
  const [open, setOpen] = useState(false);
  const changed = useRef(onChange);
  changed.current = onChange;
  useEffect(() => {
    let ws: WebSocket | null = null;
    let seq: number | null = null;
    let tries = 0;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let ping: ReturnType<typeof setInterval> | undefined;
    const connect = () => {
      const url = new URL(`/api/dispatch/branches/${encodeURIComponent(branchId)}/live`, window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      if (seq !== null) url.searchParams.set("since", String(seq));
      ws = new WebSocket(url);
      // A socket from before a cleanup (another branch, or React's double effect in development) closes late; it changes nothing.
      ws.onopen = () => {
        if (stopped) return;
        tries = 0;
        setOpen(true);
        ping = setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send("ping"), PING_MS);
      };
      ws.onmessage = (e) => {
        if (stopped || e.data === "pong") return;
        let m: { type?: string; seq?: number };
        try {
          m = JSON.parse(String(e.data));
        } catch {
          return;
        }
        if (typeof m.seq === "number") seq = m.seq;
        if (m.type === "changed" || m.type === "reset") changed.current();
      };
      ws.onclose = () => {
        if (stopped) return;
        clearInterval(ping);
        setOpen(false);
        retry = setTimeout(connect, Math.min(60_000, 1000 * 2 ** tries++));
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      clearInterval(ping);
      ws?.close();
      setOpen(false);
    };
  }, [branchId]);
  return open;
}

const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) : "—");

/** On shift with no run. A driver whose location has gone quiet can still take orders; the dispatcher can see the warning. */
const free = (d: DispatchDriver) => d.status === "available" || (d.status === "gps_stale" && d.shift?.state === "on_shift" && !d.run);

/** The protected-driver warning from the server ("This would leave the driver's home branch with 0 of its 1 protected driver"). */
const isProtection = (e: unknown) => e instanceof ApiError && e.status === 409 && e.message.startsWith("This would leave the driver's home branch");

/**
 * Dispatcher Console for one branch: the live queue of delivery orders, grouped by what needs doing,
 * and the drivers who can take them. Pick orders, then a driver, to assign and lock a run.
 * Shown only when the organization has Crumb Dispatch (the API answers 404 otherwise).
 */
/** What the customer added on the tracking page, in one line. */
function instructionsLine(x: DispatchTask): string {
  const i = x.task.instructions;
  if (!i) return "";
  const parts = [i.floor && t("Floor {v}", { v: i.floor }), i.apartment && t("Apt {v}", { v: i.apartment }), i.landmark, i.callOnArrival && t("Call on arrival")].filter(Boolean);
  return parts.join(" · ");
}

const distance = (m: number) => (m < 1000 ? t("{n} m", { n: Math.round(m / 10) * 10 }) : t("{n} km", { n: Math.round(m / 100) / 10 }));

export function Dispatch() {
  const { branchId = "" } = useParams();
  const { branches } = useOrg();
  const { can } = useSession();
  const branch = branches.find((b) => b.id === branchId);
  const { data, error, reload } = useLoad(async () => {
    const [tasks, drivers, moves, feedback] = await Promise.all([
      get<DispatchTask[]>(`/dispatch/branches/${branchId}/tasks`),
      get<DispatchDriver[]>(`/dispatch/branches/${branchId}/drivers`),
      get<LocationUpdate[]>(`/dispatch/branches/${branchId}/location-updates`),
      get<Feedback[]>(`/dispatch/branches/${branchId}/feedback`),
    ]);
    return { tasks, drivers, moves, feedback, at: new Date() };
  }, [branchId]);
  const [picked, setPicked] = useState<string[]>([]);
  const [blocked, setBlocked] = useState<{ driverId: string; taskIds: string[] } | null>(null);
  const [reason, setReason] = useState("");
  const [skipPin, setSkipPin] = useState<{ taskId: string; reason: string } | null>(null);
  const action = useAction();
  const mayAssign = can("dispatch.assign");
  const mayBatch = can("dispatch.batch");

  const live = useLive(branchId, () => void reload());
  useEffect(() => {
    if (live) return;
    const id = setInterval(() => void reload(), REFRESH_MS);
    return () => clearInterval(id);
  }, [reload, live]);
  useEffect(() => {
    setPicked([]);
    setBlocked(null);
  }, [branchId]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;

  const assignable = (x: DispatchTask) => x.task.deliveryState === "planning";
  const togglePick = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : mayBatch ? [...p, id] : [id]));
  const after = async () => {
    setPicked([]);
    setBlocked(null);
    setReason("");
    await reload();
  };

  /** Plans the run and locks it straight away: the dispatcher picked the driver, so it's a commitment. */
  const assign = async (driverId: string, taskIds: string[], override?: string) => {
    setBlocked(null);
    let protectedDriver = false;
    const done = await action.run(async () => {
      try {
        const { id } = await api<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds, ...(override ? { override: true, reason: override } : {}) });
        await api("POST", `/dispatch/runs/${id}/actions`, { action: "LOCK", version: 1 });
        return true;
      } catch (e) {
        protectedDriver = isProtection(e);
        throw e;
      }
    });
    if (protectedDriver) setBlocked({ driverId, taskIds });
    if (done) await after();
    else await reload();
  };
  const kitchen = (x: DispatchTask, act: "START_PREPARATION" | "MARK_READY") => action.run(() => api("POST", `/dispatch/tasks/${x.task.id}/kitchen`, { action: act, version: x.task.version })).then(reload);
  const pinAction = (taskId: string, act: "REQUIRE" | "WAIVE", why?: string) =>
    action.run(() => api("POST", `/dispatch/tasks/${taskId}/pin`, { action: act, ...(why ? { reason: why } : {}) })).then(() => {
      setSkipPin(null);
      return reload();
    });
  const decideMove = (m: LocationUpdate, act: "APPROVE" | "REJECT") => action.run(() => api("POST", `/dispatch/location-updates/${m.id}/actions`, { action: act })).then(reload);
  const startShift = (d: DispatchDriver) => action.run(() => api("POST", `/dispatch/drivers/${d.driver.id}/shifts`, { branchId })).then(reload);
  const shiftAction = (d: DispatchDriver, act: "START_BREAK" | "END_BREAK" | "END_SHIFT") => action.run(() => api("POST", `/dispatch/shifts/${d.shift!.id}/actions`, { action: act })).then(reload);

  const pickedTasks = data.tasks.filter((x) => picked.includes(x.task.id));
  const blockedDriver = blocked && data.drivers.find((d) => d.driver.id === blocked.driverId);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Dispatch")}</h1>
          <p className="muted">
            {t("Delivery orders at {branch} and the drivers who can take them. Updated {time}.", { branch: nm(branch), time: clock(data.at.toISOString()) })}
            <span className={live ? "pill ok" : "pill"} title={live ? t("Changes show here as they happen.") : t("Reloads every 15 seconds.")}>
              {live ? t("Live") : t("Not live")}
            </span>
          </p>
        </div>
        <div className="row-end inline">
          {can("dispatch.drivers.manage") && (
            <Link className="button ghost" to="drivers">
              {t("Manage drivers")}
            </Link>
          )}
          <button className="ghost" onClick={() => void reload()}>
            {t("Refresh")}
          </button>
        </div>
      </div>
      {action.error && !blocked && <Notice kind="error">{action.error}</Notice>}
      {blocked && (
        <div className="notice notice-warning stack" role="alert">
          <span>{t("Lending {driver} would leave their home branch with fewer drivers than it keeps in reserve.", { driver: blockedDriver?.name ?? t("this driver") })}</span>
          {can("dispatch.warning.override") ? (
            <form
              className="row-end inline"
              onSubmit={(e) => {
                e.preventDefault();
                void assign(blocked.driverId, blocked.taskIds, reason.trim());
              }}
            >
              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("Why it's needed")} aria-label={t("Why it's needed")} required />
              <button className="primary" disabled={action.busy || !reason.trim()}>
                {t("Assign anyway")}
              </button>
              <button type="button" className="ghost" onClick={() => setBlocked(null)}>
                {t("Cancel")}
              </button>
            </form>
          ) : (
            <span className="muted">{t("A dispatch supervisor can override this with a reason.")}</span>
          )}
        </div>
      )}

      <div className="dispatch">
        <section className="dispatch-queues" aria-label={t("Orders")}>
          {QUEUES.map((q) => {
            const rows = data.tasks.filter((x) => x.queue === q.key);
            return (
              <div key={q.key} className={`card dispatch-lane lane-${q.key}`}>
                <h2>
                  {t(q.label)} <span className="pill">{rows.length}</span>
                </h2>
                {!rows.length && <p className="muted small">{t("Nothing here.")}</p>}
                {rows.map((x) => (
                  <article key={x.task.id} className={`dispatch-order${picked.includes(x.task.id) ? " picked" : ""}`}>
                    <div className="dispatch-order-head">
                      {mayAssign && assignable(x) && (
                        <label className="check">
                          <input type="checkbox" checked={picked.includes(x.task.id)} onChange={() => togglePick(x.task.id)} aria-label={t("Pick order {ref}", { ref: x.order.externalRef ?? "" })} />
                        </label>
                      )}
                      <strong>#{x.order.externalRef ?? x.order.id.slice(-6)}</strong>
                      {x.sla && (
                        <span className={SLA_PILL[x.sla.state]} title={t("Minutes left to the delivery time")}>
                          {t(SLA_LABEL[x.sla.state])} · {x.sla.remainingMinutes >= 0 ? t("{n} min left", { n: x.sla.remainingMinutes }) : t("{n} min over", { n: -x.sla.remainingMinutes })}
                        </span>
                      )}
                    </div>
                    <p className="muted small">
                      {t("Placed {time}", { time: clock(x.order.placedAt) })} · {t(KITCHEN_LABEL[x.task.kitchenState] ?? x.task.kitchenState)} · {t(DELIVERY_LABEL[x.task.deliveryState] ?? x.task.deliveryState)}
                    </p>
                    <p className="small">
                      {t("Ready {time}", { time: clock(x.task.readyAt ?? x.task.predictedReadyAt) })} · {t("Arrives about {time}", { time: clock(x.predictedDeliveryAt) })}
                      {x.task.codAmount > 0 && <> · {t("Collect {amount}", { amount: money(x.task.codAmount) })}</>}
                    </p>
                    {instructionsLine(x) && <p className="small">{instructionsLine(x)}</p>}
                    {x.task.customerComingAt && <p className="small"><span className="pill ok">{t("Customer is coming")}</span></p>}
                    {x.task.pin?.needed && (
                      <p className="small">
                        <span className={x.task.pin.attempts >= PIN_MAX_ATTEMPTS ? "pill danger" : "pill"}>{x.task.pin.attempts >= PIN_MAX_ATTEMPTS ? t("Too many wrong PINs") : t("Delivery PIN needed")}</span>
                      </p>
                    )}
                    {x.task.pin?.waived && <p className="small"><span className="pill">{t("PIN skipped")}</span></p>}
                    {mayAssign && skipPin?.taskId === x.task.id ? (
                      <form
                        className="row-end inline"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void pinAction(x.task.id, "WAIVE", skipPin.reason.trim());
                        }}
                      >
                        <input value={skipPin.reason} onChange={(e) => setSkipPin({ taskId: x.task.id, reason: e.target.value })} placeholder={t("Why skip the PIN")} aria-label={t("Why skip the PIN")} required />
                        <button className="primary small-button" disabled={action.busy || !skipPin.reason.trim()}>
                          {t("Skip PIN")}
                        </button>
                        <button type="button" className="ghost small-button" onClick={() => setSkipPin(null)}>
                          {t("Cancel")}
                        </button>
                      </form>
                    ) : mayAssign ? (
                      <div className="row-end inline">
                        {x.task.pin?.needed ? (
                          <button className="ghost small-button" disabled={action.busy} onClick={() => setSkipPin({ taskId: x.task.id, reason: "" })}>
                            {t("Skip PIN")}
                          </button>
                        ) : (
                          <button className="ghost small-button" disabled={action.busy} onClick={() => void pinAction(x.task.id, "REQUIRE")}>
                            {t("Ask for a PIN")}
                          </button>
                        )}
                      </div>
                    ) : null}
                    {data.moves
                      .filter((m) => m.deliveryTaskId === x.task.id)
                      .map((m) => (
                        <div key={m.id} className="dispatch-rescue small stack">
                          <span>{m.metersMoved != null ? t("The customer moved the drop-off point {distance} away.", { distance: distance(m.metersMoved) }) : t("The customer sent a new drop-off point.")}</span>
                          {mayAssign && (
                            <div className="row-end inline">
                              <button className="primary small-button" disabled={action.busy} onClick={() => void decideMove(m, "APPROVE")}>
                                {t("Use new point")}
                              </button>
                              <button className="ghost small-button" disabled={action.busy} onClick={() => void decideMove(m, "REJECT")}>
                                {t("Keep the old one")}
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    {x.rescue && <p className="dispatch-rescue small">{t(RESCUE_LABEL[x.rescue])}{x.rescue === "ready_wait" && x.readyWaitMinutes != null ? ` · ${tn(x.readyWaitMinutes, "{n} minute", "{n} minutes")}` : ""}</p>}
                    {mayAssign && (x.task.kitchenState === "queued" || x.task.kitchenState === "preparing") && (
                      <div className="row-end inline">
                        {x.task.kitchenState === "queued" && (
                          <button className="ghost small-button" disabled={action.busy} onClick={() => void kitchen(x, "START_PREPARATION")}>
                            {t("Start preparing")}
                          </button>
                        )}
                        <button className="ghost small-button" disabled={action.busy} onClick={() => void kitchen(x, "MARK_READY")}>
                          {t("Mark ready")}
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            );
          })}
        </section>

        <aside className="card dispatch-drivers" aria-label={t("Drivers")}>
          <h2>
            {t("Drivers")} <span className="pill">{data.drivers.length}</span>
          </h2>
          {pickedTasks.length > 0 ? (
            <p className="small">{tn(pickedTasks.length, "{n} order picked. Choose a driver.", "{n} orders picked. Choose a driver.")}</p>
          ) : (
            mayAssign && <p className="muted small">{mayBatch ? t("Pick one or two orders, then a driver.") : t("Pick an order, then a driver.")}</p>
          )}
          {!data.drivers.length && (
            <p className="muted small">
              {t("No drivers work at this branch yet.")} {can("dispatch.drivers.manage") && <Link to="drivers">{t("Add a driver")}</Link>}
            </p>
          )}
          <ul className="plain-list">
            {data.drivers.map((d) => (
              <li key={d.driver.id} className="dispatch-driver">
                <div>
                  <strong>{d.name}</strong>
                  <span className={d.status === "available" ? "pill ok" : d.status === "gps_stale" ? "pill warn" : "pill"}>{t(DRIVER_LABEL[d.status])}</span>
                  {d.driver.homeBranchId !== branchId && <span className="muted small block">{t("From another branch")}</span>}
                </div>
                {mayAssign && (
                  <div className="row-end inline">
                    {pickedTasks.length > 0 && free(d) && (
                      <button className="primary small-button" disabled={action.busy} onClick={() => void assign(d.driver.id, picked)}>
                        {tn(pickedTasks.length, "Assign {n} order", "Assign {n} orders")}
                      </button>
                    )}
                    {!d.shift && (
                      <button className="ghost small-button" disabled={action.busy} onClick={() => void startShift(d)}>
                        {t("Start shift")}
                      </button>
                    )}
                    {d.shift?.state === "on_shift" && !d.run && (
                      <button className="ghost small-button" disabled={action.busy} onClick={() => void shiftAction(d, "START_BREAK")}>
                        {t("Break")}
                      </button>
                    )}
                    {d.shift?.state === "on_break" && (
                      <button className="ghost small-button" disabled={action.busy} onClick={() => void shiftAction(d, "END_BREAK")}>
                        {t("Back from break")}
                      </button>
                    )}
                    {d.shift && !d.run && (
                      <button className="ghost small-button" disabled={action.busy} onClick={() => void shiftAction(d, "END_SHIFT")}>
                        {t("End shift")}
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {data.feedback.some((f) => f.rating !== "great") && (
            <>
              <h2>{t("Customer feedback")}</h2>
              <p className="muted small">{t("From the last day. Crumb Care will take these over.")}</p>
              <ul className="plain-list">
                {data.feedback
                  .filter((f) => f.rating !== "great")
                  .map((f) => (
                    <li key={f.deliveryTaskId} className="small">
                      <strong>#{f.orderRef ?? f.orderId.slice(-6)}</strong>
                      <span className={f.rating === "not_good" ? "pill danger" : "pill warn"}>{t(f.rating === "not_good" ? "Not good" : "Okay")}</span>
                      <span className="muted"> · {clock(f.createdAt)}</span>
                      {f.reasons.length > 0 && <span className="block">{f.reasons.map((r) => t(REASON_LABEL[r] ?? r)).join(" · ")}</span>}
                      {f.comment && <span className="block muted">“{f.comment}”</span>}
                    </li>
                  ))}
              </ul>
            </>
          )}
        </aside>
      </div>
    </>
  );
}
