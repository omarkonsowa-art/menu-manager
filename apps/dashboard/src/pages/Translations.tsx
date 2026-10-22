import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { missingTexts, type MissingText, type TextKind } from "@menu/core";
import { api, get, type AiBudget, type EditorCatalog } from "../api";
import { useConfirm } from "../Confirm";
import { useSession } from "../session";
import { Loading, Notice, useAction, useLoad } from "../ui";
import { locale, t, tn } from "../i18n";
import { liveCatalog, nameOf } from "./CatalogEditor";
import { normalize } from "../catalogModel";

type Show = "all" | "ar" | "en";
const SHOW: { key: Show; label: string }[] = [
  { key: "all", label: "All" },
  { key: "ar", label: "Missing Arabic" },
  { key: "en", label: "Missing English" },
];

const KIND_LABELS: Record<TextKind, string> = { name: "Dish name", description: "Description", section: "Section", group: "Choice group", option: "Choice" };

const keyOf = (m: { kind: TextKind; id: string; missing: string }) => `${m.kind}/${m.id}/${m.missing}`;

/** Texts sent to Claude in one go (the API's limit). */
const AI_BATCH = 150;

interface Estimate {
  count: number;
  cached: boolean;
  likelyMaxCredits: number;
  maxCredits: number;
  allowed: boolean;
  reasonCode: "job_limit" | "month_left" | null;
  remainingCredits: number;
}

/** AI use is shown in credits, never money, as on the Import page. */
const credits = (n: number) => tn(n, "{count} credit", "{count} credits", { count: n.toLocaleString(locale()) });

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
  const ask = useConfirm();
  // Suggestions spend AI credits, so they need the import right too, and AI set up on the server.
  const mayAi = mayEdit && can("import.run");
  const budget = useLoad(() => (mayAi ? get<AiBudget>(`/brands/${brandId}/imports/ai-budget`) : Promise.resolve(null)), [brandId, mayAi]);
  /** Boxes Claude filled that nobody has changed yet. */
  const [suggested, setSuggested] = useState<Set<string>>(new Set());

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
    setSuggested(new Set());
    await data.reload();
  };

  const type = (k: string, v: string) => {
    setEdits((x) => ({ ...x, [k]: v }));
    if (suggested.has(k)) setSuggested((s) => new Set([...s].filter((x) => x !== k)));
  };

  /** Ask Claude for the shown texts that have no translation typed yet, after showing what it may cost. */
  const suggest = async () => {
    const items = rows.filter((m) => !(edits[keyOf(m)] ?? "").trim()).slice(0, AI_BATCH).map(({ kind, id, missing }) => ({ kind, id, missing }));
    if (!items.length) return;
    setResult(null);
    const est = await run(() => api<Estimate>("POST", `/brands/${brandId}/translations/suggest`, { items, estimate: true }));
    if (!est) return;
    if (!est.allowed) {
      return setResult(
        est.reasonCode === "job_limit"
          ? t("These texts could use more credits than one request may. Filter the list down, then try again.")
          : t("Only {left} left this month, and these texts could use up to {max}.", { left: credits(est.remainingCredits), max: credits(est.likelyMaxCredits) }),
      );
    }
    const ok = await ask({
      title: tn(est.count, "Suggest {n} translation?", "Suggest {n} translations?"),
      body: est.cached
        ? t("These texts were translated before. Using that result uses no credits.")
        : t("Claude writes a suggestion for each one. Nothing is saved until you check them and press Save. Usually up to {likely}, never more than {max}. {left} left this month.", { likely: credits(est.likelyMaxCredits), max: credits(est.maxCredits), left: credits(est.remainingCredits) }),
      confirmLabel: t("Suggest translations"),
    });
    if (!ok) return;
    const r = await run(() => api<{ suggestions: { kind: TextKind; id: string; missing: string; text: string }[]; cost: { credits: number; cached: boolean } }>("POST", `/brands/${brandId}/translations/suggest`, { items }));
    if (!r) return;
    const keys = r.suggestions.map(keyOf);
    setEdits((x) => ({ ...x, ...Object.fromEntries(r.suggestions.filter((s) => !(x[keyOf(s)] ?? "").trim()).map((s) => [keyOf(s), s.text])) }));
    setSuggested((s) => new Set([...s, ...keys]));
    setResult(
      r.cost.cached
        ? tn(r.suggestions.length, "Filled in {n} suggestion from an earlier request, no credits used. Check it, change what's wrong, then save.", "Filled in {n} suggestions from an earlier request, no credits used. Check each one, change what's wrong, then save.")
        : tn(r.suggestions.length, "Claude suggested {n} translation for {cost}. Check it, change what's wrong, then save.", "Claude suggested {n} translations for {cost}. Check each one, change what's wrong, then save.", { cost: credits(r.cost.credits) }),
    );
    void budget.reload();
  };
  const aiOn = !!budget.data?.enabled;
  const toAsk = rows.filter((m) => !(edits[keyOf(m)] ?? "").trim()).length;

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
              <span className="spacer" />
              {aiOn && (
                <button disabled={busy || !toAsk} onClick={() => void suggest()} title={t("Paid from this month's AI credits. Up to {n} texts at a time.", { n: AI_BATCH })}>
                  {toAsk > AI_BATCH ? t("Suggest the first {n} with AI", { n: AI_BATCH }) : tn(toAsk, "Suggest {n} with AI", "Suggest {n} with AI")}
                </button>
              )}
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
                              <textarea rows={2} dir={m.missing === "ar" ? "rtl" : "ltr"} lang={m.missing} value={edits[k] ?? ""} disabled={!mayEdit} placeholder={m.missing === "ar" ? t("Arabic") : t("English")} aria-label={`${m.missing === "ar" ? t("Arabic") : t("English")}: ${m.have}`} onChange={(e) => type(k, e.target.value)} />
                            ) : (
                              <input dir={m.missing === "ar" ? "rtl" : "ltr"} lang={m.missing} value={edits[k] ?? ""} disabled={!mayEdit} placeholder={m.missing === "ar" ? t("Arabic") : t("English")} aria-label={`${m.missing === "ar" ? t("Arabic") : t("English")}: ${m.have}`} onChange={(e) => type(k, e.target.value)} />
                            )}
                            {suggested.has(k) && <small className="pill warn">{t("AI suggestion: check it")}</small>}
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
