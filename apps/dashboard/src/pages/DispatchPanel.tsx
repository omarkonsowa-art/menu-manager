import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { locale, t, tn } from "../i18n";
import { money } from "../ui";
import { orderRef, slaText } from "./DispatchQueue";
import { isFree, readyInMinutes, SETUP_STEPS, type BranchSetup, type DispatchDriver, type DispatchException, type DispatchTask, type DriverStatus, type MapPoints, type Rescue, type Selection } from "./dispatchModel";
import { RunPanel } from "./DispatchRun";
import { ExceptionRow } from "./DispatchExceptions";
import { exceptionsFor, lateBy } from "./dispatchExceptions";
import { CrumbMark, CrumbRecommends } from "./DispatchRecommend";
import type { BatchProposal } from "./dispatchRecommend";
import { dropOn } from "./dispatchSearch";
import { TrackingLink } from "./DispatchTrackingLink";

/** Mirrors PIN_MAX_ATTEMPTS in @crumb/dispatch: past it, only a dispatcher can finish the order. */
const PIN_MAX_ATTEMPTS = 5;

/** A drop-off point a customer moved too far to apply by itself (apps/api/src/dispatch-track.ts). */
export interface LocationUpdate {
  id: number;
  deliveryTaskId: string;
  metersMoved: number | null;
  createdAt: string;
}

/** A customer's answer on the tracking page (apps/api/src/dispatch-feedback.ts). */
export interface Feedback {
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

const RESCUE_LABEL: Record<Rescue, string> = {
  predicted_late: "Predicted to arrive late",
  sla_critical: "Close to its delivery time",
  ready_wait: "Ready food is waiting",
};
const KITCHEN_LABEL: Record<string, string> = { queued: "Queued", preparing: "Preparing", ready: "Ready", handed_off: "Handed to driver", cancelled: "Cancelled" };
const DELIVERY_LABEL: Record<string, string> = { planning: "Not assigned", assigned: "Assigned", at_pickup: "Driver at the branch", picked_up: "Picked up", at_customer: "At the customer" };
const RUN_STATE_LABEL: Record<MapPoints["runs"][number]["state"], string> = { draft: "Planned, not sent yet", locked: "Given to the driver", active: "Under way" };
export const DRIVER_LABEL: Record<DriverStatus, string> = {
  available: "Available",
  reserved: "Reserved",
  at_pickup: "At pickup",
  on_run: "On run",
  on_break: "On break",
  unavailable: "Off shift",
  gps_stale: "No recent location",
};
const VEHICLE_LABEL: Record<string, string> = { motorbike: "Motorbike", car: "Car", bicycle: "Bicycle", on_foot: "On foot" };
export const CATEGORY_LABEL: Record<string, string> = {
  gps_lost: "Driver location lost",
  driver_breakdown: "Driver breakdown",
  customer_unreachable: "Customer unreachable",
  wrong_address: "Wrong address",
  order_damaged: "Order damaged",
  payment_failure: "Payment problem",
  external_courier_rejected: "Courier rejected the order",
  kitchen_delay: "Kitchen delay",
  sla_risk: "Delivery time at risk",
  capacity_problem: "Not enough drivers",
  cancelled_after_pickup: "Cancelled after pickup",
  offline_conflict: "Offline step clashed",
};
export const SEVERITY_LABEL: Record<DispatchException["severity"], string> = { information: "Information", warning: "Warning", action_required: "Action needed", critical: "Critical" };

export const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) : "—");
export const minutesAgo = (iso: string, now: Date) => Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
const distance = (m: number) => (m < 1000 ? t("{n} m", { n: Math.round(m / 10) * 10 }) : t("{n} km", { n: Math.round(m / 100) / 10 }));

/** What the customer added on the tracking page, in one line. */
function instructionsLine(x: DispatchTask): string {
  const i = x.task.instructions;
  if (!i) return "";
  const parts = [i.floor && t("Floor {v}", { v: i.floor }), i.apartment && t("Apt {v}", { v: i.apartment }), i.landmark, i.callOnArrival && t("Call on arrival")].filter(Boolean);
  return parts.join(" · ");
}

