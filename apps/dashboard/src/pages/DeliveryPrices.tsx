import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router";
import { api, get } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { Select } from "../Select";
import { Loading, Notice, money, parsePounds, toPounds, useAction, useLoad } from "../ui";
import { nm, t, tn } from "../i18n";

interface Row {
  productId: string;
  optionId: string;
  nameEn: string;
  nameAr: string;
  optionEn?: string;
  optionAr?: string;
  posRef: string | null;
  dineIn: number | null;
  prices: Record<string, number>;
}

/** Delivery channels by their slug; a POS can name others, shown as the slug. */
const CHANNEL_NAMES: Record<string, string> = { talabat: "Talabat", breadfast: "Breadfast", careem: "Careem", mrsool: "Mrsool" };
const cell = (r: Row, channel: string) => `${r.productId}/${r.optionId}/${channel}`;

/**
 * Talabat, Breadfast and other delivery prices for one branch. Guests never see them; they travel to
 * the POS with the Deyafa export, so delivery prices are managed here with everything else.
 */
export function DeliveryPrices() {
  const { brandId } = useParams();
  const { branches } = useOrg();
  const { can } = useSession();
  const mine = branches.filter((b) => b.brandId === brandId);
  const [branchId, setBranchId] = useState(mine[0]?.id ?? "");
  useEffect(() => {
    if (!mine.some((b) => b.id === branchId)) setBranchId(mine[0]?.id ?? "");
  }, [brandId]);
  const data = useLoad(() => (branchId ? get<{ channels: string[]; rows: Row[] }>(`/branches/${branchId}/channel-prices`) : Promise.resolve(null)), [branchId]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [saved, setSaved] = useState<number | null>(null);
  const { busy, error, run } = useAction();
  const mayEdit = can("branch.price.edit");

  useEffect(() => {
    setEdits({});
    setSaved(null);
  }, [branchId]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = data.data?.rows ?? [];
    return q ? all.filter((r) => [r.nameEn, r.nameAr, r.optionEn ?? "", r.optionAr ?? "", r.posRef ?? ""].some((x) => x.toLowerCase().includes(q))) : all;
  }, [data.data, query]);

  if (!mine.length) return <Notice kind="info">{t("This brand has no branches yet.")}</Notice>;
  if (data.error) return <Notice kind="error">{data.error}</Notice>;
  if (!data.data) return <Loading what={t("the delivery prices")} />;
  const { channels } = data.data;

  const changes = Object.entries(edits).flatMap(([k, v]) => {
    const [productId, optionId, channel] = k.split("/") as [string, string, string];
    const row = data.data!.rows.find((r) => r.productId === productId && r.optionId === optionId)!;
    const price = parsePounds(v);
    if (price === undefined || price === (row.prices[channel] ?? null)) return [];
    return [{ productId, ...(optionId ? { optionId } : {}), channel, price }];
  });
  const invalid = Object.values(edits).some((v) => parsePounds(v) === undefined);

  const save = async () => {
    const r = await run(() => api<{ updated: number }>("PUT", `/branches/${branchId}/channel-prices`, { changes }));
    if (r) {
      setSaved(r.updated);
      setEdits({});
      await data.reload();
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Delivery prices")}</h1>
          <p className="muted">{t("Talabat, Breadfast and other delivery app prices for each branch. Guests never see them: they go to Deyafa with the export on the Export page.")}</p>
        </div>
      </div>
      <section className="card stack">
        <div className="row-end inline">
          <Select value={branchId} onChange={(e) => setBranchId(e.target.value)} aria-label={t("Branch")}>
            {mine.map((b) => (
              <option key={b.id} value={b.id}>
                {nm(b)}
              </option>
            ))}
          </Select>
          <input className="grow" type="search" placeholder={t("Search dishes")} value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {!data.data.rows.length && <p className="muted">{t("No dishes on this branch's menu yet.")}</p>}
        {rows.length > 0 && (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>{t("Dish")}</th>
                  <th>{t("Dine-in")}</th>
                  {channels.map((c) => (
                    <th key={c}>{t(CHANNEL_NAMES[c] ?? c)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.productId}/${r.optionId}`}>
                    <td>
                      {nm({ nameEn: r.nameEn, nameAr: r.nameAr })}
                      {r.optionId && <span className="muted"> · {nm({ nameEn: r.optionEn, nameAr: r.optionAr })}</span>}
                      {r.posRef && <small className="muted"> #{r.posRef}</small>}
                    </td>
                    <td className="muted">{money(r.dineIn)}</td>
                    {channels.map((c) => {
                      const k = cell(r, c);
                      const v = edits[k] ?? toPounds(r.prices[c]);
                      return (
                        <td key={c}>
                          <input
                            className="channel-price"
                            inputMode="decimal"
                            value={v}
                            disabled={!mayEdit}
                            aria-invalid={parsePounds(v) === undefined}
                            aria-label={`${t(CHANNEL_NAMES[c] ?? c)}: ${nm({ nameEn: r.nameEn, nameAr: r.nameAr })}`}
                            onChange={(e) => setEdits((x) => ({ ...x, [k]: e.target.value }))}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Notice kind="error">{error ?? (invalid ? t("Prices must be amounts like 85 or 85.50.") : null)}</Notice>
        {saved !== null && <Notice kind="success">{tn(saved, "Saved {n} delivery price.", "Saved {n} delivery prices.")}</Notice>}
        {mayEdit && (
          <div className="row-end">
            <button className="ghost" disabled={busy || !Object.keys(edits).length} onClick={() => setEdits({})}>
              {t("Cancel")}
            </button>
            <button className="primary" disabled={busy || invalid || !changes.length} onClick={() => void save()}>
              {busy ? t("Saving…") : tn(changes.length, "Save {n} change", "Save {n} changes")}
            </button>
          </div>
        )}
      </section>
    </>
  );
}
