import type { CSSProperties } from "react";
import { texture } from "@menu/core";
import type { Branding, DesignDraft } from "../api";
import { t } from "../i18n";
import { MediaPicker, mediaSrc } from "./MediaLibrary";

type Kind = Branding["background"]["kind"];
const KINDS: { kind: Kind; label: string; hint: string }[] = [
  { kind: "plain", label: "Plain", hint: "Flat color." },
  { kind: "paper", label: "Warm paper", hint: "A faint speckle, like menu card stock." },
  { kind: "grain", label: "Subtle grain", hint: "Fine noise that softens flat color." },
  { kind: "image", label: "Custom image", hint: "Your own background picture." },
];

/**
 * Page surface (Shape & depth tab): plain, warm paper, subtle grain or a custom image, each shown
 * as a swatch in the brand's light and dark page colors. Textures stay faint on purpose; dark mode
 * gets light specks, like charcoal stock.
 */
export function SurfaceCard({ brandId, draft, setBranding }: { brandId: string; draft: DesignDraft; setBranding: (b: Partial<Branding>) => void }) {
  const b = draft.branding;
  const bg = b.background;
  const swatch = (kind: Kind, scheme: "light" | "dark"): CSSProperties => {
    const color = (scheme === "dark" ? (b.dark ?? b.light) : b.light).bg;
    const tex = kind === "paper" || kind === "grain" ? texture(kind, scheme === "dark" && b.dark ? "dark" : "light") : null;
    const image = kind === "image" && bg.kind === "image" && bg.imageUrl ? `url("${bg.imageUrl}") center/cover` : null;
    return { background: [image, tex, color].filter(Boolean).join(",") };
  };
  return (
    <section className="card">
      <h2>{t("Page surface")}</h2>
      <p className="muted small">{t("A quiet material under the menu. Each swatch shows your light and dark page colors.")}</p>
      <div className="surface-picks" role="radiogroup" aria-label={t("Page surface")}>
        {KINDS.map((k) => (
          <button
            key={k.kind}
            role="radio"
            aria-checked={bg.kind === k.kind}
            className={`surface-pick${bg.kind === k.kind ? " on" : ""}`}
            onClick={() => setBranding({ background: k.kind === "image" ? { kind: "image", imageUrl: bg.kind === "image" ? bg.imageUrl : "" } : { kind: k.kind } })}
          >
            <span className="surface-swatch">
              <span style={swatch(k.kind, "light")} />
              <span style={swatch(k.kind, "dark")} />
            </span>
            <strong className="small">{t(k.label)}</strong>
            <span className="muted small">{t(k.hint)}</span>
          </button>
        ))}
      </div>
      {bg.kind === "image" && (
        <div className="image-field">
          {bg.imageUrl.startsWith("/media/") ? (
            <span className="image-chosen">
              <img src={mediaSrc(bg.imageUrl)} alt="" />
              <span className="small">{t("Uploaded image")}</span>
              <button type="button" className="ghost" onClick={() => setBranding({ background: { kind: "image", imageUrl: "" } })}>
                {t("Remove")}
              </button>
            </span>
          ) : (
            <label>
              {t("Background image link (https)")}
              <input type="url" value={bg.imageUrl} onChange={(e) => setBranding({ background: { kind: "image", imageUrl: e.target.value.trim() } })} />
            </label>
          )}
          <MediaPicker brandId={brandId} folder="backgrounds" onPick={(u) => setBranding({ background: { kind: "image", imageUrl: u } })} />
        </div>
      )}
    </section>
  );
}
