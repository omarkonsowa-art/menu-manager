import type { ReactNode } from "react";
import type { Branding, DesignDraft, GuestFeatures } from "@menu/core";
import { t, tn } from "../i18n";

type Key = keyof GuestFeatures;

const FEATURES: [Key, string, string][] = [
  ["search", "Search", "Guests can search dishes by name or description."],
  ["order", "My Order (طلبي)", "Guests can save dishes, with sizes and quantities, to show their waiter. This does not send an order to the kitchen."],
  ["favorites", "Favorites", "Guests can heart dishes and see only those. Saved on their phone, across the brand's branches."],
  ["diets", "Diet filters", "Chips such as Vegetarian or Vegan that show only matching dishes. They appear only when dishes carry those tags."],
  ["language", "Language switch", "The EN / عربي switch in the header. Off, pick below which language guests get."],
];

/**
 * Guest features as tiles: a small sketch of where each one sits on the guest page, its name and
 * what it does, and a switch. A feature that is off fades its sketch so the page reads at a glance.
 */
export function GuestFeaturesCard({ draft, setBranding, openComponents }: { draft: DesignDraft; setBranding: (b: Partial<Branding>) => void; openComponents: () => void }) {
  const on = (k: Key) => draft.branding.features?.[k] !== false;
  const count = FEATURES.filter(([k]) => on(k)).length;
  return (
    <section className="card">
      <div className="card-head">
        <h2>{t("Guest features")}</h2>
        <span className="muted small">{tn(count, "{n} of 5 on", "{n} of 5 on")}</span>
      </div>
      <div className="feature-tiles">
        {FEATURES.map(([k, label, hint]) => (
          <label key={k} className={`feature-tile${on(k) ? " on" : ""}`}>
            <svg viewBox="0 0 64 40" aria-hidden>
              {SKETCH[k]}
            </svg>
            <span className="feature-text">
              <strong>{t(label)}</strong>
              <span className="muted small">{t(hint)}</span>
            </span>
            <input type="checkbox" role="switch" className="switch" checked={on(k)} onChange={(e) => setBranding({ features: { ...draft.branding.features, [k]: e.target.checked } })} />
          </label>
        ))}
      </div>
      {!on("language") && (
        <div className="field-row feature-language">
          <span className="field-label">{t("Menu language")}</span>
          <div className="segmented small-seg" role="group" aria-label={t("Menu language")}>
            {(
              [
                [null, "Phone's language"],
                ["ar", "Arabic"],
                ["en", "English"],
              ] as const
            ).map(([v, label]) => (
              <button key={label} className={(draft.branding.menuLanguage ?? null) === v ? "on" : ""} aria-pressed={(draft.branding.menuLanguage ?? null) === v} onClick={() => setBranding({ menuLanguage: v })}>
                {t(label)}
              </button>
            ))}
          </div>
          <span className="muted small">{t("With the switch off, every guest gets this language. Phone's language follows each guest's phone.")}</span>
        </div>
      )}
      <p className="muted small">{t("All are on unless you switch them off. Guests see the change once you publish the design.")}</p>
      <p className="muted small">
        {t("Whether the section bar stays at the top while guests scroll is under Components.")}{" "}
        <button className="link" onClick={openComponents}>
          {t("Open Components")}
        </button>
      </p>
    </section>
  );
}

const ink = { className: "ink" };
const soft = { className: "soft" };
const hl = { className: "hl" };
const dish = (y: number) => (
  <g key={y}>
    <rect x="6" y={y} width="9" height="9" rx="2" {...soft} />
    <rect x="19" y={y + 1} width="22" height="3" rx="1.5" {...ink} />
    <rect x="19" y={y + 5.5} width="14" height="2.5" rx="1.25" {...soft} />
  </g>
);

/** Where each feature sits on the guest page, drawn in the feature's accent. */
const SKETCH: Record<Key, ReactNode> = {
  search: (
    <>
      <rect x="6" y="5" width="52" height="10" rx="5" className="frame" />
      <circle cx="12.5" cy="10" r="2.6" className="hl-line" />
      <path d="M14.4 11.9 16.5 14" className="hl-line" />
      <rect x="19" y="8.8" width="18" height="2.5" rx="1.25" {...soft} />
      {dish(20)}
    </>
  ),
  order: (
    <>
      {dish(5)}
      {dish(18)}
      <rect x="34" y="29" width="25" height="8" rx="4" {...hl} />
      <rect x="39" y="31.8" width="11" height="2.4" rx="1.2" className="on-hl" />
      <circle cx="56" cy="29" r="3.2" className="badge" />
    </>
  ),
  favorites: (
    <>
      {dish(6)}
      {dish(22)}
      <path d="M52 8.6c-1-1.9-4-1.6-4 .8 0 1.8 2.2 3.2 4 4.6 1.8-1.4 4-2.8 4-4.6 0-2.4-3-2.7-4-.8Z" {...hl} />
      <path d="M52 24.6c-1-1.9-4-1.6-4 .8 0 1.8 2.2 3.2 4 4.6 1.8-1.4 4-2.8 4-4.6 0-2.4-3-2.7-4-.8Z" className="hl-line" />
    </>
  ),
  diets: (
    <>
      <rect x="6" y="5" width="16" height="7" rx="3.5" {...hl} />
      <rect x="25" y="5" width="14" height="7" rx="3.5" className="frame" />
      <rect x="42" y="5" width="16" height="7" rx="3.5" className="frame" />
      {dish(18)}
      <path d="M50 22c-4 0-5 3-5 5 2 0 5-1 5-5Z" {...hl} />
    </>
  ),
  language: (
    <>
      <rect x="4" y="4" width="56" height="14" rx="2" className="band" />
      <rect x="9" y="9" width="16" height="4" rx="2" className="on-band" />
      <rect x="38" y="7.5" width="18" height="7" rx="3.5" className="on-band" />
      <rect x="39" y="8.5" width="8" height="5" rx="2.5" {...hl} />
      {dish(24)}
    </>
  ),
};
