import { LOGO_HEIGHT, LOGO_PADDING, type LogoSettings } from "@menu/core";
import { api, type Branding, type DesignDraft } from "../api";
import { t } from "../i18n";
import { MediaPicker, mediaSrc } from "./MediaLibrary";

type Slot = "main" | "dark" | "icon";

const assetSrc = mediaSrc;

/**
 * Brand Assets: the main logo, a version for dark colors and a square icon, each shown on the header
 * band in light and in dark colors, plus where the logo sits in the header. Uploads reuse the logo
 * upload (PNG, JPG or WebP up to 2 MB); everything stays in the design draft until Publish design.
 */
export function BrandAssets(props: {
  brandId: string;
  draft: DesignDraft;
  setBranding: (b: Partial<Branding>) => void;
  edit: (next: DesignDraft) => void;
  busy: boolean;
  run: <T>(fn: () => Promise<T>) => Promise<T | undefined>;
}) {
  const { draft, setBranding } = props;
  const b = draft.branding;
  const lg: LogoSettings = b.logo ?? {};
  // Drop settings back at their default, and store nothing when every setting is.
  const setLogo = (patch: Partial<LogoSettings>) => {
    const next: LogoSettings = { ...lg, ...patch };
    for (const k of Object.keys(next) as (keyof LogoSettings)[]) {
      const v = next[k];
      if (v == null || v === "" || (k === "align" && v === "left") || (k === "height" && v === LOGO_HEIGHT.default) || (k === "padding" && v === 0)) delete next[k];
    }
    setBranding({ logo: Object.keys(next).length ? next : null });
  };
  const urlOf = (s: Slot) => (s === "main" ? b.logoUrl : s === "dark" ? lg.darkUrl : lg.iconUrl) ?? null;
  const setUrl = (s: Slot, url: string | null) => (s === "main" ? setBranding({ logoUrl: url }) : setLogo(s === "dark" ? { darkUrl: url } : { iconUrl: url }));
  // A first logo upload also switches a brand-name header to the logo, as staff expect.
  const uploadedMain = (url: string) => props.edit({ ...draft, layout: { ...draft.layout, header: draft.layout.header === "wordmark" ? "logo" : draft.layout.header }, branding: { ...b, logoUrl: url } });
  const bands = { light: b.light.deep, dark: b.dark?.deep ?? null };

  return (
    <>
      <section className="card">
        <h2>{t("Logos and icon")}</h2>
        <p className="muted small">{t("Each image is shown on the header band in your light and dark colors, the way guests see it. PNG, JPG or WebP, up to 2 MB. A logo with a transparent background works best.")}</p>
        <div className="assets">
          <AssetSlot
            title={t("Main logo")}
            hint={t("Shown in the menu header.")}
            url={urlOf("main")}
            shown={bands.dark && lg.darkUrl ? ["light"] : ["light", "dark"]}
            bands={bands}
            onChange={(u) => setUrl("main", u)}
            onUpload={uploadedMain}
            {...props}
          />
          <AssetSlot
            title={t("Logo for dark colors")}
            hint={bands.dark ? t("Optional. Shown instead of the main logo whenever the menu is dark.") : t("Optional. Your colors have no dark version yet, so the main logo always shows.")}
            url={urlOf("dark")}
            shown={["dark"]}
            bands={bands}
            onChange={(u) => setUrl("dark", u)}
            {...props}
          />
          <AssetSlot
            title={t("Icon")}
            hint={t("Optional. A square brand mark for the browser tab and the phone's home screen.")}
            url={urlOf("icon")}
            shown={[]}
            bands={bands}
            square
            onChange={(u) => setUrl("icon", u)}
            {...props}
          />
        </div>
      </section>
      <section className="card">
        <h2>{t("Logo in the header")}</h2>
        {draft.layout.header === "wordmark" && <p className="muted small">{t("The header shows the brand name. Choose Logo or Logo and name under Layout to show the logo.")}</p>}
        <div className="field-row">
          <span className="field-label">{t("Position")}</span>
          <div className="segmented small-seg" role="group" aria-label={t("Position")}>
            {(
              [
                ["left", t("Left")],
                ["center", t("Center")],
                ["right", t("Right")],
              ] as const
            ).map(([v, label]) => (
              <button key={v} className={(lg.align ?? "left") === v ? "on" : ""} aria-pressed={(lg.align ?? "left") === v} onClick={() => setLogo({ align: v })}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid-2">
          <label>
            {t("Largest height ({n}px)", { n: lg.height ?? LOGO_HEIGHT.default })}
            <input type="range" min={LOGO_HEIGHT.min} max={LOGO_HEIGHT.max} step={4} value={lg.height ?? LOGO_HEIGHT.default} onChange={(e) => setLogo({ height: Number(e.target.value) })} />
          </label>
          <label>
            {t("Clear space around it ({n}px)", { n: lg.padding ?? 0 })}
            <input type="range" min={0} max={LOGO_PADDING.max} step={2} value={lg.padding ?? 0} onChange={(e) => setLogo({ padding: Number(e.target.value) })} />
          </label>
        </div>
        <p className="muted small">{t("The logo keeps its proportions and is never cropped.")}</p>
      </section>
    </>
  );
}

function AssetSlot(props: {
  brandId: string;
  title: string;
  hint: string;
  url: string | null;
  /** Which header bands to preview the image on. None: a square tile (the icon). */
  shown: ("light" | "dark")[];
  bands: { light: string; dark: string | null };
  square?: boolean;
  busy: boolean;
  run: <T>(fn: () => Promise<T>) => Promise<T | undefined>;
  onChange: (url: string | null) => void;
  onUpload?: (url: string) => void;
}) {
  const { url, busy } = props;
  const uploaded = url?.startsWith("/media/") ?? false;
  const bands = props.shown.filter((s) => s === "light" || props.bands.dark) as ("light" | "dark")[];
  return (
    <div className="asset">
      <div className="asset-head">
        <strong>{props.title}</strong>
        <span className="muted small">{props.hint}</span>
      </div>
      <div className="asset-previews">
        {props.square ? (
          <span className="asset-icon">{url ? <img src={assetSrc(url)} alt="" /> : <span className="muted small">{t("None")}</span>}</span>
        ) : (
          bands.map((s) => (
            <span key={s} className="asset-band" style={{ background: s === "light" ? props.bands.light : props.bands.dark! }} title={s === "light" ? t("Light colors") : t("Dark colors")}>
              {url ? <img src={assetSrc(url)} alt="" /> : <span className="small">{t("None")}</span>}
              <span className="asset-tag">{s === "light" ? t("Light") : t("Dark")}</span>
            </span>
          ))
        )}
      </div>
      <div className="asset-actions">
        <label className="button asset-upload">
          {url ? t("Replace") : t("Upload")}
          <input
            type="file"
            hidden
            accept="image/png,image/jpeg,image/webp"
            disabled={busy}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              const form = new FormData();
              form.append("logo", file);
              const r = await props.run(() => api<{ logoUrl: string }>("POST", `/brands/${props.brandId}/logo`, form));
              if (r) (props.onUpload ?? props.onChange)(r.logoUrl);
            }}
          />
        </label>
        <MediaPicker brandId={props.brandId} folder="logos" disabled={busy} onPick={(u) => (props.onUpload ?? props.onChange)(u)} />
        {url && (
          <button className="ghost" onClick={() => props.onChange(null)}>
            {t("Remove")}
          </button>
        )}
        <input
          type="url"
          aria-label={t("Image link (https)")}
          placeholder={uploaded ? t("Uploaded image") : t("Or paste an https link")}
          value={uploaded ? "" : (url ?? "")}
          onChange={(e) => props.onChange(e.target.value.trim() || null)}
        />
      </div>
    </div>
  );
}
