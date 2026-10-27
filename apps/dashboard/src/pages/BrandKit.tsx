import { useEffect, useState } from "react";
import { useParams } from "react-router";
import { FONTS, fontById, KIT_FONT_ROLES, KIT_LIMITS, type BrandKit, type KitFonts, type KitPalette } from "@menu/core";
import { api, get, type BrandKitState, type DesignState } from "../api";
import { useOrg } from "../Shell";
import { useConfirm } from "../Confirm";
import { ColorField } from "../ColorPicker";
import { Select } from "../Select";
import { Loading, Notice, useAction, useLoad } from "../ui";
import { nm, t } from "../i18n";
import { MediaLibraryCard } from "./MediaLibrary";

const ROLE_LABEL: Record<keyof KitFonts, string> = {
  display: "English headings",
  body: "English text",
  displayAr: "Arabic headings",
  bodyAr: "Arabic text",
};
const SAMPLE = {
  en: "Charcoal grills · Kofta, lamb chops and grilled chicken",
  ar: "مشويات على الفحم · كفتة، ريش ضاني وفراخ مشوية",
};
/** The menu's main colours, offered as a first palette. */
const MENU_COLORS = [
  ["accent", "Accent"],
  ["highlight", "Highlight"],
  ["deep", "Deep"],
  ["bg", "Background"],
  ["ink", "Text"],
] as const;

const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const same = (a: BrandKit, b: BrandKit) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Branding: the brand kit. Logos, colour palettes and fonts kept in one place, so Menu Design picks
 * from them instead of retyping hex codes. Nothing here changes a menu by itself.
 */
