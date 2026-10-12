import { Select } from "../Select";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { get, type BranchProduct, type Catalog } from "../api";
import { useOrg } from "../Shell";
import { Loading, Notice, money, useLoad, useStored } from "../ui";
import { normalize } from "../catalogModel";
import { lname } from "../branchModel";
import { nm, t, tn, tx } from "../i18n";

/**
 * Branch price comparison: each item's master price beside what every branch charges. Overrides
 * are marked with a small sign and set in the normal text colour; inherited prices are muted, so
 * deviations read at a glance without the table getting loud.
 */
export function Compare() {
  const { brandId } = useParams();
  const { brands, branches } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const brandBranches = branches.filter((b) => b.brandId === brandId);
  const { data, error } = useLoad(async () => {
    const [catalog, ...lists] = await Promise.all([get<Catalog>(`/brands/${brandId}/catalog`), ...brandBranches.map((b) => get<BranchProduct[]>(`/branches/${b.id}/products`))]);
    return { catalog, byBranch: new Map(brandBranches.map((b, i) => [b.id, new Map(lists[i]!.map((p) => [p.id, p]))])) };
  }, [brandId, brandBranches.map((b) => b.id).join()]);
  const [query, setQuery] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [onlyDiff, setOnlyDiff] = useStored("menu-manager:compare-diff", true);

  const rows = useMemo(() => {
    if (!data) return [];
    const words = normalize(query).split(/\s+/).filter(Boolean);
    const inSection = sectionId ? new Set(data.catalog.categories.find((c) => c.id === sectionId)?.productIds ?? []) : null;
    return data.catalog.products.filter((p) => {
      if (inSection && !inSection.has(p.id)) return false;
      if (words.some((w) => !normalize(`${p.name.en} ${p.name.ar}`).includes(w))) return false;
      if (!onlyDiff) return true;
      return brandBranches.some((b) => {
        const s = data.byBranch.get(b.id)?.get(p.id);
        return !s || !s.active || s.priceOverride !== null || Object.keys(s.optionPriceOverrides ?? {}).length > 0 || (s.availability ?? "available") !== "available";
      });
    });
  }, [data, query, sectionId, onlyDiff, brandBranches]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading what={t("every branch's prices")} />;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Branch comparison")}</h1>
          <p className="muted">
            {tn(brandBranches.length, "{brand}: master prices beside each of {n} branch.", "{brand}: master prices beside each of {n} branches.", { brand: nm(brand) })}{" "}
            {tx("{override} marks a branch's own price.", { override: <span className="ovr">{t("Override")}</span> })}
          </p>
        </div>
      </div>
      <div className="filters">
        <div className="filter-row">
          <input type="search" className="search" placeholder={t("Search items · English or عربي")} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t("Search items")} />
          <Select value={sectionId} onChange={(e) => setSectionId(e.target.value)} aria-label={t("Section")} className="filter-select">
            <option value="">{t("All sections")}</option>
            {data.catalog.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {lname(c.name)}
              </option>
            ))}
          </Select>
          <label className="check">
            <input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} />
            {t("Only items that differ somewhere")}
          </label>
          <span className="spacer" />
          <span className="muted small">{tn(rows.length, "{n} item", "{n} items")}</span>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="muted empty">{onlyDiff ? t("Every branch matches the master catalog for these items.") : t("No items match.")}</p>
      ) : (
        <div className="ledger-wrap">
          <table className="ledger compare-ledger">
            <thead>
              <tr>
                <th className="sticky-col">{t("Item")}</th>
                <th className="num">{t("Master")}</th>
                {brandBranches.map((b) => (
                  <th key={b.id} className="num">
                    <Link to={`/branches/${b.id}/overrides`}>{nm(b)}</Link>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const sizes = p.optionGroups.find((g) => g.kind === "size" && g.options.length);
                const master = sizes ? Math.min(...sizes.options.map((o) => o.price)) : p.price;
                return (
                  <tr key={p.id}>
                    <td className="sticky-col">
                      <span className="item-name static">{lname(p.name)}</span>
                    </td>
                    <td className="num">
                      {sizes && <small className="muted">{t("from")} </small>}
                      {money(master)}
                    </td>
                    {brandBranches.map((b) => {
                      const s = data.byBranch.get(b.id)?.get(p.id);
                      if (!s || !s.active) return <td key={b.id} className="num faint" title={t("Not sold at this branch")}>{t("Not sold")}</td>;
                      const optionOverrides = Object.keys(s.optionPriceOverrides ?? {}).length;
                      const price = sizes ? Math.min(...sizes.options.map((o) => s.optionPriceOverrides?.[o.id] ?? o.price)) : (s.priceOverride ?? s.price);
                      const overridden = s.priceOverride !== null || optionOverrides > 0;
                      const unavailable = s.availability === "sold_out" ? t("Sold out") : s.availability === "hidden" ? t("Hidden") : null;
                      return (
                        <td key={b.id} className={`num${overridden ? " cmp-ovr" : " muted"}`} title={overridden ? t("Override (master {price})", { price: money(master) }) : t("Inherited from master")}>
                          {overridden && <span className="ovr-mark" aria-label={t("Override")}>◆ </span>}
                          {sizes && <small>{t("from")} </small>}
                          {money(price)}
                          {unavailable && <small className="cmp-state">{unavailable}</small>}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
