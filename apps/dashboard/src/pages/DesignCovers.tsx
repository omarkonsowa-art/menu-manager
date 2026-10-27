import { get, type Branding, type Catalog, type DesignDraft } from "../api";
import { nm, t } from "../i18n";
import { useLoad } from "../ui";
import { MediaPicker, mediaSrc } from "./MediaLibrary";

/**
 * Section covers (Layout tab, shown with "Cover images"): one picture per menu section. A section
 * left empty uses its first dish photo on the menu, or a band in the brand's tile color.
 */
export function SectionCoversCard({ brandId, draft, setBranding }: { brandId: string; draft: DesignDraft; setBranding: (b: Partial<Branding>) => void }) {
  const catalog = useLoad(() => get<Catalog>(`/brands/${brandId}/catalog`), [brandId]);
  const covers = draft.branding.sectionCovers ?? {};
  // A cleared cover goes as "" so the saved covers drop it.
  const setCover = (id: string, url: string) => setBranding({ sectionCovers: { ...covers, [id]: url } });
  return (
    <section className="card">
      <h2>{t("Section covers")}</h2>
      <p className="muted small">{t("A picture above each section's name. A section without one uses its first dish photo.")}</p>
      {!catalog.data ? (
        <p className="muted small">{t("Loading sections…")}</p>
      ) : !catalog.data.categories.length ? (
        <p className="muted small">{t("No sections yet.")}</p>
      ) : (
        <ul className="cover-list">
          {catalog.data.categories.map((c) => {
            const url = covers[c.id];
            return (
              <li key={c.id} className="image-field">
                <strong className="cover-name">{nm({ nameEn: c.name.en, nameAr: c.name.ar })}</strong>
                {url ? (
                  <span className="image-chosen">
                    <img src={mediaSrc(url)} alt="" />
                    <button type="button" className="ghost" onClick={() => setCover(c.id, "")}>
                      {t("Remove")}
                    </button>
                  </span>
                ) : (
                  <span className="muted small">{t("First dish photo")}</span>
                )}
                <MediaPicker brandId={brandId} folder="banners" onPick={(u) => setCover(c.id, u)} />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
