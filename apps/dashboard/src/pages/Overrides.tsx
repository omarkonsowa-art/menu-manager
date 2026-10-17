import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { api, get, type BranchProduct } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { Loading, Notice, money, useLoad } from "../ui";
import { OVERRIDE_LABELS, lname, overridesOf, type Override, type OverrideKind } from "../branchModel";
import { nm, t, tn, tr, useLang } from "../i18n";
import { useConfirm } from "../Confirm";

const KINDS: OverrideKind[] = ["price", "option_price", "availability", "option_availability", "not_sold"];
const keyOf = (o: Override) => `${o.kind}:${o.product.id}:${o.optionId ?? ""}`;

/**
 * Everything one branch does differently from the Master Catalog, in one list, so overrides that
 * pile up over time can be audited and reset. Resetting only changes this branch's draft (sold-out
 * resets by people who may publish them go live at once, as anywhere else).
 */
export function Overrides() {
  const { branchId } = useParams();
  const { branches } = useOrg();
  const branch = branches.find((b) => b.id === branchId);
  const { can } = useSession();
  const ask = useConfirm();
  const { data, error, reload } = useLoad(() => get<BranchProduct[]>(`/branches/${branchId}/products`), [branchId]);
  const [kind, setKind] = useState<OverrideKind | "all">("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const { lang } = useLang();
  // The lines carry words and prices in the language on screen.
  const all = useMemo(() => overridesOf(data ?? [], money), [data, lang]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data || !branch) return <Loading what={t("the overrides")} />;

  const shown = all.filter((o) => kind === "all" || o.kind === kind);
  const count = (k: OverrideKind) => all.filter((o) => o.kind === k).length;
  const mayReset = (o: Override) =>
    o.kind === "price" || o.kind === "option_price" ? can("branch.price.edit") : o.kind === "not_sold" ? can("branch.assign") : can("availability.publish") || can("availability.submit");

  /** Put the chosen lines back to the master catalog, grouped into as few requests as the API allows. */
  const reset = async () => {
    const chosen = all.filter((o) => selected.includes(keyOf(o)) && mayReset(o));
    if (!chosen.length) return;
    if (!(await ask({ title: tn(chosen.length, "Reset {n} override to master?", "Reset {n} overrides to master?"), body: t("{branch} goes back to the Master Catalog for these. Price and menu changes reach guests when the branch publishes.", { branch: nm(branch) }), confirmLabel: t("Reset to master") }))) return;
    setBusy(true);
    setMessage(null);
    try {
      const ids = (k: OverrideKind) => [...new Set(chosen.filter((o) => o.kind === k).map((o) => o.product.id))];
      const bulk = (productIds: string[], body: Record<string, unknown>) => (productIds.length ? api("POST", `/brands/${branch.brandId}/bulk/branch-products`, { branchIds: [branch.id], productIds, ...body }) : null);
      await bulk(ids("price"), { priceOverride: null });
      await bulk(ids("availability"), { availability: "available" });
      await bulk(ids("not_sold"), { active: true });
      for (const o of chosen.filter((x) => x.kind === "option_price")) await api("PUT", `/branches/${branch.id}/options/${o.optionId}/price`, { price: null });
      for (const o of chosen.filter((x) => x.kind === "option_availability")) await api("PUT", `/branches/${branch.id}/options/${o.optionId}/availability`, { availability: "available" });
      setSelected([]);
      await reload();
      setMessage({ kind: "success", text: tn(chosen.length, "Reset {n} override to the master catalog. Price and menu changes reach guests after {branch} publishes.", "Reset {n} overrides to the master catalog. Price and menu changes reach guests after {branch} publishes.", { branch: nm(branch) }) });
    } catch (e) {
      await reload();
      setMessage({ kind: "error", text: e instanceof Error ? tr(e.message) : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const allPicked = shown.length > 0 && shown.every((o) => selected.includes(keyOf(o)));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Overrides")}</h1>
          <p className="muted">
            {tn(all.length, "{n} place where {branch} differs from the Master Catalog.", "{n} places where {branch} differs from the Master Catalog.", { branch: nm(branch) })}
          </p>
        </div>
        <div className="head-actions">
          <Link className="button" to={`/brands/${branch.brandId}/compare`}>
            {t("Compare branches")}
          </Link>
          <Link className="button" to={`/branches/${branch.id}/menu`}>
            {t("Items & Availability")}
          </Link>
        </div>
      </div>

      <div className="tally" role="group" aria-label={t("Show")}>
        <button className={kind === "all" ? "on" : ""} aria-pressed={kind === "all"} onClick={() => setKind("all")}>
          <strong>{all.length}</strong> {t("All overrides")}
        </button>
        {KINDS.map((k) => (
          <button key={k} className={kind === k ? "on" : ""} aria-pressed={kind === k} onClick={() => setKind(k)} disabled={!count(k)}>
            <strong>{count(k)}</strong> {t(OVERRIDE_LABELS[k])}
          </button>
        ))}
      </div>

      {message && <Notice kind={message.kind}>{message.text}</Notice>}

      {shown.length === 0 ? (
        <p className="muted empty">{all.length ? t("None of this kind.") : t("{branch} uses the Master Catalog as it is: no overrides.", { branch: nm(branch) })}</p>
      ) : (
        <table className="ledger override-ledger">
          <thead>
            <tr>
              <th className="c-check">
                <input type="checkbox" checked={allPicked} onChange={(e) => setSelected(e.target.checked ? [...new Set([...selected, ...shown.map(keyOf)])] : selected.filter((x) => !shown.some((o) => keyOf(o) === x)))} aria-label={t("Select every shown override")} />
              </th>
              <th>{t("Item")}</th>
              <th>{t("Override")}</th>
              <th className="num">{t("Master")}</th>
              <th className="num">{nm(branch)}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((o) => (
              <tr key={keyOf(o)} className={selected.includes(keyOf(o)) ? "picked" : ""}>
                <td className="c-check">
                  <input type="checkbox" checked={selected.includes(keyOf(o))} disabled={!mayReset(o)} onChange={(e) => setSelected(e.target.checked ? [...selected, keyOf(o)] : selected.filter((x) => x !== keyOf(o)))} aria-label={t("Select {name} {kind}", { name: lname(o.product.name), kind: t(OVERRIDE_LABELS[o.kind]) })} />
                </td>
                <td>
                  <span className="item-name static">{lname(o.product.name)}</span>
                  {o.optionName && <small className="muted"> · {o.optionName}</small>}
                </td>
                <td className="muted">{t(OVERRIDE_LABELS[o.kind])}</td>
                <td className="num muted" data-label={t("Master")}>{o.master}</td>
                <td className="num" data-label={nm(branch)}>
                  <span className="ovr-value">{o.branch}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {selected.length > 0 && (
        <div className="bulk-bar" role="region" aria-label={t("Bulk actions")}>
          <strong>{t("{n} selected", { n: selected.length })}</strong>
          <button disabled={busy} onClick={() => void reset()}>
            {busy ? t("Resetting…") : t("Reset selected to master")}
          </button>
          <span className="spacer" />
          <button className="ghost" onClick={() => setSelected([])}>
            {t("Clear selection")}
          </button>
        </div>
      )}
    </>
  );
}
