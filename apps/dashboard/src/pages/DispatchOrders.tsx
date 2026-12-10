import { useState } from "react";
import { Link, useParams } from "react-router";
import { api, get } from "../api";
import { useConfirm } from "../Confirm";
import { useSession } from "../session";
import { lang, t, tn } from "../i18n";
import { Loading, money, Notice, useAction, useLoad } from "../ui";
import { dayWindow, daySummary, filterOrders, progress, SOURCE_LABEL, today, tone, type ListedOrder, type OrderFilter, type OrdersAnswer } from "./ordersList";

/** One order's lines, as GET /orders/:id answers them. */
interface OrderLines {
  items: { id: string; name: string; quantity: number; unitPrice: number; notes: string | null; options: { name: string }[] }[];
  subtotal: number;
  deliveryFee: number;
  notes: string | null;
  address: { text: string; area: string | null; notes: string | null } | null;
}

const FILTERS: { key: OrderFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "open", label: "Open|orders" },
  { key: "delivery", label: "Delivery" },
  { key: "cancelled", label: "Cancelled" },
];

const clock = (iso: string) => new Date(iso).toLocaleTimeString(lang() === "ar" ? "ar-EG" : "en-GB", { hour: "2-digit", minute: "2-digit" });

/** An order's lines, loaded when staff open it. */
function Lines({ order }: { order: ListedOrder }) {
  const { data, error } = useLoad(() => get<OrderLines>(`/orders/${order.id}`), [order.id]);
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;
  return (
    <div className="stack-sm">
      <ul className="order-history small">
        {data.items.map((i) => (
          <li key={i.id}>
            <span className="num-inline">{i.quantity}×</span> {i.name}
            {i.options.length ? <span className="muted"> · {i.options.map((o) => o.name).join(lang() === "ar" ? "، " : ", ")}</span> : null}
            {i.notes ? <span className="muted"> · {i.notes}</span> : null}
          </li>
        ))}
      </ul>
      {data.address && (
        <p className="small">
          {data.address.text}
          {data.address.area ? ` · ${data.address.area}` : ""}
          {data.address.notes ? <span className="block muted">{data.address.notes}</span> : null}
        </p>
      )}
      {data.notes && <p className="small muted">{data.notes}</p>}
      <p className="small num-inline">
        {t("Subtotal")} {money(data.subtotal)}
        {data.deliveryFee ? ` · ${t("Delivery fee")} ${money(data.deliveryFee)}` : ""}
      </p>
    </div>
  );
}

/**
 * Orders (Mabroom delivery, Milestone 1): one branch's orders for a day, from every source, with
 * where each delivery is. Staff find an order by number, name, phone or address, open it to see what
 * was ordered, and cancel a phone or WhatsApp order until the driver has it.
 */