export function BrandKitPage() {
  const { brandId } = useParams();
  const { brands } = useOrg();
  const brand = brands.find((b) => b.id === brandId);
  const ask = useConfirm();
  const state = useLoad(() => get<BrandKitState>(`/brands/${brandId}/brand-kit`), [brandId]);
  const design = useLoad(() => get<DesignState>(`/brands/${brandId}/design`), [brandId]);
  const [kit, setKit] = useState<BrandKit | null>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  useEffect(() => setKit(state.data?.kit ?? null), [state.data]);
  // The chosen fonts, so each sample shows in its font.
  const ids = [...new Set(Object.values(kit?.fonts ?? {}).filter((id): id is string => !!id && !!fontById(id)))];
  const fontHref = ids.length ? `https://fonts.googleapis.com/css2?${ids.map((id) => `family=${fontById(id)!.google}`).join("&")}&display=swap` : null;
  useEffect(() => {
    if (!fontHref || document.querySelector(`link[data-font-href="${CSS.escape(fontHref)}"]`)) return;
    const l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = fontHref;
    l.dataset.fontHref = fontHref;
    document.head.append(l);
  }, [fontHref]);

  if (state.error) return <Notice kind="error">{state.error}</Notice>;
  if (!state.data || !kit) return <Loading what={t("the brand kit")} />;
  const { canEdit, logosInUse } = state.data;
  const dirty = !same(kit, state.data.kit);

  const edit = (next: BrandKit) => {
    setSaved(false);
    setKit(next);
  };
  const setPalette = (id: string, change: Partial<KitPalette>) =>
    edit({
      ...kit,
      palettes: kit.palettes.map((p) => (p.id === id ? { ...p, ...change } : p)),
    });
  const save = async () => {
    const res = await run(() => api<{ kit: BrandKit }>("PUT", `/brands/${brandId}/brand-kit`, kit));
    if (res) {
      state.setData({ ...state.data!, kit: res.kit });
      setSaved(true);
    }
  };
  const fromMenu = () => {
    const light = design.data!.design.branding.light;
    edit({
      ...kit,
      palettes: [
        ...kit.palettes,
        {
          id: newId(),
          name: t("Menu colours"),
          colors: MENU_COLORS.map(([k, label]) => ({
            name: t(label),
            hex: light[k].toUpperCase(),
          })),
        },
      ],
    });
  };
  const fromMenuFonts = () => {
    const f = design.data!.design.branding.fonts;
    edit({
      ...kit,
      fonts: {
        display: f.display,
        body: f.body,
        displayAr: f.displayAr ?? (fontById(f.display)?.arabic ? f.display : null),
        bodyAr: f.bodyAr ?? (fontById(f.body)?.arabic ? f.body : null),
      },
    });
  };
  const logoLabels = Object.fromEntries(
    (
      [
        ["main", "Main logo"],
        ["dark", "Dark logo"],
        ["icon", "Icon"],
      ] as const
    ).flatMap(([k, label]) => (logosInUse[k] ? [[logosInUse[k], t(label)]] : [])),
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Branding")}</h1>
          <p className="muted">
            {t("{brand}: logos, colour palettes and fonts in one place. Menu Design picks from them; guests see nothing until a design uses them and is published.", { brand: brand ? nm(brand) : "" })}
          </p>
        </div>
        {canEdit && (
          <div className="row-end inline">
            {saved && !dirty && <span className="muted small">{t("Saved")}</span>}
            {dirty && (
              <button className="ghost" disabled={busy} onClick={() => edit(state.data!.kit)}>
                {t("Discard changes")}
              </button>
            )}
            <button className="primary" disabled={busy || !dirty} onClick={() => void save()}>
              {t("Save brand kit")}
            </button>
          </div>
        )}
      </div>
      <Notice kind="error">{error}</Notice>

      <div className="design-editor kit">
        <MediaLibraryCard brandId={brandId!} only="logos" labels={logoLabels} />

        <section className="card">
          <div className="card-head">
            <h2>{t("Colour palettes")}</h2>
            {canEdit && (
              <div className="row-end inline">
                {design.data && (
                  <button className="ghost" onClick={fromMenu} disabled={kit.palettes.length >= KIT_LIMITS.palettes}>
                    {t("Add the menu's colours")}
                  </button>
                )}
                <button
                  className="ghost"
                  disabled={kit.palettes.length >= KIT_LIMITS.palettes}
                  onClick={() =>
                    edit({
                      ...kit,
                      palettes: [
                        ...kit.palettes,
                        {
                          id: newId(),
                          name: t("New palette"),
                          colors: [{ name: "", hex: "#D2643A" }],
                        },
                      ],
                    })
                  }
                >
                  {t("New palette")}
                </button>
              </div>
            )}
          </div>
          <p className="muted small">{t("Every colour here shows as a swatch in Menu Design's colour pickers.")}</p>
          {!kit.palettes.length && <p className="muted small">{t("No palettes yet.")}</p>}
          {kit.palettes.map((p) => (
            <div key={p.id} className="kit-palette">
              <div className="card-head">
                <input
                  className="kit-palette-name"
                  aria-label={t("Palette name")}
                  value={p.name}
                  maxLength={KIT_LIMITS.name}
                  disabled={!canEdit}
                  onChange={(e) => setPalette(p.id, { name: e.target.value })}
                />
                {canEdit && (
                  <button
                    className="ghost"
                    onClick={async () => {
                      if (
                        await ask({
                          title: t("Remove this palette?"),
                          body: t("Menus already using these colours keep them."),
                          confirmLabel: t("Remove"),
                          danger: true,
                        })
                      )
                        edit({
                          ...kit,
                          palettes: kit.palettes.filter((x) => x.id !== p.id),
                        });
                    }}
                  >
                    {t("Remove palette")}
                  </button>
                )}
              </div>
              <ul className="kit-colors">
                {p.colors.map((c, i) => {
                  const setColor = (change: Partial<typeof c>) =>
                    setPalette(p.id, {
                      colors: p.colors.map((x, j) => (j === i ? { ...x, ...change } : x)),
                    });
                  return (
                    <li key={i} className="kit-color">
                      {canEdit ? (
                        <ColorField label={c.name || t("Colour")} value={c.hex} onChange={(hex) => setColor({ hex })} />
                      ) : (
                        <span className="color-chip">
                          <span className="color-dot" style={{ background: c.hex }} />
                          <bdi dir="ltr" className="color-hex">
                            {c.hex}
                          </bdi>
                        </span>
                      )}
                      <input
                        aria-label={t("Colour name")}
                        placeholder={t("Name, e.g. Ember")}
                        value={c.name}
                        maxLength={KIT_LIMITS.name}
                        disabled={!canEdit}
                        onChange={(e) => setColor({ name: e.target.value })}
                      />
                      {canEdit && (
                        <button
                          className="ghost icon"
                          aria-label={t("Remove colour")}
                          title={t("Remove colour")}
                          onClick={() =>
                            setPalette(p.id, {
                              colors: p.colors.filter((_, j) => j !== i),
                            })
                          }
                        >
                          ×
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {canEdit && p.colors.length < KIT_LIMITS.colors && (
                <button
                  className="ghost"
                  onClick={() =>
                    setPalette(p.id, {
                      colors: [...p.colors, { name: "", hex: p.colors.at(-1)?.hex ?? "#D2643A" }],
                    })
                  }
                >
                  {t("Add colour")}
                </button>
              )}
            </div>
          ))}
        </section>

        <section className="card">
          <div className="card-head">
            <h2>{t("Fonts")}</h2>
            {canEdit && design.data && (
              <button className="ghost" onClick={fromMenuFonts}>
                {t("Use the menu's fonts")}
              </button>
            )}
          </div>
          <p className="muted small">{t("The brand's typefaces. Menu Design lists them first and can apply them in one step.")}</p>
          <div className="grid-2">
            {KIT_FONT_ROLES.map((role) => {
              const arabic = role.endsWith("Ar");
              const id = kit.fonts[role];
              return (
                <label key={role}>
                  {t(ROLE_LABEL[role])}
                  <Select
                    value={id ?? ""}
                    disabled={!canEdit}
                    onChange={(e) =>
                      edit({
                        ...kit,
                        fonts: { ...kit.fonts, [role]: e.target.value || null },
                      })
                    }
                  >
                    <option value="">{t("Not chosen")}</option>
                    {FONTS.filter((f) => (arabic ? f.arabic : f.latin || f.id === id)).map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.family}
                      </option>
                    ))}
                  </Select>
                  {id && (
                    <span className="type-sample kit-sample" lang={arabic ? "ar" : "en"} dir={arabic ? "rtl" : "ltr"} style={{ fontFamily: fontById(id)?.stack }}>
                      {arabic ? SAMPLE.ar : SAMPLE.en}
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        </section>
      </div>
    </>
  );
}
