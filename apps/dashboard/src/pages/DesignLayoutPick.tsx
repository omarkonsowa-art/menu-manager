import type { ReactNode } from "react";
import { t } from "../i18n";

/**
 * A layout choice drawn as small sketches of the guest page instead of a dropdown, so people pick
 * by what they see. The sketch is a picture of the option only; the label underneath names it.
 */
export function LayoutPick({ label, value, options, onChange }: { label: string; value: string; options: Record<string, string>; onChange: (v: string) => void }) {
  return (
    <div className="layout-pick">
      <span className="field-label">{t(label)}</span>
      <div className="layout-picks" role="radiogroup" aria-label={t(label)}>
        {Object.entries(options).map(([v, text]) => (
          <button key={v} type="button" role="radio" aria-checked={value === v} className={`layout-tile${value === v ? " on" : ""}`} onClick={() => onChange(v)}>
            <svg viewBox="0 0 64 40" aria-hidden>
              {SKETCH[v] ?? null}
            </svg>
            <span>{t(text)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

const ink = { className: "ink" };
const soft = { className: "soft" };
const row = (y: number, photo: boolean) => (
  <g key={y}>
    {photo && <rect x="6" y={y} width="10" height="10" rx="2" {...soft} />}
    <rect x={photo ? 20 : 6} y={y + 1} width="24" height="3" rx="1.5" {...ink} />
    <rect x={photo ? 20 : 6} y={y + 6} width="16" height="2.5" rx="1.25" {...soft} />
    {!photo && <rect x="50" y={y + 1} width="8" height="3" rx="1.5" {...ink} />}
  </g>
);

/** One sketch per option key; the keys are unique across the four layout choices. */
const SKETCH: Record<string, ReactNode> = {
  // Dishes
  list: [row(5, true), row(20, true)],
  grid: (
    <>
      <rect x="6" y="5" width="24" height="14" rx="2" {...soft} />
      <rect x="34" y="5" width="24" height="14" rx="2" {...soft} />
      <rect x="6" y="22" width="16" height="3" rx="1.5" {...ink} />
      <rect x="34" y="22" width="16" height="3" rx="1.5" {...ink} />
      <rect x="6" y="29" width="10" height="2.5" rx="1.25" {...soft} />
      <rect x="34" y="29" width="10" height="2.5" rx="1.25" {...soft} />
    </>
  ),
  compact: [row(4, false), row(15, false), row(26, false)],
  // Sections
  plain: (
    <>
      <rect x="6" y="5" width="22" height="4" rx="2" {...ink} />
      <rect x="6" y="14" width="52" height="1" {...soft} />
      {row(19, false)}
    </>
  ),
  cards: (
    <>
      <rect x="4" y="4" width="56" height="32" rx="3" className="frame" />
      <rect x="9" y="9" width="22" height="4" rx="2" {...ink} />
      <rect x="9" y="18" width="30" height="3" rx="1.5" {...soft} />
      <rect x="9" y="25" width="20" height="3" rx="1.5" {...soft} />
    </>
  ),
  covers: (
    <>
      <rect x="4" y="4" width="56" height="20" rx="3" {...soft} />
      <rect x="9" y="15" width="22" height="4" rx="2" className="on-photo" />
      {row(27, false)}
    </>
  ),
  // Header
  wordmark: (
    <>
      <rect x="4" y="6" width="56" height="18" rx="2" className="band" />
      <rect x="9" y="12" width="26" height="5" rx="2" className="on-photo" />
    </>
  ),
  logo: (
    <>
      <rect x="4" y="6" width="56" height="18" rx="2" className="band" />
      <circle cx="16" cy="15" r="5.5" className="on-photo" />
    </>
  ),
  both: (
    <>
      <rect x="4" y="6" width="56" height="18" rx="2" className="band" />
      <circle cx="14" cy="15" r="5" className="on-photo" />
      <rect x="23" y="12.5" width="22" height="5" rx="2" className="on-photo" />
    </>
  ),
  // Top banner
  carousel: (
    <>
      <rect x="4" y="6" width="50" height="20" rx="3" {...soft} />
      <rect x="57" y="6" width="5" height="20" rx="2" {...soft} />
      <circle cx="26" cy="32" r="1.6" {...ink} />
      <circle cx="31" cy="32" r="1.6" {...soft} />
      <circle cx="36" cy="32" r="1.6" {...soft} />
    </>
  ),
  static: <rect x="4" y="6" width="56" height="20" rx="3" {...soft} />,
  none: <rect x="4" y="6" width="56" height="20" rx="3" className="empty" />,
};
