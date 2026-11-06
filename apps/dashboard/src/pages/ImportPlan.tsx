import { useState } from "react";
import type { Localized } from "@menu/core";
import { get, type ImportMode, type ImportPlan } from "../api";
import { nm, t, tn } from "../i18n";
import { Notice, useLoad } from "../ui";

const MODES: { mode: ImportMode; label: string; hint: string }[] = [
  { mode: "merge", label: "Add and update", hint: "Adds new dishes and sections and updates dishes already here. Nothing is taken out and nothing is reordered." },
  { mode: "update", label: "Update only", hint: "Only updates dishes already in the catalog: names, descriptions, prices and options. Adds nothing and leaves sections alone." },
  { mode: "replace", label: "Replace sections", hint: "Each section in the file ends up exactly as the file lists it: dishes it doesn't list are taken out of that section. Sections not in the file are left alone." },
];

const ln = (x: Localized) => nm({ nameEn: x.en, nameAr: x.ar });

/**
 * How a reviewed sheet will change the catalog, before anything changes: the mode, then every dish,
 * section, placement and option it adds, updates or takes out, with the branches whose drafts change.
 * Taking anything out has to be ticked off before the Accept button works.
 */
export function ImportPlanReview({ jobId, busy, canAccept, onAccept, onDiscard }: { jobId: string; busy: boolean; canAccept: boolean; onAccept: (mode: ImportMode, confirmRemovals: boolean) => void; onDiscard: () => void }) {
  const [mode, setMode] = useState<ImportMode>("merge");
  const [confirmed, setConfirmed] = useState(false);
  const plan = useLoad(() => get<ImportPlan>(`/imports/${jobId}/plan?mode=${mode}`), [jobId, mode]);
  const p = plan.data?.mode === mode ? plan.data : null;
  const branchName = new Map((p?.branches ?? []).map((b) => [b.id, ln(b.name)]));
  const where = (ids: string[]) => (ids.length ? ids.map((id) => branchName.get(id) ?? id).join(t(", ")) : t("not on any branch yet"));
  const nothing = p && !p.dishes.added.length && !p.dishes.updated.length && !p.sections.added.length && !p.sections.renamed.length && !p.placements.added.length && !p.placements.removed.length && !p.placements.reordered.length && !p.options.added.length && !p.options.changed.length && !p.options.removed.length;

  return (
    <div className="stack import-plan">
      <fieldset className="import-modes">
        <legend>{t("How should this file change the catalog?")}</legend>
        {MODES.map((m) => (
          <label key={m.mode} className="check">
            <input
              type="radio"
              name="import-mode"
              checked={mode === m.mode}
              onChange={() => {
                setMode(m.mode);
                setConfirmed(false);
              }}
            />
            <span>
              <strong>{t(m.label)}</strong>
              <br />
              <small className="muted">{t(m.hint)}</small>
            </span>
          </label>
        ))}
      </fieldset>

      <h3>{t("What accepting changes")}</h3>
      {plan.error && <Notice kind="error">{plan.error}</Notice>}
      {!p ? (
        <p className="muted">{t("Working out the changes…")}</p>
      ) : nothing ? (
        <p className="muted">{t("Nothing in the catalog changes: every dish in the file is already here as it is.")}</p>
      ) : (
        <>
          <p>
            {(
              [
                [p.dishes.added.length, "{n} new dish", "{n} new dishes"],
                [p.dishes.updated.length, "{n} dish updated", "{n} dishes updated"],
                [p.dishes.unchanged, "{n} unchanged", "{n} unchanged"],
                [p.placements.added.length, "{n} placement added", "{n} placements added"],
                [p.placements.removed.length, "{n} placement taken out", "{n} placements taken out"],
              ] as const
            )
              .filter(([n]) => n > 0)
              .map(([n, one, many]) => tn(n, one, many))
              .join(t(", "))}
          </p>
          <p className="muted small">
            {p.branches.length
              ? t("Branch drafts that change: {branches}. Guests see nothing until each branch is published.", { branches: p.branches.map((b) => ln(b.name)).join(t(", ")) })
              : t("No branch draft changes: these dishes aren't switched on at any branch yet.")}
          </p>

          {(p.placements.removed.length > 0 || p.options.removed.length > 0) && (
            <section className="plan-group plan-removed">
              <h4>{t("Taken out")}</h4>
              <ul>
                {p.placements.removed.map((x, i) => (
                  <li key={`p${i}`}>
                    {t("{dish} leaves {section}", { dish: ln(x.dish), section: ln(x.section) })} <small className="muted">· {where(x.branches)}</small>
                  </li>
                ))}
                {p.options.removed.map((x, i) => (
                  <li key={`o${i}`}>
                    {t("{option} is removed from {dish}", { option: ln(x.option), dish: ln(x.dish) })} <small className="muted">· {where(x.branches)}</small>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {(p.dishes.added.length > 0 || p.sections.added.length > 0 || p.placements.added.length > 0 || p.options.added.length > 0) && (
            <details className="plan-group" open={p.dishes.added.length + p.placements.added.length <= 10}>
              <summary>{t("Added")}</summary>
              <ul>
                {p.sections.added.map((s, i) => (
                  <li key={`s${i}`}>{t("New section: {section}", { section: ln(s) })}</li>
                ))}
                {p.dishes.added.map((d, i) => (
                  <li key={`d${i}`}>{t("New dish: {dish}", { dish: ln(d.name) })}</li>
                ))}
                {p.placements.added.map((x, i) => (
                  <li key={`p${i}`}>
                    {t("{dish} goes into {section}", { dish: ln(x.dish), section: ln(x.section) })} <small className="muted">· {where(x.branches)}</small>
                  </li>
                ))}
                {p.options.added.map((x, i) => (
                  <li key={`o${i}`}>
                    {t("{option} is added to {dish}", { option: ln(x.option), dish: ln(x.dish) })} <small className="muted">· {where(x.branches)}</small>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {(p.dishes.updated.length > 0 || p.sections.renamed.length > 0 || p.placements.reordered.length > 0 || p.options.changed.length > 0) && (
            <details className="plan-group" open={p.dishes.updated.length <= 10}>
              <summary>{t("Updated")}</summary>
              <ul>
                {p.dishes.updated.map((d, i) => (
                  <li key={`d${i}`}>
                    {d.price ? t("{dish}: price {from} → {to}", { dish: ln(d.name), from: money(d.price.from), to: money(d.price.to) }) : t("{dish}: name or description", { dish: ln(d.name) })}{" "}
                    <small className="muted">· {where(d.branches)}</small>
                  </li>
                ))}
                {p.options.changed.map((x, i) => (
                  <li key={`o${i}`}>
                    {t("{option} on {dish}: {from} → {to}", { option: ln(x.option), dish: ln(x.dish), from: money(x.from ?? null), to: money(x.to ?? null) })} <small className="muted">· {where(x.branches)}</small>
                  </li>
                ))}
                {p.sections.renamed.map((s, i) => (
                  <li key={`s${i}`}>{t("Section {from} is renamed {to}", { from: ln(s.from), to: ln(s.to) })}</li>
                ))}
                {p.placements.reordered.map((s, i) => (
                  <li key={`r${i}`}>{t("{section} follows the file's order", { section: ln(s) })}</li>
                ))}
              </ul>
            </details>
          )}

          {p.dishes.skipped.length > 0 && (
            <p className="muted small">
              {tn(p.dishes.skipped.length, "{n} dish in the file isn't in the catalog, so Update only leaves it out: {dishes}.", "{n} dishes in the file aren't in the catalog, so Update only leaves them out: {dishes}.", {
                dishes: p.dishes.skipped.map((d) => ln(d.name)).join(t(", ")),
              })}
            </p>
          )}

          {p.removals > 0 && (
            <label className="check">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              <span>{tn(p.removals, "I've checked the {n} thing taken out above.", "I've checked the {n} things taken out above.")}</span>
            </label>
          )}
        </>
      )}

      <div className="row-end">
        <button className="ghost" onClick={onDiscard}>
          {t("Discard")}
        </button>
        {canAccept ? (
          <button className="primary" disabled={busy || !p || (p.removals > 0 && !confirmed)} onClick={() => onAccept(mode, confirmed)}>
            {busy ? t("Importing…") : t("Accept into the draft")}
          </button>
        ) : (
          <span className="muted">{t("Someone who can edit the catalog and master prices must accept this import.")}</span>
        )}
      </div>
    </div>
  );
}

const money = (minor: number | null) => (minor === null ? t("no price") : (minor / 100).toLocaleString("en", { maximumFractionDigits: 2 }));
