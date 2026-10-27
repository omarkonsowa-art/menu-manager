import { useState } from "react";
import { api, get } from "../api";
import { useConfirm } from "../Confirm";
import { Select } from "../Select";
import { Loading, Notice, useAction, useLoad } from "../ui";
import { t } from "../i18n";

export type MediaFolder = "logos" | "banners" | "backgrounds" | "decorative";
export interface MediaItem {
  id: string;
  folder: MediaFolder;
  name: string;
  path: string;
  width: number;
  height: number;
  bytes: number;
  archived: boolean;
  createdAt: string;
}
type Library = { items: MediaItem[]; canEdit: boolean };

export const FOLDERS: [MediaFolder, string][] = [
  ["logos", "Logos"],
  ["banners", "Banners"],
  ["backgrounds", "Backgrounds"],
  ["decorative", "Decorative"],
];

/** An uploaded image lives on the guest site; the dashboard reads the same file through the API. */
export const mediaSrc = (url: string) => (url.startsWith("/media/") ? `/api${url}` : url);
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function uploadForm(file: File, folder: MediaFolder) {
  const form = new FormData();
  form.append("file", file);
  form.append("folder", folder);
  return form;
}

/**
 * The brand's media library (Menu Design spec section 42): every image uploaded once, in folders,
 * to pick again for logos, banners and page backgrounds. Archiving hides an image here; menus that
 * already show it keep showing it.
 */