/** The page's actions; each reloads the console when done. */
export interface PanelActions {
  busy: boolean;
  /** The driver an assignment is waiting on, whose button reads "Assigning…". */
  assigning: string | null;
  mayAssign: boolean;
  /** Building batches: more than one order on a run, or adding to a driver's run. */
  mayBatch: boolean;
  assign: (driverId: string, taskIds: string[]) => void;
  /** Adds the order to the driver's run, in the stop order Crumb planned. */
  join: (driverId: string, runId: string, taskId: string) => void;
  /** Saves a new order of the run's stops (every stop id). */
  reorder: (runId: string, stopIds: string[], version: number) => void;
  /** Takes an order off its run, back to the queue; a locked run needs a reason. */
  unassign: (runId: string, taskId: string, reason?: string) => void;
  /** Acknowledges an exception, or resolves it saying how. */
  exception: (e: DispatchException, action: "ACKNOWLEDGE" | "RESOLVE", resolve?: { resolution: string; note?: string }) => void;
  kitchen: (x: DispatchTask, act: "START_PREPARATION" | "MARK_READY") => void;
  pin: (taskId: string, act: "REQUIRE" | "WAIVE", why?: string) => void;
  decideMove: (m: LocationUpdate, act: "APPROVE" | "REJECT") => void;
  startShift: (d: DispatchDriver) => void;
  shiftAction: (d: DispatchDriver, act: "START_BREAK" | "END_BREAK" | "END_SHIFT") => void;
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="ld-block">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function Line({ label, children, tone }: { label: string; children: ReactNode; tone?: "warn" | "danger" }) {
  return (
    <div className={`ld-line${tone ? ` tone-${tone}` : ""}`}>
      <span className="muted">{label}</span>
      <span>{children}</span>
    </div>
  );
}

/** Free drivers to hand the orders to, each with one button. */
function DriverChoice({ drivers, taskIds, branchId, act }: { drivers: DispatchDriver[]; taskIds: string[]; branchId: string; act: PanelActions }) {
  const free = drivers.filter(isFree);
  if (!free.length) return <p className="muted small">{t("No driver is free right now.")}</p>;
  return (
    <ul className="plain-list ld-choices">
      {free.map((d) => (
        <li key={d.driver.id}>
          <span>
            {d.name}
            {d.status === "gps_stale" && <span className="pill warn">{t(DRIVER_LABEL.gps_stale)}</span>}
            {d.driver.homeBranchId !== branchId && <span className="muted small block">{t("From another branch")}</span>}
          </span>
          <button className="primary small-button" disabled={act.busy} onClick={() => act.assign(d.driver.id, taskIds)}>
            {act.assigning === d.driver.id ? t("Assigning…") : tn(taskIds.length, "Assign {n} order", "Assign {n} orders")}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The selection's own open exceptions, each with its next step, Acknowledge and Resolve. */
function ContextExceptions({ list, subject, now, act, onSelect }: { list: DispatchException[]; subject: (e: DispatchException) => string | null; now: Date; act: PanelActions; onSelect: (s: Selection) => void }) {
  if (!list.length) return null;
  return (
    <Block title={t("Exceptions")}>
      <ul className="plain-list ld-exception-list">
        {list.map((e) => (
          <ExceptionRow key={e.id} e={e} subject={subject(e)} now={now} act={act} onStep={onSelect} />
        ))}
      </ul>
    </Block>
  );
}

/**
 * Rescue mode (section 9) for an order in danger: when it should arrive against its target, why
 * Crumb flagged it, and what can be done. A waiting order gets Crumb's driver options below; one
 * on a run that hasn't left can come off it and go back to the queue to be planned again.
 */
function Rescue({ x, run, driverName, act }: { x: DispatchTask; run: MapPoints["runs"][number] | undefined; driverName: string; act: PanelActions }) {
  const [why, setWhy] = useState<string | null>(null);
  const late = lateBy(x);
  const offable = run && act.mayAssign && (x.task.deliveryState === "assigned" || x.task.deliveryState === "at_pickup");
  const locked = run?.state !== "draft";
  return (
    <section className="ld-block ld-rescue-block">
      <h3>{t("Rescue")}</h3>
      <p className="ld-rescue">
        {t(RESCUE_LABEL[x.rescue!])}
        {x.rescue === "ready_wait" && x.readyWaitMinutes != null ? ` · ${tn(x.readyWaitMinutes, "{n} minute", "{n} minutes")}` : ""}
      </p>
      <Line label={t("Arrives about")} tone={late != null && late > 0 ? "danger" : undefined}>
        {clock(x.predictedDeliveryAt)}
        {late != null && late > 0 ? ` · ${t("{n} min late", { n: late })}` : ""}
      </Line>
      {x.task.slaTargetAt && <Line label={t("SLA target")}>{clock(x.task.slaTargetAt)}</Line>}
      {x.task.deliveryState === "planning" ? (
        <p className="small muted">{t("Crumb's options for a driver are below.")}</p>
      ) : x.task.deliveryState === "picked_up" || x.task.deliveryState === "at_customer" ? (
        <p className="small muted">{t("It's with {driver}. Call them and the customer about the new time.", { driver: driverName })}</p>
      ) : offable && why === null ? (
        <div className="stack small">
          <span>{t("Taking it off {driver}'s run puts it back in the queue, where Crumb plans it again.", { driver: driverName })}</span>
          <div className="row-end inline">
            <button type="button" className="ghost small-button" disabled={act.busy} onClick={() => (locked ? setWhy("") : act.unassign(run.id, x.task.id))}>
              {t("Take off the run")}
            </button>
          </div>
        </div>
      ) : offable ? (
        <form
          className="row-end inline"
          onSubmit={(e) => {
            e.preventDefault();
            act.unassign(run.id, x.task.id, why!.trim());
            setWhy(null);
          }}
        >
          <input value={why ?? ""} onChange={(e) => setWhy(e.target.value)} placeholder={t("Why it's coming off")} aria-label={t("Why it's coming off")} required />
          <button className="primary small-button" disabled={act.busy || !why?.trim()}>
            {t("Take off the run")}
          </button>
          <button type="button" className="ghost small-button" onClick={() => setWhy(null)}>
            {t("Cancel")}
          </button>
        </form>
      ) : null}
    </section>
  );
}

function OrderPanel({ x, tasks, drivers, moves, pair, run, exceptions, stamp, picked, branchId, now, act, onSelect }: { x: DispatchTask; tasks: DispatchTask[]; drivers: DispatchDriver[]; moves: LocationUpdate[]; pair: BatchProposal | undefined; run: MapPoints["runs"][number] | undefined; exceptions: DispatchException[]; stamp: number; picked: string[]; branchId: string; now: Date; act: PanelActions; onSelect: (s: Selection) => void }) {
  const [skipWhy, setSkipWhy] = useState<string | null>(null);
  const runDriver = run ? (drivers.find((d) => d.driver.id === run.driverId)?.name ?? t("the driver")) : t("the driver");
  const readyIn = readyInMinutes(x, now);
  const tone = x.sla?.state === "warning" ? "warn" : x.sla?.state === "critical" || x.sla?.state === "late" ? "danger" : undefined;
  // Assigning from an order that's picked with others hands over the whole batch.
  const taskIds = picked.includes(x.task.id) ? picked : [x.task.id];
  const instructions = instructionsLine(x);

  return (
    <>
      <header className="ld-panel-head">
        <h2>{t("Order {ref}", { ref: orderRef(x) })}</h2>
        <span className="muted small">{t("Placed {time}", { time: clock(x.order.placedAt) })} · {money(x.order.total)}</span>
      </header>
      {x.rescue && <Rescue x={x} run={run} driverName={runDriver} act={act} />}
      <ContextExceptions list={exceptionsFor({ kind: "order", id: x.task.id }, exceptions)} subject={() => null} now={now} act={act} onSelect={onSelect} />

      <Block title={t("Kitchen")}>
        <Line label={t("State")}>{t(KITCHEN_LABEL[x.task.kitchenState] ?? x.task.kitchenState)}</Line>
        {x.task.readyAt ? <Line label={t("Ready since")}>{clock(x.task.readyAt)}</Line> : readyIn != null && <Line label={t("Predicted ready")}>{t("{n} min", { n: readyIn })}</Line>}
        {act.mayAssign && (x.task.kitchenState === "queued" || x.task.kitchenState === "preparing") && (
          <div className="row-end inline">
            {x.task.kitchenState === "queued" && (
              <button className="ghost small-button" disabled={act.busy} onClick={() => act.kitchen(x, "START_PREPARATION")}>
                {t("Start preparing")}
              </button>
            )}
            <button className="ghost small-button" disabled={act.busy} onClick={() => act.kitchen(x, "MARK_READY")}>
              {t("Mark ready")}
            </button>
          </div>
        )}
      </Block>

      <Block title={t("Delivery")}>
        <Line label={t("State")}>{t(DELIVERY_LABEL[x.task.deliveryState] ?? x.task.deliveryState)}</Line>
        {x.sla && (
          <Line label={t("SLA remaining")} tone={tone}>
            {slaText(x.sla)}
          </Line>
        )}
        <Line label={t("Arrives about")}>{clock(x.predictedDeliveryAt)}</Line>
        <Line label={t("Capacity")}>{tn(x.task.capacityUnits ?? 1, "{n} unit", "{n} units")}</Line>
        <Line label={t("Cash on delivery")}>{x.task.codAmount > 0 ? money(x.task.codAmount) : t("Paid")}</Line>
        {instructions && <Line label={t("From the customer")}>{instructions}</Line>}
        {x.task.customerComingAt && <p className="small"><span className="pill ok">{t("Customer is coming")}</span></p>}
        {run && (
          <Line label={t("Run")}>
            <button type="button" className="link" onClick={() => onSelect({ kind: "run", id: run.id })}>
              {t("{driver}'s run", { driver: drivers.find((d) => d.driver.id === run.driverId)?.name ?? t("Driver") })}
            </button>
          </Line>
        )}
      </Block>

      {/* One order: Crumb's plan, with the plain driver list as the fallback. Several picked: the dispatcher's own batch. */}
      {x.task.deliveryState === "planning" && x.queue !== "scheduled" && taskIds.length === 1 && (
        <section className="ld-block ld-crumb">
          <h3>
            <CrumbMark /> {t("Crumb recommends")}
          </h3>
          <CrumbRecommends
            taskId={x.task.id}
            stamp={stamp}
            pair={pair}
            refOf={(id) => {
              const o = tasks.find((y) => y.task.id === id);
              return o ? orderRef(o) : `#${id.slice(-6)}`;
            }}
            act={act}
            fallback={act.mayAssign && <DriverChoice drivers={drivers} taskIds={taskIds} branchId={branchId} act={act} />}
          />
        </section>
      )}

      {moves.map((m) => (
        <div key={m.id} className="ld-block ld-attention small stack">
          <span>{m.metersMoved != null ? t("The customer moved the drop-off point {distance} away.", { distance: distance(m.metersMoved) }) : t("The customer sent a new drop-off point.")}</span>
          {act.mayAssign && (
            <div className="row-end inline">
              <button className="primary small-button" disabled={act.busy} onClick={() => act.decideMove(m, "APPROVE")}>
                {t("Use new point")}
              </button>
              <button className="ghost small-button" disabled={act.busy} onClick={() => act.decideMove(m, "REJECT")}>
                {t("Keep the old one")}
              </button>
            </div>
          )}
        </div>
      ))}

      <Block title={t("Delivery PIN")}>
        {x.task.pin?.needed ? (
          <p className="small">
            <span className={x.task.pin.attempts >= PIN_MAX_ATTEMPTS ? "pill danger" : "pill"}>{x.task.pin.attempts >= PIN_MAX_ATTEMPTS ? t("Too many wrong PINs") : t("Delivery PIN needed")}</span>
          </p>
        ) : x.task.pin?.waived ? (
          <p className="small"><span className="pill">{t("PIN skipped")}</span></p>
        ) : (
          <p className="muted small">{t("No PIN for this order.")}</p>
        )}
        {act.mayAssign &&
          (skipWhy !== null ? (
            <form
              className="row-end inline"
              onSubmit={(e) => {
                e.preventDefault();
                act.pin(x.task.id, "WAIVE", skipWhy.trim());
                setSkipWhy(null);
              }}
            >
              <input value={skipWhy} onChange={(e) => setSkipWhy(e.target.value)} placeholder={t("Why skip the PIN")} aria-label={t("Why skip the PIN")} required />
              <button className="primary small-button" disabled={act.busy || !skipWhy.trim()}>
                {t("Skip PIN")}
              </button>
              <button type="button" className="ghost small-button" onClick={() => setSkipWhy(null)}>
                {t("Cancel")}
              </button>
            </form>
          ) : x.task.pin?.needed ? (
            <div className="row-end inline">
              <button className="ghost small-button" disabled={act.busy} onClick={() => setSkipWhy("")}>
                {t("Skip PIN")}
              </button>
            </div>
          ) : (
            !x.task.pin && (
              <div className="row-end inline">
                <button className="ghost small-button" disabled={act.busy} onClick={() => act.pin(x.task.id, "REQUIRE")}>
                  {t("Ask for a PIN")}
                </button>
              </div>
            )
          ))}
      </Block>

      {act.mayAssign && (
        <Block title={t("Customer tracking")}>
          <TrackingLink key={x.task.id} taskId={x.task.id} orderRef={orderRef(x)} />
        </Block>
      )}

      {act.mayAssign && x.task.deliveryState === "planning" && taskIds.length > 1 && (
        <Block title={tn(taskIds.length, "Assign {n} order", "Assign {n} orders")}>
          <DriverChoice drivers={drivers} taskIds={taskIds} branchId={branchId} act={act} />
        </Block>
      )}
    </>
  );
}

function DriverPanel({ d, runs, exceptions, tasks, picked, branchId, now, act, onSelect }: { d: DispatchDriver; runs: MapPoints["runs"]; exceptions: DispatchException[]; tasks: DispatchTask[]; picked: string[]; branchId: string; now: Date; act: PanelActions; onSelect: (s: Selection) => void }) {
  const seen = d.location ? minutesAgo(d.location.recordedAt, now) : null;
  return (
    <>
      <header className="ld-panel-head">
        <h2>{d.name}</h2>
        <span className={`ld-status status-${d.status}`}>{t(d.returning && d.status === "available" ? "Returning" : DRIVER_LABEL[d.status])}</span>
      </header>
      <ContextExceptions
        list={exceptionsFor({ kind: "driver", id: d.driver.id }, exceptions)}
        subject={(e) => {
          const x = e.deliveryTaskId ? tasks.find((y) => y.task.id === e.deliveryTaskId) : undefined;
          return x ? orderRef(x) : null;
        }}
        now={now}
        act={act}
        onSelect={onSelect}
      />
      <Block title={t("Driver")}>
        {d.driver.vehicle && <Line label={t("Vehicle")}>{t(VEHICLE_LABEL[d.driver.vehicle] ?? d.driver.vehicle)}</Line>}
        <Line label={t("Home branch")}>{d.driver.homeBranchId === branchId ? t("This branch") : t("Another branch")}</Line>
        <Line label={t("Carries up to")}>{tn(d.driver.capacityUnits, "{n} unit", "{n} units")}</Line>
        {d.driver.codLimit != null && <Line label={t("Cash limit")}>{money(d.driver.codLimit)}</Line>}
        {d.phone && (
          <Line label={t("Phone number")}>
            <a href={`tel:${d.phone}`} dir="ltr">
              {d.phone}
            </a>
          </Line>
        )}
      </Block>
      {runs.length > 0 && (
        <Block title={t("Runs")}>
          <ul className="plain-list ld-choices">
            {runs.map((r) => (
              <li key={r.id}>
                <span>
                  {t(RUN_STATE_LABEL[r.state])}
                  <span className="muted small block">{tn(r.stops.filter((s) => s.kind === "dropoff" && !s.done).length, "{n} drop-off to go", "{n} drop-offs to go")}</span>
                </span>
                <button type="button" className="ghost small-button" onClick={() => onSelect({ kind: "run", id: r.id })}>
                  {t("Open run")}
                </button>
              </li>
            ))}
          </ul>
        </Block>
      )}
      <Block title={t("Location")}>
        {seen === null ? <p className="muted small">{t("No location shared yet.")}</p> : <Line label={t("Last update")} tone={d.status === "gps_stale" ? "warn" : undefined}>{seen === 0 ? t("Just now") : t("{n} min ago", { n: seen })}</Line>}
      </Block>
      {act.mayAssign && (
        <Block title={t("Shift")}>
          <Line label={t("State")}>{d.shift ? t(d.shift.state === "on_break" ? "On break" : "On shift") : t("Off shift")}</Line>
          <div className="row-end inline">
            {!d.shift && (
              <button className="ghost small-button" disabled={act.busy} onClick={() => act.startShift(d)}>
                {t("Start shift")}
              </button>
            )}
            {d.shift?.state === "on_shift" && !d.run && (
              <button className="ghost small-button" disabled={act.busy} onClick={() => act.shiftAction(d, "START_BREAK")}>
                {t("Break")}
              </button>
            )}
            {d.shift?.state === "on_break" && (
              <button className="ghost small-button" disabled={act.busy} onClick={() => act.shiftAction(d, "END_BREAK")}>
                {t("Back from break")}
              </button>
            )}
            {d.shift && !d.run && (
              <button className="ghost small-button" disabled={act.busy} onClick={() => act.shiftAction(d, "END_SHIFT")}>
                {t("End shift")}
              </button>
            )}
          </div>
        </Block>
      )}
      {act.mayAssign && picked.length > 0 && isFree(d) && (
        <Block title={t("Picked orders")}>
          <button className="primary small-button" data-shortcut="assign" disabled={act.busy} onClick={() => act.assign(d.driver.id, picked)}>
            {act.assigning === d.driver.id ? t("Assigning…") : tn(picked.length, "Assign {n} order", "Assign {n} orders")}
          </button>
        </Block>
      )}
    </>
  );
}

const SETUP_LABEL: Record<(typeof SETUP_STEPS)[number], string> = { location: "Branch pinned on the map", orders: "Order source connected", drivers: "Drivers assigned" };

/** A new branch's setup (section 15): what's done and what's left, until it's all done and the list goes. */
function SetupChecklist({ setup, branchName, mayManageDrivers }: { setup: BranchSetup; branchName: string; mayManageDrivers: boolean }) {
  const done = SETUP_STEPS.filter((k) => setup[k]).length;
  const hint: Record<(typeof SETUP_STEPS)[number], ReactNode> = {
    location: t("Crumb's team adds the branch's address for now."),
    orders: t("Orders arrive here once the branch's POS is connected."),
    drivers: mayManageDrivers ? <Link to="drivers">{t("Add them on the Drivers page.")}</Link> : t("Someone who can manage drivers adds them."),
  };
  return (
    <Block title={t("Set up {branch}", { branch: branchName })}>
      <p className="muted small num-inline">{t("{n} of {total} done", { n: done, total: SETUP_STEPS.length })}</p>
      <ul className="plain-list ld-setup">
        {SETUP_STEPS.map((k) => (
          <li key={k} className={setup[k] ? "done" : undefined}>
            <span className="ld-setup-mark" aria-hidden="true">
              {setup[k] ? "✓" : "○"}
            </span>
            <span>
              {t(SETUP_LABEL[k])}
              <span className="sr-only">{setup[k] ? t("Done") : t("Not done yet")}</span>
              {!setup[k] && <span className="muted small block">{hint[k]}</span>}
            </span>
          </li>
        ))}
      </ul>
    </Block>
  );
}

/** Nothing selected: a short summary of the branch (picked orders, exceptions, drivers), and how to see more. */
function Overview({
  data,
  picked,
  branchId,
  branchName,
  now,
  act,
  mayManageDrivers,
  setup,
  dragging,
  onDropOrder,
}: {
  data: PanelData;
  setup: BranchSetup | null;
  picked: string[];
  branchId: string;
  branchName: string;
  now: Date;
  act: PanelActions;
  mayManageDrivers: boolean;
  dragging: string | null;
  onDropOrder: (driverId: string, taskId: string) => void;
}) {
  const unhappy = data.feedback.filter((f) => f.rating !== "great");
  const onShift = data.drivers.filter((d) => d.shift);
  const open = data.exceptions.filter((e) => e.state !== "resolved");
  return (
    <>
      <header className="ld-panel-head">
        <h2>{t("Live details")}</h2>
        <span className="muted small">{t("Select an order or a driver to view details and actions.")}</span>
      </header>
      {act.mayAssign && picked.length > 0 && (
        <Block title={tn(picked.length, "{n} order picked. Choose a driver.", "{n} orders picked. Choose a driver.")}>
          <DriverChoice drivers={data.drivers} taskIds={picked} branchId={branchId} act={act} />
        </Block>
      )}
      {setup && <SetupChecklist setup={setup} branchName={branchName} mayManageDrivers={mayManageDrivers} />}
      <Block title={t("Exceptions")}>
        {!open.length && <p className="muted small">{t("No open exceptions.")}</p>}
        <ul className="plain-list ld-exceptions">
          {open.map((e) => (
            <li key={e.id} className={`severity-${e.severity}`}>
              <span>
                <strong>{t(CATEGORY_LABEL[e.category] ?? "Other")}</strong>
                <span className="muted small block">
                  {t(SEVERITY_LABEL[e.severity])} · {t("{n} min ago", { n: minutesAgo(e.openedAt, now) })}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </Block>
      <Block title={t("Drivers")}>
        {!data.drivers.length ? (
          <>
            <p className="muted small">{t("No drivers assigned to {branch} yet.", { branch: branchName })}</p>
            {mayManageDrivers && (
              <Link className="button small-button" to="drivers">
                {t("Add drivers")}
              </Link>
            )}
          </>
        ) : !onShift.length ? (
          <p className="muted small">{t("No drivers currently on shift.")}</p>
        ) : (
          <ul className={`plain-list ld-choices${dragging ? " dropping" : ""}`}>
            {onShift.map((d) => (
              <li key={d.driver.id} className={dragging ? "drop-target" : undefined} {...dropOn(d.driver.id, onDropOrder)}>
                <span>{d.name}</span>
                <span className={`ld-status status-${d.status}`}>{t(d.returning && d.status === "available" ? "Returning" : DRIVER_LABEL[d.status])}</span>
              </li>
            ))}
          </ul>
        )}
      </Block>
      {unhappy.length > 0 && (
        <Block title={t("Customer feedback")}>
          <p className="muted small">{t("From the last day. Crumb Care will take these over.")}</p>
          <ul className="plain-list ld-feedback">
            {unhappy.map((f) => (
              <li key={f.deliveryTaskId} className="small">
                <strong>#{f.orderRef ?? f.orderId.slice(-6)}</strong>
                <span className={f.rating === "not_good" ? "pill danger" : "pill warn"}>{t(f.rating === "not_good" ? "Not good" : "Okay")}</span>
                <span className="muted"> · {clock(f.createdAt)}</span>
                {f.reasons.length > 0 && <span className="block">{f.reasons.map((r) => t(REASON_LABEL[r] ?? r)).join(" · ")}</span>}
                {f.comment && <span className="block muted">“{f.comment}”</span>}
              </li>
            ))}
          </ul>
        </Block>
      )}
    </>
  );
}

export interface PanelData {
  tasks: DispatchTask[];
  drivers: DispatchDriver[];
  moves: LocationUpdate[];
  feedback: Feedback[];
  exceptions: DispatchException[];
  /** Crumb's batch for each order that pairs well with another. */
  pairs: Map<string, BatchProposal>;
  /** When the console last loaded, so a recommendation reloads with it. */
  at: Date;
  /** The branch's runs as the map draws them, to find a driver's or an order's run. */
  points: MapPoints;
}

export type { Selection };

/** Whether this device keeps the panel folded away while nothing is selected. */
const FOLDED = "crumb-dispatch:panel-folded";

export function rememberedFold(): boolean {
  try {
    return localStorage.getItem(FOLDED) === "1";
  } catch {
    return false;
  }
}

export function rememberFold(folded: boolean) {
  try {
    localStorage.setItem(FOLDED, folded ? "1" : "0");
  } catch {
    /* private mode: nothing to remember */
  }
}

/**
 * Live Dispatch's right column, Live Details. What it shows follows the selection (an order, a driver,
 * or the summary), so the dispatcher never leaves the map and the queue. Narrow with nothing
 * selected, wider for a selection, and foldable to a thin strip to give the map the room.
 */
export function DispatchPanel(props: {
  data: PanelData;
  selection: Selection;
  picked: string[];
  branchId: string;
  branchName: string;
  now: Date;
  act: PanelActions;
  mayManageDrivers: boolean;
  /** What a new branch still needs, or null once it's set up. */
  setup: BranchSetup | null;
  folded: boolean;
  onFold: (folded: boolean) => void;
  onClose: () => void;
  onSelect: (s: Selection) => void;
  /** The order being dragged, if any, and where it lands when dropped on a driver. */
  dragging: string | null;
  onDropOrder: (driverId: string, taskId: string) => void;
}) {
  const { data, selection, picked, branchId, branchName, now, act, mayManageDrivers, setup, folded, onFold, onClose, onSelect, dragging, onDropOrder } = props;
  const run = selection?.kind === "run" ? selection.id : null;
  const order = selection?.kind === "order" ? data.tasks.find((x) => x.task.id === selection.id) : undefined;
  const driver = selection?.kind === "driver" ? data.drivers.find((d) => d.driver.id === selection.id) : undefined;
  if (folded) {
    const open = data.exceptions.filter((e) => e.state !== "resolved").length;
    return (
      <aside className="ld-panel folded" aria-label={t("Live details")}>
        <button type="button" className="ld-unfold" onClick={() => onFold(false)} aria-expanded={false}>
          <span className="ld-unfold-label">{t("Live details")}</span>
          {open > 0 && <span className="ld-unfold-count">{open}</span>}
        </button>
      </aside>
    );
  }
  return (
    <aside className={`ld-panel${order || driver || run ? " wide" : ""}`} aria-label={t("Live details")}>
      <div className="ld-panel-tools">
        {(order || driver || run) && (
          <button type="button" className="ghost small-button" onClick={onClose}>
            {t("Close")}
          </button>
        )}
        <button type="button" className="ghost small-button ld-fold" onClick={() => onFold(true)} aria-expanded={true} title={t("Hide live details")} aria-label={t("Hide live details")}>
          <span aria-hidden="true" />
        </button>
      </div>
      {order ? (
        <OrderPanel
          key={order.task.id}
          x={order}
          tasks={data.tasks}
          drivers={data.drivers}
          moves={data.moves.filter((m) => m.deliveryTaskId === order.task.id)}
          pair={data.pairs.get(order.task.id)}
          run={data.points.runs.find((r) => r.stops.some((s) => s.kind === "dropoff" && s.id === order.task.id))}
          exceptions={data.exceptions}
          onSelect={onSelect}
          stamp={data.at.getTime()}
          picked={picked}
          branchId={branchId}
          now={now}
          act={act}
        />
      ) : driver ? (
        <DriverPanel d={driver} runs={data.points.runs.filter((r) => r.driverId === driver.driver.id)} exceptions={data.exceptions} tasks={data.tasks} picked={picked} branchId={branchId} now={now} act={act} onSelect={onSelect} />
      ) : run ? (
        <RunPanel
          key={run}
          runId={run}
          stamp={data.at.getTime()}
          tasks={data.tasks}
          drivers={data.drivers}
          branchName={(id) => (id === branchId ? branchName : t("another branch"))}
          act={act}
          onSelectOrder={(id) => onSelect({ kind: "order", id })}
        />
      ) : (
        <Overview data={data} picked={picked} branchId={branchId} branchName={branchName} now={now} act={act} mayManageDrivers={mayManageDrivers} setup={setup} dragging={dragging} onDropOrder={onDropOrder} />
      )}
    </aside>
  );
}
