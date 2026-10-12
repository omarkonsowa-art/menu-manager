import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { detectFrame, PHOTO_FRAME_CSS, PHOTO_LIMITS, photoFrameVars, photoSrc, sniffImage, variantWidths, type DishPhoto as Photo, type PhotoFrame } from "@menu/core";
import { api } from "../api";
import { Notice, useAction } from "../ui";
import { useConfirm } from "../Confirm";
import { t } from "../i18n";

const ACCEPT = "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp";

/** A resized copy of the photo, `width` px wide, as WebP (or JPEG where the browser can't make WebP). */
async function resized(bitmap: ImageBitmap, width: number): Promise<Blob> {
  const height = Math.round((bitmap.height * width) / bitmap.width);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  const encode = (type: string, quality: number) => new Promise<Blob | null>((ok) => canvas.toBlob(ok, type, quality));
  const webp = await encode("image/webp", 0.8);
  if (webp?.type === "image/webp") return webp;
  const jpeg = await encode("image/jpeg", 0.85);
  if (!jpeg) throw new Error(t("This browser couldn't resize the photo. Try another browser."));
  return jpeg;
}

/**
 * Check a chosen file and make the upload: the original plus a 320, 640 and 1280 px wide copy
 * (never wider than the photo). Resizing happens here because the API runs where image libraries
 * can't; the API still checks every file's real format and size before keeping it.
 */
export async function preparePhoto(file: File): Promise<FormData> {
  if (file.size > PHOTO_LIMITS.bytes) throw new Error(t("The photo is larger than 10 MB. Choose a smaller one."));
  const head = sniffImage(new Uint8Array(await file.arrayBuffer()));
  if (!head) throw new Error(t("Choose a JPG, PNG or WebP photo."));
  if (head.width * head.height > PHOTO_LIMITS.pixels) throw new Error(t("The photo is larger than 25 megapixels. Choose a smaller one."));
  // Upright, as guests will see it (phones save some photos sideways with a rotation flag).
  const bitmap = await createImageBitmap(file);
  const form = new FormData();
  form.append("original", file, "original");
  for (const w of variantWidths(bitmap.width)) form.append(`w${w}`, await resized(bitmap, w), `w${w}`);
  // Find the plate, so the menu shows the whole dish in every frame from the start.
  const { frame, bg } = findDish(bitmap);
  if (frame && bg) {
    form.append("frame", JSON.stringify(frame));
    form.append("bg", bg);
  }
  bitmap.close();
  return form;
}

/** detectFrame on a small copy of the picture. */
function findDish(source: ImageBitmap): { frame: PhotoFrame | null; bg: string | null } {
  const width = 200;
  const height = Math.max(1, Math.round((source.height * width) / source.width));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(source, 0, 0, width, height);
  return detectFrame(ctx.getImageData(0, 0, width, height).data, width, height);
}

const box = (w: number, h: number): CSSProperties => ({ width: w, height: h, borderRadius: 12, overflow: "hidden", background: "var(--hover)", border: "1px solid var(--line)", flex: "none", position: "relative" });
const fill: CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", display: "block" };

/** The guest menu's frames, drawn here with its own framing rule (PHOTO_FRAME_CSS). */
const FRAMES = [
  { label: "List", w: 92, h: 92 },
  { label: "Cards", w: 120, h: 90 },
  { label: "Dish page", w: 220, h: 104 },
];

/** photoFrameVars as a React style object. */
const varsStyle = (vars: string | null): CSSProperties =>
  vars ? (Object.fromEntries(vars.split(";").map((d) => d.split(":") as [string, string])) as CSSProperties) : {};

const sameFrame = (a?: PhotoFrame | null, b?: PhotoFrame | null) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Grow or shrink the box around its centre by `factor`, kept inside the photo. */
function resize(f: PhotoFrame, factor: number): PhotoFrame {
  const w = Math.min(100, Math.max(10, Math.round(f.w * factor)));
  const h = Math.min(100, Math.max(10, Math.round(f.h * factor)));
  return place({ ...f, w, h }, f.x + f.w / 2, f.y + f.h / 2);
}

/** Centre the box on a point (in percent), kept inside the photo. */
function place(f: PhotoFrame, cx: number, cy: number): PhotoFrame {
  return { w: f.w, h: f.h, x: Math.round(Math.min(100 - f.w, Math.max(0, cx - f.w / 2))), y: Math.round(Math.min(100 - f.h, Math.max(0, cy - f.h / 2))) };
}