export function DispatchOrders() {
  const { branchId = "" } = useParams();
  const { can } = useSession();
  const ask = useConfirm();
  const [day, setDay] = useState(today);
  const [filter, setFilter] = useState<OrderFilter>("all");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const action = useAction();
  const { data, error, reload } = useLoad(() => {
    const { since, until } = dayWindow(day);
    return get<OrdersAnswer>(`/orders?branchId=${encodeURIComponent(branchId)}&since=${encodeURIComponent(since.toISOString())}&until=${encodeURIComponent(until.toISOString())}`);
  }, [branchId, day]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;

  const shown = filterOrders(data.orders, filter, search);
  const sum = daySummary(data.orders);

  const cancel = async (o: ListedOrder) => {
    const reason = await ask({
      title: t("Cancel order {number}?", { number: o.number }),
      body: t("It leaves the delivery queue. Cancel it in Foodics too if it was entered there."),
      confirmLabel: t("Cancel order"),
      danger: true,
      field: { label: t("Reason (optional)"), required: false },
    });
    if (reason === null) return;
    if (await action.run(() => api("POST", `/orders/${o.id}/cancel`, { reason: reason.trim() || null }))) reload();
  };

  return (
    <div className="stack order-entry">
      <div className="page-head">
        <h1>{t("Orders")}</h1>
        <div className="inline">
          <input type="date" aria-label={t("Day")} value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} />
          <button type="button" className="ghost" onClick={() => reload()}>
            {t("Refresh")}
          </button>
          {can("orders.take") && (
            <Link className="button primary" to={`/branches/${branchId}/orders/new`}>
              {t("New order")}
            </Link>
          )}
        </div>
      </div>

      <p className="muted num-inline">
        {tn(sum.count, "One order", "{n} orders")} · {money(sum.total)} · {t("{n} open", { n: sum.open })}
        {sum.cancelled ? ` · ${tn(sum.cancelled, "one cancelled", "{n} cancelled")}` : ""} · {t("Cash {amount}", { amount: money(sum.cash) })}
      </p>

      <div className="row-between">
        <div className="order-options" role="group" aria-label={t("Show")}>
          {FILTERS.map((f) => (
            <button key={f.key} type="button" className={`chip${filter === f.key ? " on" : ""}`} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
              {t(f.label)}
            </button>
          ))}
        </div>
        <input type="search" className="order-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("Number, name, phone or address")} aria-label={t("Find an order")} />
      </div>

      <Notice kind="error">{action.error}</Notice>
      {data.truncated && <Notice kind="warning">{t("Showing the latest 300 orders of the day.")}</Notice>}

      {shown.length === 0 ? (
        <p className="muted">{data.orders.length ? t("No orders match.") : t("No orders on this day yet.")}</p>
      ) : (
        <div className="table-scroll">
          <table className="table card orders-table">
            <thead>
              <tr>
                <th>{t("Number")}</th>
                <th>{t("Time")}</th>
                <th>{t("Customer")}</th>
                <th>{t("Area")}</th>
                <th className="num">{t("Total")}</th>
                <th>{t("Status")}</th>
                <th aria-label={t("Actions")} />
              </tr>
            </thead>
            <tbody>
              {shown.map((o) => (
                <OrderRow key={o.id} o={o} branchId={branchId} open={open === o.id} onToggle={() => setOpen(open === o.id ? null : o.id)} onCancel={can("orders.take") && o.editable ? () => void cancel(o) : undefined} busy={action.busy} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function OrderRow({ o, open, onToggle, onCancel, busy, branchId }: { o: ListedOrder; open: boolean; onToggle: () => void; onCancel?: () => void; busy: boolean; branchId: string }) {
  const cancelled = o.state === "cancelled";
  return (
    <>
      <tr className={cancelled ? "muted" : undefined}>
        <td>
          <button type="button" className="link num-inline" aria-expanded={open} onClick={onToggle}>
            {o.number}
          </button>
          <span className="pill">{t(SOURCE_LABEL[o.source] ?? o.source)}</span>
        </td>
        <td className="num-inline">
          {clock(o.placedAt)}
          {o.scheduledFor ? <span className="block small muted">{t("For {time}", { time: clock(o.scheduledFor) })}</span> : null}
        </td>
        <td>
          {o.customer?.name || "—"}
          {o.customer?.phone ? (
            <span className="block small muted num-inline" dir="ltr">
              {o.customer.phone}
            </span>
          ) : null}
        </td>
        <td>{o.channel === "pickup" ? t("Pickup") : (o.address?.area ?? "—")}</td>
        <td className="num num-inline">
          {money(o.total)}
          <span className="block small muted">{tn(o.units, "One item", "{n} items")}</span>
        </td>
        <td>
          <span className={`pill order-pill${tone(o) ? ` ${tone(o)}` : ""}`}>{t(progress(o))}</span>
        </td>
        <td className="row-end inline">
          <Link className="button ghost" to={`/branches/${branchId}/orders/${o.id}`}>
            {t("Slip")}
          </Link>
          {onCancel && (
            <Link className="button ghost" to={`/branches/${branchId}/orders/${o.id}/edit`}>
              {t("Change|order-action")}
            </Link>
          )}
          {onCancel && (
            <button type="button" className="ghost danger" disabled={busy} onClick={onCancel}>
              {t("Cancel")}
            </button>
          )}
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={7}>
            <Lines order={o} />
          </td>
        </tr>
      )}
    </>
  );
}
