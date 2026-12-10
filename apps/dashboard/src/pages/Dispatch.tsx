import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router";
import { ApiError, api, get } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { locale, nm, t } from "../i18n";
import { Loading, Notice, useAction, useLoad } from "../ui";
import { DispatchMap } from "./DispatchMap";
import { DispatchPanel, rememberFold, rememberedFold, type Feedback, type LocationUpdate, type PanelActions, type Selection } from "./DispatchPanel";
import { DispatchQueue, orderRef } from "./DispatchQueue";
import { ExceptionDrawer } from "./DispatchExceptions";
import type { MapSetup } from "./dispatchBasemap";
import { assignConflict, createPositions, createRefresher, isStale, positionFrom, type Positions } from "./dispatchLive";
import { alertLevel, fleetSummary, setupLeft, type BranchSetup, type DispatchDriver, type DispatchException, type DispatchTask, type MapPoints } from "./dispatchModel";
import { bestPairs, type Batches } from "./dispatchRecommend";
import { ConsoleSearch, DropPreview, isTyping, ShortcutHelp } from "./DispatchSearch";
import { DispatchTestMode } from "./DispatchTestMode";
import { NewOrderBanner, SoundSwitch, useNewOrders } from "./DispatchNewOrders";
import { tasksToWatch } from "./dispatchAlert";

export type { DispatchDriver, DispatchTask } from "./dispatchModel";

/** The branch's fleet and automation settings, as far as the top strip shows them (GET /dispatch/branches/:id/settings). */
interface Settings {
  "dispatch.fleet_mode"?: { value: "owned" | "shared" | "hybrid" | "external" };
  "dispatch.automation_mode"?: { value: "manual" | "assisted" };
}

/** One set of fleet terms across the product (vault: specs/Crumb Dispatch console layout, section 15). */
const FLEET_LABEL = { owned: "Owned fleet", shared: "Shared fleet", hybrid: "Hybrid fleet", external: "External" } as const;
const AUTOMATION_LABEL = { manual: "Manual dispatch", assisted: "Assisted dispatch" } as const;

/** How often the console reloads while it has no live connection (support view, or live updates not set up). */
const REFRESH_MS = 15_000;
/** The safety net while connected: a full reload this often, in case an update was lost. */
const RECONCILE_MS = 120_000;
/** Keep-alive on the live socket; the topic answers "ping" with "pong". */
const PING_MS = 30_000;

/**
 * The branch's live updates (apps/dispatch-live through GET /dispatch/branches/:id/live). Calls
 * onChange after each change at the branch, and on "reset" when missed updates are gone; GPS points
 * go to `positions` alone. Reconnects with ?since=<last seq> so nothing is missed, backing off up
 * to a minute. Returns whether it's connected.
 */
function useLive(branchId: string, positions: Positions, onChange: () => void): boolean {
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
        let m: { type?: string; seq?: number; [key: string]: unknown };
        try {
          m = JSON.parse(String(e.data));
        } catch {
          return;
        }
        if (typeof m.seq === "number") seq = m.seq;
        const gps = positionFrom(m);
        if (gps) positions.put(gps.driverId, gps.position);
        else if (m.type === "changed" || m.type === "reset") changed.current();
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
  }, [branchId, positions]);
  return open;
}

/** Whether the browser has a network at all, so a dropped socket can say Offline rather than Reconnecting. */
function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

/** "22:56:14": when the console last heard from the server. */
const lastUpdate = (at: Date) => at.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** The selected order, driver or run lives in the address (?order=…, ?driver=… or ?run=…), so refresh, back and shared links keep it. */
function useSelection(): [Selection, (s: Selection) => void] {
  const [params, setParams] = useSearchParams();
  const order = params.get("order");
  const driver = params.get("driver");
  const run = params.get("run");
  const selection: Selection = order ? { kind: "order", id: order } : driver ? { kind: "driver", id: driver } : run ? { kind: "run", id: run } : null;
  const select = useCallback(
    (s: Selection) =>
      setParams((p) => {
        const next = new URLSearchParams(p);
        next.delete("order");
        next.delete("driver");
        next.delete("run");
        if (s) next.set(s.kind, s.id);
        return next;
      }),
    [setParams],
  );
  return [selection, select];
}

