import { useState } from "react";
import { useParams } from "react-router";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { Select } from "../Select";
import { Notice, useLoad } from "../ui";
import { get } from "../api";
import { nm, t, tn } from "../i18n";

type Format = "excel" | "deyafa" | "foodics";

/** Why a POS export wrote no price (the API's x-export-reason), in words staff can act on. */
const REASONS: Record<string, string> = {
  no_links: "No dish of this brand is linked to an item in the file yet, so the file is unchanged. Import the POS file and accept it first.",
  no_lists: "None of the file's price lists is matched to this brand's branches, so the file is unchanged. Import the file again and match its price lists to the branches.",
  same: "Every price in the file already matches the catalog, so the file is unchanged.",
  not_written: "The changed prices have no place in the file, so it is unchanged.",
};

/** A saved price the POS file has no cell for (GET /pos/:provider/export/check). */
interface Unmatched {
  branchId: string;
  branch: { en: string; ar: string };
  channel: string;
  productId: string;
  optionId: string;
  dish: { en: string; ar: string };
  option?: { en: string; ar: string };
  price: number;
  reason: "no_list" | "no_code" | "not_in_list" | "not_written";
}

const CHANNEL_LABEL: Record<string, string> = { dine_in: "Dine-in branch price", talabat: "Talabat", breadfast: "Breadfast", careem: "Careem", mrsool: "Mrsool" };
const UNMATCHED_WHY: Record<Unmatched["reason"], string> = {
  no_list: "The file has no price list for this branch and channel. Import the file again and match the list to the branch.",
  no_code: "The dish isn't linked to an item in the file. Link it on the Import page or fill in its POS reference.",
  not_in_list: "The item isn't in this branch's price list in the file. Add it in the POS, then import the file again.",
  not_written: "The file has no price cell for it.",
};
const loc = (x: { en: string; ar: string }) => nm({ nameEn: x.en, nameAr: x.ar });

/** Saved prices that won't be in the downloaded file, each with why and what to do. */
function UnmatchedPrices({ rows }: { rows: Unmatched[] }) {
  return (
    <Notice kind="warning">
      <strong>{tn(rows.length, "{n} saved price can't go into the file:", "{n} saved prices can't go into the file:")}</strong>
      <ul className="unmatched-prices">
        {rows.slice(0, 50).map((r) => (
          <li key={`${r.branchId}/${r.channel}/${r.productId}/${r.optionId}`}>
            {loc(r.branch)} · {CHANNEL_LABEL[r.channel] ? t(CHANNEL_LABEL[r.channel]!) : r.channel} · {loc(r.dish)}
            {r.option && ` (${loc(r.option)})`} · {(r.price / 100).toLocaleString("en", { maximumFractionDigits: 2 })}
            <br />
            <small className="muted">{t(UNMATCHED_WHY[r.reason])}</small>
          </li>
        ))}
      </ul>
      {rows.length > 50 && <small className="muted">{t("And {n} more.", { n: rows.length - 50 })}</small>}
    </Notice>
  );
}

/** The file name the server gave, from Content-Disposition (filename* first: it keeps Arabic names). */
function fileNameOf(res: Response, fallback: string) {
  const cd = res.headers.get("content-disposition") ?? "";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  if (star) return decodeURIComponent(star[1]!);
  return /filename="([^"]+)"/i.exec(cd)?.[1] ?? fallback;
}

/**
 * Downloads of the brand's menu: the Excel sheet in the Import page's layout (edit it and import it
 * back), and the POS files with the platform's prices written in.
 */
