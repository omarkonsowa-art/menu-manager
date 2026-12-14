import { lang, t } from "../i18n";
import { dateTime, money } from "../ui";
import { mapsLink } from "./orderEntry";
import { SOURCE_LABEL } from "./ordersList";

/** What the API answers for a taken order. */
export interface TakenOrder {
  id: string;
  number: string;
  source: string;
  state?: string;
  commercialState?: string;
  channel: string;
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentType: string | null;
  scheduledFor: string | null;
  notes: string | null;
  branchName: string;
  customer: { name: string | null; phone: string | null } | null;
  address: { text: string; area: string | null; lat: number | null; lng: number | null; notes: string | null } | null;
  delivery?: { deliveryState: string } | null;
  items: { id: string; itemId?: string | null; name: string; quantity: number; unitPrice: number; notes: string | null; options: { name: string; optionId?: string | null }[] }[];
}

/** The order slip: the number to type into Foodics, who, where, what and how much. Printable. */
export function OrderSlip({ order }: { order: TakenOrder }) {
  return (
    <section className="card stack print-area" aria-label={t("Order slip")}>
      <p className="order-number num-inline" dir="ltr">
        {order.number}
      </p>
      {order.commercialState === "cancelled" && <p className="pill warn order-pill">{t("Cancelled")}</p>}
      <p className="muted small">
        {order.branchName} · {t(SOURCE_LABEL[order.source] ?? order.source)} · {t(order.channel === "delivery" ? "Delivery" : "Pickup")}
        {order.scheduledFor ? ` · ${t("For {time}", { time: dateTime(order.scheduledFor) })}` : ` · ${t("As soon as possible")}`}
      </p>
      {order.customer && (
        <p>
          <strong>{order.customer.name || t("Customer")}</strong>{" "}
          <span dir="ltr" className="num-inline">
            {order.customer.phone}
          </span>
        </p>
      )}
      {order.address && (
        <p>
          {order.address.text}
          {order.address.area ? ` · ${order.address.area}` : ""}
          {order.address.notes ? <span className="block muted small">{order.address.notes}</span> : null}
          {order.address.lat != null && order.address.lng != null ? (
            <a className="block small no-print" href={mapsLink({ lat: order.address.lat, lng: order.address.lng })} target="_blank" rel="noreferrer">
              {t("Open the pin in Google Maps")}
            </a>
          ) : null}
        </p>
      )}
      <table className="table order-lines">
        <tbody>
          {order.items.map((i) => (
            <tr key={i.id}>
              <td className="num-inline">{i.quantity}×</td>
              <td>
                {i.name}
                {i.options.length > 0 && <span className="block muted small">{i.options.map((o) => o.name).join(lang() === "ar" ? "، " : ", ")}</span>}
                {i.notes && <span className="block small">{i.notes}</span>}
              </td>
              <td className="num">{money(i.unitPrice * i.quantity)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="order-totals num-inline">
        <dt>{t("Subtotal")}</dt>
        <dd>{money(order.subtotal)}</dd>
        {order.channel === "delivery" && (
          <>
            <dt>{t("Delivery fee")}</dt>
            <dd>{money(order.deliveryFee)}</dd>
          </>
        )}
        <dt className="strong">{t("Total")}</dt>
        <dd className="strong">{money(order.total)}</dd>
        <dt>{t("Payment")}</dt>
        <dd>{t(order.paymentType === "online" ? "Paid online" : order.paymentType === "card" ? "Card on delivery" : "Cash on delivery")}</dd>
      </dl>
      {order.notes && <p className="small">{order.notes}</p>}
    </section>
  );
}
