import { useState } from "react";
import { useParams } from "react-router";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { Select } from "../Select";
import { nm, t } from "../i18n";

type Format = "excel" | "deyafa" | "foodics";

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
          <Select value={format} onChange={(e) => setFormat(e.target.value as Format)}>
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
              <a className="button primary" href={`/api/pos/deyafa/export?brandId=${id}`} download>
                {t("Download Deyafa file")}
              </a>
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
              <a className="button ghost" href={`/api/pos/foodics/export?brandId=${id}&file=priceTagOptions`} download>
                {t("Download price tag modifier options file")}
              </a>
              <a className="button ghost" href={`/api/pos/foodics/export?brandId=${id}&file=priceTagProducts`} download>
                {t("Download price tag products file")}
              </a>
              <a className="button ghost" href={`/api/pos/foodics/export?brandId=${id}&file=modifierOptions`} download>
                {t("Download modifier options file")}
              </a>
              <a className="button primary" href={`/api/pos/foodics/export?brandId=${id}&file=products`} download>
                {t("Download products file")}
              </a>
            </div>
          </>
        )}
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
