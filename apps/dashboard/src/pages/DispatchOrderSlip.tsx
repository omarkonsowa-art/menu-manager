import { Link, useParams } from "react-router";
import { get } from "../api";
import { useSession } from "../session";
import { t } from "../i18n";
import { Loading, Notice, useLoad } from "../ui";
import { canChange, type OrderToEdit } from "./orderEntry";
import { OrderSlip, type TakenOrder } from "./OrderSlip";
import { RefundPanel } from "./RefundPanel";

/** One order's slip, to reprint for the kitchen or driver, with a way to change it while it still can be. */
export function DispatchOrderSlip() {
  const { branchId = "", orderId = "" } = useParams();
  const { can } = useSession();
  const { data: order, error } = useLoad(() => get<TakenOrder & OrderToEdit>(`/orders/${orderId}`), [orderId]);
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!order) return <Loading />;
  return (
    <div className="stack order-taken">
      <OrderSlip order={order} />
      {order.paymentType === "online" && <RefundPanel orderId={order.id} />}
      <div className="row-end inline no-print">
        <Link className="button ghost" to={`/branches/${branchId}/orders`}>
          {t("Back to orders")}
        </Link>
        <button type="button" className="ghost" onClick={() => window.print()}>
          {t("Print slip")}
        </button>
        {can("orders.take") && canChange(order) && (
          <Link className="button primary" to={`/branches/${branchId}/orders/${order.id}/edit`}>
            {t("Change order")}
          </Link>
        )}
      </div>
    </div>
  );
}