/**
 * Photo of one dish in the catalog: upload, choose how it sits in the menu's frames, or remove it.
 * "Show the whole dish" (set automatically on upload when the photo has a plain background) fits
 * the boxed part of the photo in every frame: click to move the box, and make it bigger or smaller.
 * "Fill the frame" covers each frame, keeping a chosen point in view. Like other catalog edits,
 * guests see the change after each branch publishes.
 */
export function DishPhoto({ productId, name, photo: initial, onChanged }: { productId: string; name: string; photo: Photo | null; onChanged?: () => void }) {
  const ask = useConfirm();
  const [photo, setPhoto] = useState<Photo | null>(initial);
  const [focal, setFocal] = useState(initial?.focal ?? null);
  const [frame, setFrame] = useState<PhotoFrame | null>(initial?.frame ?? null);
  const [bg, setBg] = useState<string | null>(initial?.bg ?? null);
  const [saved, setSaved] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const input = useRef<HTMLInputElement>(null);
  const reset = (p: Photo | null) => {
    setPhoto(p);
    setFocal(p?.focal ?? null);
    setFrame(p?.frame ?? null);
    setBg(p?.bg ?? null);
  };
  useEffect(() => reset(initial), [initial]);

  const src = photo ? `/api${photoSrc(photo)}` : null;
  const position = focal ? `${focal.x}% ${focal.y}%` : "50% 50%";
  const vars = photo ? photoFrameVars({ ...photo, frame, bg }) : null;
  const changed = (msg: string) => {
    setSaved(msg);
    onChanged?.();
  };
  const edit = () => {
    setSaved(null);
    setNote(null);
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    edit();
    const next = await run(async () => api<Photo>("POST", `/products/${productId}/photo`, await preparePhoto(file)));
    if (input.current) input.current.value = "";
    if (!next) return;
    reset(next);
    changed(
      next.frame
        ? t("Photo saved for \"{name}\", framed to show the whole dish. Check the previews, and adjust the box if needed. Guests see it after each branch publishes.", { name })
        : t("Photo saved for \"{name}\". Click the photo to choose what stays in view when it is cropped. Guests see it after each branch publishes.", { name }),
    );
  };

  const pick = (e: MouseEvent<HTMLImageElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * 100;
    const y = ((e.clientY - r.top) / r.height) * 100;
    if (frame) setFrame(place(frame, x, y));
    else setFocal({ x: Math.round(x), y: Math.round(y) });
    edit();
  };

  /** Look for the plate again in the stored photo. */
  const autoFrame = async () => {
    if (!src) return;
    edit();
    const found = await run(async () => {
      const bitmap = await createImageBitmap(await (await fetch(src)).blob());
      try {
        return findDish(bitmap);
      } finally {
        bitmap.close();
      }
    });
    if (!found) return;
    if (found.frame && found.bg) {
      setFrame(found.frame);
      setBg(found.bg);
    } else if (found.bg) {
      // A plain background, but the dish already fills the photo: show it all.
      setFrame({ x: 0, y: 0, w: 100, h: 100 });
      setBg(found.bg);
    } else setNote(t("This photo has no plain background to fill around the dish, so it works best with “Fill the frame”."));
  };

  const wholeDish = () => {
    if (frame) return;
    if (bg) setFrame({ x: 0, y: 0, w: 100, h: 100 });
    else void autoFrame();
    edit();
  };

  const save = async () => {
    const next = await run(() => api<Photo>("PATCH", `/products/${productId}/photo`, { focal, frame, bg }));
    if (next) {
      reset(next);
      changed(t("Framing saved. Guests see it after each branch publishes."));
    }
  };

  const remove = async () => {
    if (!(await ask({ title: t("Remove the photo from \"{name}\"?", { name }), body: t("Menus already published keep it until the branch publishes again."), confirmLabel: t("Remove photo"), danger: true }))) return;
    if (await run(() => api("DELETE", `/products/${productId}/photo`))) {
      reset(null);
      changed(t("Photo removed from \"{name}\". Guests see the change after each branch publishes.", { name }));
    }
  };

  const dirty = !!photo && ((focal?.x ?? null) !== (photo.focal?.x ?? null) || (focal?.y ?? null) !== (photo.focal?.y ?? null) || !sameFrame(frame, photo.frame) || (frame ? bg : null) !== (photo.frame ? (photo.bg ?? null) : null));

  return (
    <div className="stack" aria-label={t("Dish photo")} data-testid="dish-photo">
      <style>{PHOTO_FRAME_CSS}</style>
      {photo && src ? (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
          <div className="stack" style={{ gap: 6, maxWidth: 260, flex: "1 1 200px" }}>
            <div style={{ position: "relative", cursor: "crosshair", overflow: "hidden", borderRadius: 8 }}>
              <img src={src} alt={frame ? t("Photo of {name}. Click to move the box onto the dish.", { name }) : t("Photo of {name}. Click to choose the focal point.", { name })} width={photo.width} height={photo.height} style={{ width: "100%", height: "auto", display: "block", borderRadius: 8 }} onClick={pick} />
              {frame ? (
                <span
                  aria-hidden="true"
                  data-testid="frame-box"
                  style={{ position: "absolute", left: `${frame.x}%`, top: `${frame.y}%`, width: `${frame.w}%`, height: `${frame.h}%`, border: "2px dashed #fff", boxShadow: "0 0 0 1px rgba(0,0,0,.6), 0 0 0 999px rgba(0,0,0,.25)", borderRadius: 4, pointerEvents: "none" }}
                />
              ) : (
                focal && (
                  <span
                    aria-hidden="true"
                    style={{ position: "absolute", left: `${focal.x}%`, top: `${focal.y}%`, width: 18, height: 18, margin: -9, borderRadius: "50%", border: "2px solid #fff", boxShadow: "0 0 0 2px rgba(0,0,0,.6)", pointerEvents: "none" }}
                  />
                )
              )}
            </div>
            <div className="seg" role="group" aria-label={t("How the photo sits in the menu")} style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button type="button" className={frame ? "primary" : "ghost"} aria-pressed={!!frame} disabled={busy} onClick={wholeDish}>
                {t("Show the whole dish")}
              </button>
              <button
                type="button"
                className={frame ? "ghost" : "primary"}
                aria-pressed={!frame}
                disabled={busy}
                onClick={() => {
                  setFrame(null);
                  edit();
                }}
              >
                {t("Fill the frame")}
              </button>
            </div>
            {frame ? (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                <button type="button" className="ghost" disabled={busy || frame.w <= 10} onClick={() => setFrame(resize(frame, 0.9))} aria-label={t("Zoom in: make the box smaller")}>
                  {t("Zoom in")}
                </button>
                <button type="button" className="ghost" disabled={busy || (frame.w >= 100 && frame.h >= 100)} onClick={() => setFrame(resize(frame, 1.1))} aria-label={t("Zoom out: make the box bigger")}>
                  {t("Zoom out")}
                </button>
                <button type="button" className="ghost" disabled={busy} onClick={() => void autoFrame()}>
                  {t("Find the dish")}
                </button>
              </div>
            ) : (
              focal && (
                <button type="button" className="ghost" disabled={busy} onClick={() => setFocal(null)} style={{ alignSelf: "flex-start" }}>
                  {t("Centre")}
                </button>
              )
            )}
            <small className="muted">{frame ? t("The whole box shows in every frame; click to move it onto the dish.") : t("Each frame is filled; click the photo to choose what stays in view.")}</small>
          </div>
          <div className="stack" style={{ gap: 6 }}>
            <small className="muted">{t("How guests see it")}</small>
            <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
              {FRAMES.map((f) => (
                <div key={f.label} className="pv" style={box(f.w, f.h)} title={t(f.label)}>
                  <img src={src} alt="" className={vars ? "fr" : undefined} style={{ ...fill, ...(vars ? varsStyle(vars) : { objectPosition: position }) }} />
                </div>
              ))}
            </div>
            <small className="muted">
              {photo.width}×{photo.height} · {photo.widths.join(", ")} px · {photo.format === "webp" ? "WebP" : "JPEG"}
            </small>
          </div>
        </div>
      ) : (
        <p className="muted" style={{ margin: 0 }}>
          {t("No photo yet. Guests see the section's drawing instead.")}
        </p>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <input ref={input} type="file" accept={ACCEPT} disabled={busy} onChange={(e) => void upload(e.target.files?.[0])} aria-label={photo ? t("Replace photo") : t("Upload photo")} style={{ width: "auto" }} />
        {dirty && (
          <button type="button" className="primary" disabled={busy} onClick={() => void save()}>
            {t("Save framing")}
          </button>
        )}
        {photo && (
          <button type="button" className="ghost" disabled={busy} onClick={() => void remove()}>
            {t("Remove photo")}
          </button>
        )}
        {busy && <small className="muted">{t("Working…")}</small>}
      </div>
      <small className="muted">{t("JPG, PNG or WebP, up to 10 MB and 25 megapixels.")}</small>
      <Notice kind="error">{error}</Notice>
      <Notice kind="success">{note ?? saved}</Notice>
    </div>
  );
}