/** One figure in the fleet bar: a small label over the number. */
function Metric({ label, value, tone, filled }: { label: string; value: number | string; tone?: "warn" | "danger"; filled?: boolean }) {
  return (
    <span className={`ld-metric${tone ? ` tone-${tone}` : ""}${filled ? " filled" : ""}`}>
      <span className="ld-metric-label">{label}</span>
      <strong>{value}</strong>
    </span>
  );
}

/** Clock for countdowns on the cards; the data itself changes through the live socket. */
const TICK_MS = 15_000;

/** An assignment: orders for a driver, on a new run or added to the driver's run. */
type Plan = { driverId: string; taskIds: string[]; runId?: string };

/** The protected-driver warning from the server ("This would leave the driver's home branch with 0 of its 1 protected driver"). */
const isProtection = (e: unknown) => e instanceof ApiError && e.status === 409 && e.message.startsWith("This would leave the driver's home branch");
/** In place of the server's "Someone else changed this first. Refresh and try again.", once the console has reloaded. */
const STALE = "This changed moments ago, so we've refreshed it. Check it and try again.";

/**
 * Live Dispatch for one branch (vault: specs/Crumb Dispatch console layout): the order queue by risk
 * on one side, the map in the middle, and a context panel for whatever is selected, with the fleet's
 * health along the bottom. Selecting never leaves the page. Shown only when the organization has
 * Crumb Dispatch (the API answers 404 otherwise).
 */
