import { useState } from "react";
import { api, get } from "../api";
import { t } from "../i18n";
import { dateTime, money, Notice, parsePounds, toPounds, useAction, useLoad } from "../ui";

/** An order's online payment, as GET /orders/:id/payment answers. */
export interface OrderPayment {
  id: string;
  provider: string;
  method: string | null;
  state: "pending" | "paid" | "failed" | "refunded";
  amount: number;
  refunded: number;
  currency: string;
  paidAt: string | null;
  refunds: { amount: number; at: string; reason: string | null }[];
}

interface PaymentAnswer {
  payment: OrderPayment | null;
  /** What's left to give back, when this person may refund (orders.refund); 0 otherwise. */
  refundable: number;
}

const METHOD: Record<string, string> = { card: "Card", apple_pay: "Apple Pay", wallet: "Mobile wallet", test: "Test payment" };

/**
 * The order's online payment and, for people with orders.refund, a way to give money back: all of
 * it by default, or part. Paymob refunds first; only then does it show here. Shows nothing for an
 * order paid in cash. Used on the order slip and the branch board.
 */
export function RefundPanel({ orderId, onDone }: { orderId: string; onDone?: () => void }) {
  const { data, error, refetch } = useLoad(() => get<PaymentAnswer>(`/orders/${orderId}/payment`), [orderId]);
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [done, setDone] = useState<number | null>(null);
  const action = useAction();
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data?.payment) return null;
  const p = data.payment;
  const left = data.refundable;
  const typed = parsePounds(amount);
  const value = typed == null ? left : typed;
  const valid = typed !== undefined && value > 0 && value <= left;

  const start = () => {
    setAmount(toPounds(left));
    setReason("");
    setDone(null);
    action.setError(null);
    setOpen(true);
  };

  const refund = async () => {
    if (!valid) return;
    const r = await action.run(() => api<PaymentAnswer>("POST", `/orders/${orderId}/refund`, { amount: value, ...(reason.trim() ? { reason: reason.trim() } : {}) }));
    if (!r) return;
    setDone(value);
    setOpen(false);
    await refetch();
    onDone?.();
  };

  return (
    <section className="card stack no-print refund-panel" aria-label={t("Online payment")}>
      <p>
        <strong>{t(p.state === "refunded" ? "Refunded" : p.state === "paid" ? "Paid online" : "Not paid")}</strong>
        {" · "}
        {t(METHOD[p.method ?? ""] ?? "Online payment")}
        {" · "}
        <span className="num-inline">{money(p.amount, p.currency)}</span>
        {p.paidAt ? <span className="block muted small">{dateTime(p.paidAt)}</span> : null}
      </p>
      {p.refunds.length > 0 && (
        <ul className="small refund-list">
          {p.refunds.map((r, i) => (
            <li key={i}>
              <span className="num-inline">{t("Refunded {amount}", { amount: money(r.amount, p.currency) })}</span> · {dateTime(r.at)}
              {r.reason ? ` · ${r.reason}` : ""}
            </li>
          ))}
        </ul>
      )}
      {done != null && <Notice kind="success">{t("{amount} is on its way back to the guest. Banks take a few days to show it.", { amount: money(done, p.currency) })}</Notice>}
      {left > 0 && !open && (
        <div className="row-end inline">
          <button type="button" className="ghost" onClick={start}>
            {t("Refund")}
          </button>
        </div>
      )}
      {left > 0 && open && (
        <div className="stack">
          <label>
            {t("Amount to refund ({max} at most)", { max: money(left, p.currency) })}
            <input inputMode="decimal" dir="ltr" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={!valid} />
          </label>
          <label>
            {t("Why? (kept in the order's history)")}
            <input value={reason} maxLength={300} placeholder={t("Missing item, order cancelled…")} onChange={(e) => setReason(e.target.value)} />
          </label>
          {action.error && <Notice kind="error">{action.error}</Notice>}
          <div className="row-end inline">
            <button type="button" className="ghost" disabled={action.busy} onClick={() => setOpen(false)}>
              {t("Keep it")}
            </button>
            <button type="button" className="danger" disabled={action.busy || !valid} onClick={() => void refund()}>
              {t("Refund {amount}", { amount: money(valid ? value : 0, p.currency) })}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