export function Export() {
  const { brandId } = useParams();
  const { brands } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const { can } = useSession();
  const pos = can("import.run");
  const [format, setFormat] = useState<Format>(pos ? "deyafa" : "excel");
  const id = encodeURIComponent(brandId!);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ kind: "success" | "info" | "error"; text: string } | null>(null);

  // Saved branch and delivery prices the POS file has no place for, named before anyone downloads.
  const posFormat = format === "deyafa" || format === "foodics" ? format : null;
  const unmatched = useLoad(
    () => (posFormat && pos ? get<{ unmatched: Unmatched[] }>(`/pos/${posFormat}/export/check?brandId=${id}`).catch(() => ({ unmatched: [] })) : Promise.resolve({ unmatched: [] as Unmatched[] })),
    [posFormat, id, pos],
  );

  /** Download a POS file, then say how many prices went in, or why none did. */
  const download = async (url: string) => {
    setBusy(true);
    setDone(null);
    try {
      const res = await fetch(url, { credentials: "same-origin" });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setDone({ kind: "error", text: body.error ?? t("Request failed ({status})", { status: res.status }) });
        return;
      }
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = fileNameOf(res, "export");
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      const changed = Number(res.headers.get("x-prices-changed") ?? 0);
      const reason = res.headers.get("x-export-reason");
      setDone(
        changed
          ? { kind: "success", text: tn(changed, "{n} price written into the file.", "{n} prices written into the file.") }
          : { kind: "info", text: reason && REASONS[reason] ? t(REASONS[reason]!) : t("No price changed, so the file is unchanged.") },
      );
      void unmatched.reload();
    } catch (e) {
      setDone({ kind: "error", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  const posButton = (url: string, label: string, primary = false) => (
    <button type="button" className={primary ? "primary" : "ghost"} disabled={busy} onClick={() => void download(url)}>
      {label}
    </button>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Export")}</h1>
          <p className="muted">{t("Download the menu of {brand} as a file. Prices come from the catalog, including changes not published yet.", { brand: nm(brand) })}</p>
        </div>
      </div>
      <section className="card stack">
        <label className="export-format">
          {t("Export to")}
          <Select
            value={format}
            onChange={(e) => {
              setFormat(e.target.value as Format);
              setDone(null);
            }}
          >
            <option value="deyafa" disabled={!pos}>
              {t("Deyafa POS (.xls)")}
            </option>
            <option value="excel">{t("Excel sheet (.xlsx)")}</option>
            <option value="foodics" disabled={!pos}>
              {t("Foodics POS (.csv)")}
            </option>
          </Select>
        </label>
        {format === "deyafa" && (
          <>
            <p className="muted">
              {t(
                "Downloads the last Deyafa file you imported with the current dish, branch, Talabat and Breadfast prices written in. Everything else in the file stays exactly as Deyafa made it, so it can be loaded straight back into the POS. Prices are taken from the catalog, including changes not published yet.",
              )}
            </p>
            <div className="row-end">
              {posButton(`/api/pos/deyafa/export?brandId=${id}`, t("Download Deyafa file"), true)}
            </div>
          </>
        )}
        {format === "foodics" && (
          <>
            <p className="muted">
              {t(
                "Downloads the last Foodics files you imported with the current prices written in: dish and Breadfast prices in the products file, choice prices in the modifier options file (merged choices write their price to every copy). Everything else stays exactly as Foodics made it, so the files can be imported straight back into Foodics. Prices are taken from the catalog, including changes not published yet.",
              )}
            </p>
            <p className="muted small">{t("If you imported price tags, their files get each aggregator's current prices too.")}</p>
            <div className="row-end">
              {posButton(`/api/pos/foodics/export?brandId=${id}&file=priceTagOptions`, t("Download price tag modifier options file"))}
              {posButton(`/api/pos/foodics/export?brandId=${id}&file=priceTagProducts`, t("Download price tag products file"))}
              {posButton(`/api/pos/foodics/export?brandId=${id}&file=modifierOptions`, t("Download modifier options file"))}
              {posButton(`/api/pos/foodics/export?brandId=${id}&file=products`, t("Download products file"), true)}
            </div>
          </>
        )}
        {done && format !== "excel" && <Notice kind={done.kind}>{done.text}</Notice>}
        {posFormat && !!unmatched.data?.unmatched.length && <UnmatchedPrices rows={unmatched.data.unmatched} />}
        {format === "excel" && (
          <>
            <p className="muted">{t("Every dish of the master catalog with its sections, descriptions, master price and options, in the same columns as the import template. Edit it and import it back on the Import page.")}</p>
            <div className="row-end">
              <a className="button primary" href={`/api/brands/${id}/menu-sheet`} download>
                {t("Download Excel sheet")}
              </a>
            </div>
          </>
        )}
      </section>
    </>
  );
}
