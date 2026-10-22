import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { missingTexts, type MissingText, type TextKind } from "@menu/core";
import { api, get, type EditorCatalog } from "../api";
import { useSession } from "../session";
import { Loading, Notice, useAction, useLoad } from "../ui";
import { t, tn } from "../i18n";
import { liveCatalog, nameOf } from "./CatalogEditor";
import { normalize } from "../catalogModel";

type Show = "all" | "ar" | "en";
const SHOW: { key: Show; label: string }[] = [
  { key: "all", label: "All" },
  { key: "ar", label: "Missing Arabic" },
  { key: "en", label: "Missing English" },
];

const KIND_LABELS: Record<TextKind, string> = { name: "Dish name", description: "Description", section: "Section", group: "Choice group", option: "Choice" };

const keyOf = (m: MissingText) => `${m.kind}/${m.id}/${m.missing}`;

/**
 * Every name and description in the brand's catalog that has only one language, with a box to type
 * the other. Deyafa items come in Arabic only, and a sheet may bring only English; guests reading
 * the missing language see the other one until it is filled. Saves to the draft like any catalog edit.
 */
export function Translations() {
  const { brandId } = useParams();
  const { can } = useSession();
  const data = useLoad(() => get<EditorCatalog>(`/brands/${brandId}/catalog/editor`), [brandId]);
  const [show, setShow] = useState<Show>("all");
  const [query, setQuery] = useState("");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [result, setResult] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const mayEdit = can("catalog.edit");

  const live = useMemo(() => data.data && liveCatalog(data.data), [data.data]);
  const missing = useMemo(() => (live ? missingTexts(live.products, live.categories) : []), [live]);
  /** Where each text sits, as people know it: the dish, and the group for a choice. */
  const where = useMemo(() => {
    const out = new Map<string, string>();
    for (const p of live?.products ?? []) {
      out.set(`name/${p.id}`, "");
      out.set(`description/${p.id}`, nameOf(p.name));
      for (const g of p.optionGroups) {
        out.set(`group/${g.id}`, nameOf(p.name));
        for (const o of g.options) out.set(`option/${o.id}`, `${nameOf(p.name)} · ${nameOf(g.name)}`);
      }
    }
    return out;
  }, [live]);

  const rows = useMemo(() => {
    const words = normalize(query).split(/\s+/).filter(Boolean);
    return missing.filter((m) => (show === "all" || m.missing === show) && words.every((w) => normalize(`${m.have} ${where.get(`${m.kind}/${m.id}`) ?? ""}`).includes(w)));
  }, [missing, show, query, where]);

  if (data.error) return <Notice kind="error">{data.error}</Notice>;
  if (!data.data) return <Loading what={t("the catalog")} />;

  const nAr = missing.filter((m) => m.missing === "ar").length;
  const nEn = missing.length - nAr;
  const fills = missing.flatMap((m) => {
    const text = (edits[keyOf(m)] ?? "").trim();
    return text ? [{ kind: m.kind, id: m.id, missing: m.missing, text }] : [];
  });

  const save = async () => {
    const r = await run(() => api<{ filled: number; skipped: unknown[] }>("PUT", `/brands/${brandId}/translations`, { fills }));
    if (!r) return;
    setResult(
      r.skipped.length
        ? t("{filled} saved. {skipped} were already filled by someone else, so theirs was kept. Guests see the rest after each branch publishes.", { filled: r.filled, skipped: r.skipped.length })
        : tn(r.filled, "Saved {n} translation. Guests see it after each branch publishes.", "Saved {n} translations. Guests see them after each branch publishes."),
    );
    setEdits({});
    await data.reload();
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Translations")}</h1>
          <p className="muted">{t("Names and descriptions written in only one language. Until they are filled, guests reading the other language see this text instead.")}</p>
        </div>
      </div>
      <section className="card stack">
        {!missing.length ? (
          <p className="muted">{t("Every dish, section and choice has its name in both English and Arabic.")}</p>
        ) : (
          <>
            <p>
              {nAr > 0 && <strong>{tn(nAr, "{n} missing Arabic", "{n} missing Arabic")}</strong>}
              {nAr > 0 && nEn > 0 && " · "}
              {nEn > 0 && <strong>{tn(nEn, "{n} missing English", "{n} missing English")}</strong>}
            </p>
            <div className="filter-row">
              <input type="search" className="search" placeholder={t("Search items · English or عربي")} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t("Search items")} />
              <div className="segmented" role="group" aria-label={t("Show")}>
                {SHOW.map((f) => (
                  <button key={f.key} className={show === f.key ? "on" : ""} aria-pressed={show === f.key} onClick={() => setShow(f.key)}>
                    {t(f.label)}
                  </button>
                ))}
              </div>
            </div>
            {!rows.length && <p className="muted">{t("Nothing matches.")}</p>}
            {rows.length > 0 && (
              <div className="table-scroll">
                <table className="table translations">
                  <thead>
                    <tr>
                      <th>{t("What|text")}</th>
                      <th>{t("Written")}</th>
                      <th>{t("Translation")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((m) => {
                      const k = keyOf(m);
                      const context = where.get(`${m.kind}/${m.id}`);
                      return (
                        <tr key={k}>
                          <td>
                            {t(KIND_LABELS[m.kind])}
                            {context && <small className="muted block">{context}</small>}
                          </td>
                          <td dir={m.missing === "ar" ? "ltr" : "rtl"} lang={m.missing === "ar" ? "en" : "ar"}>
                            {m.have}
                          </td>
                          <td>
                            {m.kind === "description" ? (
                              <textarea rows={2} dir={m.missing === "ar" ? "rtl" : "ltr"} lang={m.missing} value={edits[k] ?? ""} disabled={!mayEdit} placeholder={m.missing === "ar" ? t("Arabic") : t("English")} aria-label={`${m.missing === "ar" ? t("Arabic") : t("English")}: ${m.have}`} onChange={(e) => setEdits((x) => ({ ...x, [k]: e.target.value }))} />
                            ) : (
                              <input dir={m.missing === "ar" ? "rtl" : "ltr"} lang={m.missing} value={edits[k] ?? ""} disabled={!mayEdit} placeholder={m.missing === "ar" ? t("Arabic") : t("English")} aria-label={`${m.missing === "ar" ? t("Arabic") : t("English")}: ${m.have}`} onChange={(e) => setEdits((x) => ({ ...x, [k]: e.target.value }))} />
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
        <Notice kind="error">{error}</Notice>
        <Notice kind="success">{result}</Notice>
        {mayEdit && missing.length > 0 && (
          <div className="row-end">
            <Link className="button ghost" to={`/brands/${brandId}/catalog`}>
              {t("Back to catalog")}
            </Link>
            <button className="ghost" disabled={busy || !Object.keys(edits).length} onClick={() => setEdits({})}>
              {t("Cancel")}
            </button>
            <button className="primary" disabled={busy || !fills.length} onClick={() => void save()}>
              {busy ? t("Saving…") : tn(fills.length, "Save {n} translation", "Save {n} translations")}
            </button>
          </div>
        )}
      </section>
    </>
  );
}
