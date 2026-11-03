import { useEffect, useRef, useState } from "react";
import { api, get } from "../api";
import { t } from "../i18n";
import { useAction } from "../ui";

/** What GET /dispatch/branches/:id/test-data answers (staging only; 404 everywhere else). */
interface TestData {
  orders: number;
  drivers: number;
  branchPinned: boolean;
}

/** How often test drivers take a GPS step while the console is open: well inside the two minutes after which GPS counts as stale. */
export const MOVE_MS = 20_000;

/**
 * Staging's test mode on the console: made-up orders and drivers around the branch, to try every
 * feature without a POS or drivers on the road. The server has these routes only on staging, so
 * anywhere else the first request answers 404 and nothing shows. While test drivers exist, the
 * console moves them a step every MOVE_MS so their GPS stays live and runs make progress on the map.
 */
export function DispatchTestMode({ branchId, onChange }: { branchId: string; onChange: () => void }) {
  const [state, setState] = useState<TestData | null>(null);
  const [open, setOpen] = useState(false);
  const [orders, setOrders] = useState(8);
  const [drivers, setDrivers] = useState(4);
  const [moving, setMoving] = useState(true);
  const action = useAction();
  const changed = useRef(onChange);
  changed.current = onChange;

  useEffect(() => {
    let gone = false;
    setState(null);
    get<TestData>(`/dispatch/branches/${branchId}/test-data`)
      .then((d) => !gone && setState(d))
      .catch(() => !gone && setState(null));
    return () => {
      gone = true;
    };
  }, [branchId]);

  const hasDrivers = (state?.drivers ?? 0) > 0;
  useEffect(() => {
    if (!hasDrivers || !moving) return;
    const step = () => document.visibilityState === "visible" && void api(`POST`, `/dispatch/branches/${branchId}/test-data/move`).catch(() => undefined);
    step();
    const id = setInterval(step, MOVE_MS);
    return () => clearInterval(id);
  }, [branchId, hasDrivers, moving]);

  if (!state) return null;
  const any = state.orders + state.drivers > 0;

  const generate = async () => {
    const d = await action.run(() => api<TestData>("POST", `/dispatch/branches/${branchId}/test-data`, { orders, drivers }));
    if (d) {
      setState(d);
      changed.current();
    }
  };
  const clear = async () => {
    if (!window.confirm(t("Delete all test orders and test drivers at this branch? Real orders and drivers stay."))) return;
    const d = await action.run(() => api<{ orders: number; drivers: number }>("DELETE", `/dispatch/branches/${branchId}/test-data`));
    if (d) {
      setState({ ...state, orders: 0, drivers: 0 });
      changed.current();
    }
  };
  const count = (v: string, max: number) => Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));

  return (
    <span className="ld-test">
      <button type="button" className={`ld-test-chip${any ? " has-data" : ""}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} title={t("Staging test mode: made-up orders and drivers")}>
        {t("Test mode")}
        {any && <strong>{t("{orders} orders · {drivers} drivers", { orders: state.orders, drivers: state.drivers })}</strong>}
      </button>
      {open && (
        <div className="ld-test-panel" role="dialog" aria-label={t("Test mode")}>
          <p className="muted">{t("Staging only. Made-up orders and drivers appear around the branch, named TEST, with random states. They go through the same steps as real ones.")}</p>
          {!state.branchPinned && <p className="notice notice-warning">{t("Pin the branch on the map first (Brand > Branches > Location).")}</p>}
          {action.error && <p className="notice notice-error">{action.error}</p>}
          <div className="ld-test-row">
            <label>
              {t("Orders")}
              <input type="number" min={0} max={40} value={orders} onChange={(e) => setOrders(count(e.target.value, 40))} />
            </label>
            <label>
              {t("Drivers")}
              <input type="number" min={0} max={15} value={drivers} onChange={(e) => setDrivers(count(e.target.value, 15))} />
            </label>
            <button type="button" className="primary" disabled={action.busy || !state.branchPinned || orders + drivers === 0} onClick={() => void generate()}>
              {action.busy ? t("Working…") : t("Add test data")}
            </button>
          </div>
          <label className="ld-test-check">
            <input type="checkbox" checked={moving} onChange={(e) => setMoving(e.target.checked)} />
            {t("Keep test drivers moving")}
          </label>
          <div className="ld-test-row">
            <span className="muted">{t("{orders} test orders and {drivers} test drivers now", { orders: state.orders, drivers: state.drivers })}</span>
            <button type="button" className="danger" disabled={action.busy || !any} onClick={() => void clear()}>
              {t("Clear test data")}
            </button>
          </div>
        </div>
      )}
    </span>
  );
}