export function MediaLibraryCard({ brandId, only, labels }: { brandId: string; only?: MediaFolder; labels?: Record<string, string> }) {
  const ask = useConfirm();
  const [folder, setFolder] = useState<MediaFolder | "all">(only ?? "all");
  const [archived, setArchived] = useState(false);
  const list = useLoad(() => get<Library>(`/brands/${brandId}/media${archived ? "?archived=1" : ""}`), [brandId, archived]);
  const { busy, error, run } = useAction();
  const items = (list.data?.items ?? []).filter((i) => folder === "all" || i.folder === folder);
  const canEdit = list.data?.canEdit ?? false;
  const patch = async (item: MediaItem, body: Partial<{ name: string; folder: MediaFolder; archived: boolean }>) => {
    if (await run(() => api("PATCH", `/brands/${brandId}/media/${item.id}`, body))) await list.reload();
  };

  return (
    <section className="card">
      <div className="card-head">
        <h2>{only ? t(FOLDERS.find(([k]) => k === only)![1]) : t("Media library")}</h2>
        {canEdit && !archived && (
          <label className="button asset-upload">
            {t("Upload")}
            <input
              type="file"
              hidden
              multiple
              accept="image/png,image/jpeg,image/webp"
              disabled={busy}
              onChange={async (e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = "";
                for (const f of files) if (!(await run(() => api("POST", `/brands/${brandId}/media`, uploadForm(f, folder === "all" ? "decorative" : folder))))) break;
                await list.reload();
              }}
            />
          </label>
        )}
      </div>
      <p className="muted small">
        {only === "logos"
          ? t("Every version of the logo in one place. Menu Design picks the main, dark and icon logos from here. PNG, JPG or WebP, up to 2 MB.")
          : t("Upload an image once and pick it again for logos, banners and the page background. PNG, JPG or WebP, up to 2 MB.")}
      </p>
      <div className="media-bar">
        {!only && (
        <div className="segmented" role="group" aria-label={t("Folder")}>
          {([["all", "All"], ...FOLDERS] as [MediaFolder | "all", string][]).map(([k, label]) => (
            <button key={k} className={folder === k ? "on" : ""} aria-pressed={folder === k} onClick={() => setFolder(k)}>
              {t(label)}
            </button>
          ))}
        </div>
        )}
        <label className="check small">
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} />
          {t("Show archived")}
        </label>
      </div>
      <Notice kind="error">{list.error ?? error}</Notice>
      {!list.data ? (
        <Loading />
      ) : !items.length ? (
        <p className="muted small">{archived ? t("Nothing archived.") : folder === "all" ? t("No images yet. Logos you upload on this tab land here too.") : t("No images in this folder yet.")}</p>
      ) : (
        <ul className="media-grid">
          {items.map((i) => (
            <li key={i.id} className="media-tile">
              <span className="media-thumb">
                <img src={mediaSrc(i.path)} alt="" loading="lazy" />
              </span>
              <strong className="small media-name" title={i.name}>
                {i.name || t("Untitled")}
              </strong>
              {labels?.[i.path] && <span className="pill media-use">{labels[i.path]}</span>}
              <span className="muted small">
                <bdi dir="ltr">
                  {i.width} × {i.height} · {kb(i.bytes)}
                </bdi>
              </span>
              {canEdit && (
                <div className="media-actions">
                  {i.archived ? (
                    <button className="ghost" disabled={busy} onClick={() => void patch(i, { archived: false })}>
                      {t("Bring back")}
                    </button>
                  ) : (
                    <>
                      <Select aria-label={t("Folder")} value={i.folder} onChange={(e) => void patch(i, { folder: e.target.value as MediaFolder })}>
                        {FOLDERS.map(([k, label]) => (
                          <option key={k} value={k}>
                            {t(label)}
                          </option>
                        ))}
                      </Select>
                      <button
                        className="ghost"
                        disabled={busy}
                        onClick={async () => {
                          const name = await ask({ title: t("Rename image"), confirmLabel: t("Rename"), field: { label: t("Name"), initial: i.name, required: true } });
                          if (name) await patch(i, { name });
                        }}
                      >
                        {t("Rename")}
                      </button>
                      <button
                        className="ghost"
                        disabled={busy}
                        onClick={async () => {
                          const ok = await ask({ title: t("Archive this image?"), body: t("It leaves the library. Menus already showing it keep it, and you can bring it back from Show archived."), confirmLabel: t("Archive") });
                          if (ok) await patch(i, { archived: true });
                        }}
                      >
                        {t("Archive")}
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * "From library": opens the library under the field, starting at the folder that fits it, and
 * hands back the chosen image's path. Uploading here also keeps the new image in the library.
 */
export function MediaPicker({ brandId, folder: start, onPick, disabled }: { brandId: string; folder: MediaFolder; onPick: (path: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [folder, setFolder] = useState<MediaFolder>(start);
  const list = useLoad(() => (open ? get<Library>(`/brands/${brandId}/media`) : Promise.resolve(null)), [brandId, open]);
  const { busy, error, run } = useAction();
  const items = (list.data?.items ?? []).filter((i) => i.folder === folder);
  const pick = (path: string) => {
    onPick(path);
    setOpen(false);
  };
  return (
    <>
      <button type="button" className="ghost" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        {open ? t("Close library") : t("From library")}
      </button>
      {open && (
        <div className="media-picker">
          <div className="media-bar">
            <div className="segmented small-seg" role="group" aria-label={t("Folder")}>
              {FOLDERS.map(([k, label]) => (
                <button key={k} type="button" className={folder === k ? "on" : ""} aria-pressed={folder === k} onClick={() => setFolder(k)}>
                  {t(label)}
                </button>
              ))}
            </div>
            {list.data?.canEdit && (
              <label className="button asset-upload">
                {t("Upload to {folder}", { folder: t(FOLDERS.find(([k]) => k === folder)![1]) })}
                <input
                  type="file"
                  hidden
                  accept="image/png,image/jpeg,image/webp"
                  disabled={busy}
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    const item = await run(() => api<MediaItem>("POST", `/brands/${brandId}/media`, uploadForm(file, folder)));
                    if (item) pick(item.path);
                  }}
                />
              </label>
            )}
          </div>
          <Notice kind="error">{list.error ?? error}</Notice>
          {!list.data ? (
            <Loading />
          ) : !items.length ? (
            <p className="muted small">{t("No images in this folder yet.")}</p>
          ) : (
            <div className="media-grid picker">
              {items.map((i) => (
                <button key={i.id} type="button" className="media-tile" onClick={() => pick(i.path)} title={i.name}>
                  <span className="media-thumb">
                    <img src={mediaSrc(i.path)} alt="" loading="lazy" />
                  </span>
                  <span className="small media-name">{i.name || t("Untitled")}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}