export function Dispatch() {
  const { branchId = "" } = useParams();
  const { brands, branches } = useOrg();
  const { can } = useSession();
  const branch = branches.find((b) => b.id === branchId);
  const { data, error, reload, refetch } = useLoad(async () => {
    const [tasks, drivers, moves, feedback, exceptions, settings, points, batches] = await Promise.all([
      get<DispatchTask[]>(`/dispatch/branches/${branchId}/tasks`),
      get<DispatchDriver[]>(`/dispatch/branches/${branchId}/drivers`),
      get<LocationUpdate[]>(`/dispatch/branches/${branchId}/location-updates`),
      get<Feedback[]>(`/dispatch/branches/${branchId}/feedback`),
      get<DispatchException[]>(`/dispatch/branches/${branchId}/exceptions`),
      get<Settings>(`/dispatch/branches/${branchId}/settings`),
      get<MapPoints>(`/dispatch/branches/${branchId}/map/points`),
      // Batch suggestions are a help, not the console: without them the cards just carry no plan.
      get<Batches>(`/dispatch/branches/${branchId}/batches`).catch(() => null),
    ]);
    return { tasks, drivers, moves, feedback, exceptions, settings, points, pairs: bestPairs(batches?.proposals ?? []), at: new Date(), branchId };
  }, [branchId]);
  // The street map's setup changes only with the deployment, so it loads once per branch, apart from the live data.
  const mapSetup = useLoad(() => get<MapSetup>(`/dispatch/branches/${branchId}/map`).catch(() => null), [branchId]);
  // The new-branch checklist is a help: without it the console works the same.
  const branchSetup = useLoad(() => get<BranchSetup>(`/dispatch/branches/${branchId}/setup`).catch(() => null), [branchId]);
  const [picked, setPicked] = useState<string[]>([]);
  const [selection, setSelection] = useSelection();
  const [folded, setFolded] = useState(rememberedFold);
  const [blocked, setBlocked] = useState<Plan | null>(null);
  const [reason, setReason] = useState("");
  /** The driver an assignment is waiting on the server for. */
  const [assigning, setAssigning] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const action = useAction();
  const mayAssign = can("dispatch.assign");
  const mayBatch = can("dispatch.batch");

  // GPS lives apart from the rest, so a driver moving redraws the map alone.
  const [positions] = useState(createPositions);
  useEffect(() => positions.clear(), [branchId, positions]);
  // Changes from the socket arrive in bursts; they fold into one reload at a time.
  const refresher = useRef<ReturnType<typeof createRefresher> | null>(null);
  useEffect(() => {
    const r = createRefresher(reload);
    refresher.current = r;
    return () => r.stop();
  }, [reload]);
  const refresh = useCallback(() => refresher.current?.request(), []);
  const live = useLive(branchId, positions, refresh);
  // New orders ring, show a banner and count in the tab title until someone acknowledges them.
  // The last branch's data stays on screen until the new branch loads: it must not become this branch's baseline.
  const newOrders = useNewOrders(branchId, tasksToWatch(branchId, data));
  const online = useOnline();
  // Without a socket the console polls; with one, a slow full reload is the safety net. Coming back to the tab catches up at once.
  useEffect(() => {
    const id = setInterval(refresh, live ? RECONCILE_MS : REFRESH_MS);
    const back = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", back);
    };
  }, [refresh, live]);
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), TICK_MS);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (data) setNow(new Date());
  }, [data]);
  useEffect(() => {
    setPicked([]);
    setBlocked(null);
  }, [branchId]);
  // On a phone the panel sits under the queue and the map: bring it into view when something is selected.
  useEffect(() => {
    if (selection && window.matchMedia("(max-width: 640px)").matches) document.querySelector(".ld-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [selection]);
  // Escape clears the selection, back to the overview.
  const clear = useCallback(() => setSelection(null), [setSelection]);
  const fold = (f: boolean) => {
    setFolded(f);
    rememberFold(f);
  };
  // Choosing something to look at opens the panel to show it.
  const select = (s: Selection) => {
    setSelection(s);
    if (folded) fold(false);
  };
  // The exception drawer, over the map; E opens and closes it.
  const [drawer, setDrawer] = useState(false);
  // An order dragged from the queue, and the one dropped on a driver waiting for Confirm.
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ taskId: string; driverId: string } | null>(null);
  const [help, setHelp] = useState(false);
  const overlays = useRef({ drawer, drop, help });
  overlays.current = { drawer, drop, help };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const plain = !isTyping(e) && !e.metaKey && !e.ctrlKey && !e.altKey;
      if (e.key === "Escape") {
        // Escape closes what's open over the map first, then clears the selection.
        const open = overlays.current;
        if (open.drop) setDrop(null);
        else if (open.help) setHelp(false);
        else if (open.drawer) setDrawer(false);
        else clear();
      } else if (plain && (e.key === "e" || e.key === "E")) setDrawer((o) => !o);
      else if (plain && e.key === "?") setHelp((o) => !o);
      else if (plain && (e.key === "a" || e.key === "A")) {
        // A goes to the panel's Approve; Enter then sends it, so nothing is assigned by one stray key.
        const button = document.querySelector<HTMLButtonElement>('.ld-panel [data-shortcut="assign"]:not(:disabled)');
        if (!button) return;
        e.preventDefault();
        button.scrollIntoView({ block: "nearest" });
        button.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [clear]);
  useEffect(() => {
    setDrop(null);
    setDragging(null);
  }, [branchId]);

  if (!data) return error ? <Notice kind="error">{error}</Notice> : <Loading />;

  const togglePick = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : mayBatch ? [...p, id] : [id]));
  const done = async () => {
    setPicked([]);
    setBlocked(null);
    setReason("");
    await reload();
  };

  /** Sends the plan: a new run, locked straight away, or the order added to the driver's run in Crumb's stop order. */
  const send = async ({ driverId, taskIds, runId }: Plan, override?: string) => {
    const why = override ? { override: true, reason: override } : {};
    if (!runId) {
      const { id } = await api<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds, ...why });
      await api("POST", `/dispatch/runs/${id}/actions`, { action: "LOCK", version: 1 });
      return;
    }
    const { run } = await get<{ run: { version: number } }>(`/dispatch/runs/${runId}`);
    await api("POST", `/dispatch/runs/${runId}/tasks`, { taskId: taskIds[0], version: run.version, ...why });
    // The arrival time Crumb showed assumed its best stop order, so the run takes that order too.
    const seq = await get<{ version: number; changed: boolean; recommended: { stopIds: string[] } }>(`/dispatch/runs/${runId}/sequence`);
    if (seq.changed) await api("PUT", `/dispatch/runs/${runId}/stops`, { stopIds: seq.recommended.stopIds, version: seq.version });
  };

  /**
   * Plans the run and locks it straight away: the dispatcher picked the driver, so it's a commitment.
   * It waits for the server ("Assigning…"); when someone else got there first, the console reloads
   * and says what changed instead of a bare conflict.
   */
  const assign = async (plan: Plan, override?: string) => {
    const { driverId, taskIds } = plan;
    setBlocked(null);
    setAssigning(driverId);
    let refused: unknown = null;
    const ok = await action.run(async () => {
      try {
        await send(plan, override);
        return true;
      } catch (e) {
        refused = e;
        throw e;
      }
    });
    if (ok) await done();
    else if (isProtection(refused)) {
      setBlocked(plan);
      await reload();
    } else {
      const before = data.tasks;
      const fresh = await refetch();
      let why = refused instanceof ApiError && refused.status === 409 && fresh ? assignConflict(taskIds, driverId, before, fresh) : null;
      // Joining a run means the driver is busy by design; only a change to the order explains a refusal.
      if (plan.runId && why && "driver" in why) why = null;
      if (why?.kind === "order_assigned") action.setError(t("Order {order} was assigned moments ago. We've refreshed the queue.", { order: why.order }));
      else if (why?.kind === "order_gone") action.setError(t("Order {order} left the queue moments ago. We've refreshed it.", { order: why.order }));
      else if (why?.kind === "driver_on_run") action.setError(t("{driver} was assigned to another run moments ago. We've refreshed the drivers.", { driver: why.driver }));
      else if (why?.kind === "driver_away") action.setError(t("{driver} became unavailable moments ago. We've refreshed the drivers.", { driver: why.driver }));
      else if (refused instanceof ApiError && isStale(refused.status, refused.message)) action.setError(t(STALE));
    }
    setAssigning(null);
  };
  /** Any other change: a "someone else changed it first" answer is already fixed by the reload, so it says so. */
  const change = (fn: () => Promise<unknown>) =>
    void action
      .run(async () => {
        try {
          return await fn();
        } catch (e) {
          throw e instanceof ApiError && isStale(e.status, e.message) ? new Error(t(STALE)) : e;
        }
      })
      .then(reload);
  const act: PanelActions = {
    busy: action.busy,
    assigning,
    mayAssign,
    mayBatch,
    assign: (driverId, taskIds) => void assign({ driverId, taskIds }),
    join: (driverId, runId, taskId) => void assign({ driverId, taskIds: [taskId], runId }),
    reorder: (runId, stopIds, version) => change(() => api("PUT", `/dispatch/runs/${runId}/stops`, { stopIds, version })),
    unassign: (runId, taskId, why) =>
      change(async () => {
        const { run } = await get<{ run: { version: number } }>(`/dispatch/runs/${runId}`);
        await api("POST", `/dispatch/runs/${runId}/tasks/${taskId}/remove`, { version: run.version, ...(why ? { reason: why } : {}) });
      }),
    exception: (e, a, resolve) => change(() => api("POST", `/dispatch/exceptions/${e.id}/actions`, { action: a, version: e.version ?? 1, ...resolve })),
    kitchen: (x, a) => change(() => api("POST", `/dispatch/tasks/${x.task.id}/kitchen`, { action: a, version: x.task.version })),
    pin: (taskId, a, why) => change(() => api("POST", `/dispatch/tasks/${taskId}/pin`, { action: a, ...(why ? { reason: why } : {}) })),
    decideMove: (m, a) => change(() => api("POST", `/dispatch/location-updates/${m.id}/actions`, { action: a })),
    startShift: (d) => change(() => api("POST", `/dispatch/drivers/${d.driver.id}/shifts`, { branchId })),
    shiftAction: (d, a) => change(() => api("POST", `/dispatch/shifts/${d.shift!.id}/actions`, { action: a })),
  };

  const fleet = fleetSummary(data.tasks, data.drivers, now, data.points.runs);
  const connection = live ? "live" : online ? "reconnecting" : "offline";
  const showExceptions = () => setDrawer((open) => !open);
  /** An order let go on a driver: Crumb judges it first, and the order is selected so its details sit beside the judgement. */
  const dropOrder = (driverId: string, taskId: string) => {
    setDragging(null);
    setDrawer(false);
    setDrop({ taskId, driverId });
    select({ kind: "order", id: taskId });
  };
  /** Who or what an exception is about, in the drawer: the order's number and the driver's name. */
  const subjectOf = (e: DispatchException) => {
    const x = e.deliveryTaskId ? data.tasks.find((y) => y.task.id === e.deliveryTaskId) : undefined;
    const d = e.driverId ? data.drivers.find((y) => y.driver.id === e.driverId) : undefined;
    return [x && orderRef(x), d?.name].filter(Boolean).join(" · ") || null;
  };
  const alerts = alertLevel(data.exceptions);
  const openExceptions = data.exceptions.filter((e) => e.state !== "resolved").length;
  const fleetMode = data.settings["dispatch.fleet_mode"]?.value ?? "owned";
  const automation = data.settings["dispatch.automation_mode"]?.value ?? "assisted";
  const blockedDriver = blocked && data.drivers.find((d) => d.driver.id === blocked.driverId);
  const selectedOrder = selection?.kind === "order" ? selection.id : null;

  return (
    <div className="live-dispatch">
      <div className="ld-context">
        <h1>{nm(branch)}</h1>
        <span className="ld-modes">
          <span>{t(FLEET_LABEL[fleetMode])}</span>
          <span>{t(AUTOMATION_LABEL[automation])}</span>
          {/* Busy, Critical and Rush come with rush mode; until then the branch runs normally. */}
          <span className="ld-condition">{t("Normal")}</span>
        </span>
        <ConsoleSearch branchId={branchId} tasks={data.tasks} drivers={data.drivers} onPick={select} />
        <span className="spacer" />
        <SoundSwitch alert={newOrders} />
        {/* Staging only: the API has no test-mode routes anywhere else, so this shows nothing there. */}
        {can("dispatch.drivers.manage") && mayAssign && <DispatchTestMode branchId={branchId} onChange={() => void reload()} />}
        <button type="button" className="ghost icon-button ld-help" onClick={() => setHelp((o) => !o)} aria-expanded={help} title={t("Keyboard shortcuts (?)")} aria-label={t("Keyboard shortcuts")}>
          ?
        </button>
        <button type="button" className={`ld-alerts alerts-${alerts}`} onClick={showExceptions} aria-expanded={drawer} title={t("Exceptions (E)")}>
          <span aria-hidden="true">⚠</span> {t("Exceptions")} <strong>{openExceptions}</strong>
        </button>
        <span className={`ld-live ${connection}`} title={t("Last update {time}", { time: lastUpdate(data.at) })} role="status">
          {connection === "live" ? t("Live") : connection === "offline" ? t("Offline") : t("Reconnecting…")}
          {connection !== "live" && <span className="ld-live-at">{t("Last update {time}", { time: lastUpdate(data.at) })}</span>}
        </span>
      </div>

      <NewOrderBanner alert={newOrders} onOpen={(id) => select({ kind: "order", id })} />
      {action.error && !blocked && <Notice kind="error">{action.error}</Notice>}
      {/* A reload that failed keeps what was last loaded on screen; the connection chip shows its age. */}
      {error && <Notice kind="warning">{error}</Notice>}
      {blocked && (
        <div className="notice notice-warning stack" role="alert">
          <span>{t("Lending {driver} would leave their home branch with fewer drivers than it keeps in reserve.", { driver: blockedDriver?.name ?? t("this driver") })}</span>
          {can("dispatch.warning.override") ? (
            <form
              className="row-end inline"
              onSubmit={(e) => {
                e.preventDefault();
                void assign(blocked, reason.trim());
              }}
            >
              <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t("Why it's needed")} aria-label={t("Why it's needed")} required />
              <button className="primary" disabled={action.busy || !reason.trim()}>
                {assigning ? t("Assigning…") : t("Assign anyway")}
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

      <div className={`ld-columns${folded ? " panel-folded" : selection ? " panel-wide" : ""}`}>
        <DispatchQueue
          tasks={data.tasks}
          now={now}
          selected={selectedOrder}
          picked={picked}
          moved={new Set(data.moves.map((m) => m.deliveryTaskId))}
          pairs={data.pairs}
          canPick={(x) => mayAssign && x.task.deliveryState === "planning"}
          fresh={newOrders.freshIds}
          onSelect={(id) => {
            newOrders.acknowledge(id);
            select({ kind: "order", id });
          }}
          onPick={togglePick}
          onDrag={setDragging}
        />
        <DispatchMap
          setup={mapSetup.data}
          points={data.points}
          tasks={data.tasks}
          drivers={data.drivers}
          positions={positions}
          branchId={branchId}
          branchName={(id) => {
            // Brand and branch on the pin ("Mabroom · Dokki"), so the map says whose kitchen it is.
            const b = branches.find((x) => x.id === id);
            return [nm(brands.find((x) => x.id === b?.brandId)), nm(b)].filter(Boolean).join(" · ") || t("Branch");
          }}
          selection={selection}
          onSelect={select}
          dragging={dragging}
          onDropOrder={dropOrder}
        />
        {drop && <DropPreview key={`${drop.taskId}:${drop.driverId}`} taskId={drop.taskId} driverId={drop.driverId} tasks={data.tasks} drivers={data.drivers} runs={data.points.runs} act={act} onClose={() => setDrop(null)} />}
        {help && <ShortcutHelp onClose={() => setHelp(false)} />}
        {drawer && (
          <ExceptionDrawer
            exceptions={data.exceptions}
            subjectOf={subjectOf}
            now={now}
            act={act}
            onStep={(s) => {
              setDrawer(false);
              select(s);
            }}
            onClose={() => setDrawer(false)}
          />
        )}
        <DispatchPanel
          data={data}
          selection={selection}
          picked={picked}
          branchId={branchId}
          branchName={nm(branch) || t("this branch")}
          now={now}
          act={act}
          mayManageDrivers={can("dispatch.drivers.manage")}
          setup={setupLeft(branchSetup.data ?? null, data.tasks, data.drivers)}
          folded={folded}
          onFold={fold}
          onClose={clear}
          onSelect={select}
          dragging={dragging}
          onDropOrder={dropOrder}
        />
      </div>

      <footer className="ld-fleet" aria-label={t("Fleet")}>
        <Metric label={t("On shift")} value={fleet.drivers} />
        <Metric label={t("Available")} value={fleet.available} tone={fleet.drivers && !fleet.available ? "warn" : undefined} />
        <Metric label={t("Active runs")} value={fleet.activeRuns} />
        {fleet.onBreak > 0 && <Metric label={t("On break")} value={fleet.onBreak} />}
        <Metric label={t("Active orders")} value={fleet.active} />
        {fleet.atRisk > 0 && <Metric label={t("At risk")} value={fleet.atRisk} tone="danger" filled />}
        <Metric label={t("Ready <15m")} value={fleet.readySoon} tone={fleet.readySoon > 0 ? "warn" : undefined} filled={fleet.readySoon > 0} />
        <Metric label={t("SLA")} value={fleet.onTime == null ? "—" : `${fleet.onTime}%`} tone={fleet.onTime != null && fleet.onTime < 90 ? "warn" : undefined} />
        <Metric label={t("Load")} value={fleet.load == null ? "—" : `${fleet.load}%`} tone={fleet.load != null && fleet.load >= 90 ? "warn" : undefined} />
      </footer>
    </div>
  );
}
