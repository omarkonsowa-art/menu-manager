import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import { PHOTO_LIMITS, photoSrc, sniffImage, variantWidths, type DishPhoto as Photo } from "@menu/core";
import { api } from "../api";
import { Notice, useAction } from "../ui";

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
  if (!jpeg) throw new Error("This browser couldn't resize the photo. Try another browser.");
  return jpeg;
}

/**
 * Check a chosen file and make the upload: the original plus a 320, 640 and 1280 px wide copy
 * (never wider than the photo). Resizing happens here because the API runs where image libraries
 * can't; the API still checks every file's real format and size before keeping it.
 */
export async function preparePhoto(file: File): Promise<FormData> {
  if (file.size > PHOTO_LIMITS.bytes) throw new Error("The photo is larger than 10 MB. Choose a smaller one.");
  const head = sniffImage(new Uint8Array(await file.arrayBuffer()));
  if (!head) throw new Error("Choose a JPG, PNG or WebP photo.");
  if (head.width * head.height > PHOTO_LIMITS.pixels) throw new Error("The photo is larger than 25 megapixels. Choose a smaller one.");
  // Upright, as guests will see it (phones save some photos sideways with a rotation flag).
  const bitmap = await createImageBitmap(file);
  const form = new FormData();
  form.append("original", file, "original");
  for (const w of variantWidths(bitmap.width)) form.append(`w${w}`, await resized(bitmap, w), `w${w}`);
  bitmap.close();
  return form;
}

const box = (w: number, h: number): CSSProperties => ({ width: w, height: h, borderRadius: 12, overflow: "hidden", background: "var(--hover)", flex: "none", position: "relative" });
const fill: CSSProperties = { width: "100%", height: "100%", objectFit: "cover", display: "block" };

/**
 * Photo of one dish in the catalog: upload, choose the point to keep in view when it is cropped,
 * or remove it. Like other catalog edits, guests see the change after each branch publishes.
 */
export function DishPhoto({ productId, name, photo: initial, onChanged }: { productId: string; name: string; photo: Photo | null; onChanged?: () => void }) {
  const [photo, setPhoto] = useState<Photo | null>(initial);
  const [focal, setFocal] = useState(initial?.focal ?? null);
  const [saved, setSaved] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setPhoto(initial);
    setFocal(initial?.focal ?? null);
  }, [initial]);

  const src = photo ? `/api${photoSrc(photo)}` : null;
  const position = focal ? `${focal.x}% ${focal.y}%` : "50% 50%";
  const changed = (msg: string) => {
    setSaved(msg);
    onChanged?.();
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setSaved(null);
    const next = await run(async () => api<Photo>("POST", `/products/${productId}/photo`, await preparePhoto(file)));
    if (input.current) input.current.value = "";
    if (!next) return;
    setPhoto(next);
    setFocal(null);
    changed(`Photo saved for "${name}". Click the photo to choose what stays in view when it is cropped. Guests see it after each branch publishes.`);
  };

  const pick = (e: MouseEvent<HTMLImageElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setFocal({ x: Math.round(((e.clientX - r.left) / r.width) * 100), y: Math.round(((e.clientY - r.top) / r.height) * 100) });
    setSaved(null);
  };

  const saveFocal = async () => {
    const next = await run(() => api<Photo>("PATCH", `/products/${productId}/photo`, { focal }));
    if (next) {
      setPhoto(next);
      changed("Focal point saved. Guests see it after each branch publishes.");
    }
  };

  const remove = async () => {
    if (!window.confirm(`Remove the photo from "${name}"? Menus already published keep it until the branch publishes again.`)) return;
    if (await run(() => api("DELETE", `/products/${productId}/photo`))) {
      setPhoto(null);
      setFocal(null);
      changed(`Photo removed from "${name}". Guests see the change after each branch publishes.`);
    }
  };

  const focalChanged = (focal?.x ?? null) !== (photo?.focal?.x ?? null) || (focal?.y ?? null) !== (photo?.focal?.y ?? null);

  return (
    <div className="stack" aria-label="Dish photo" data-testid="dish-photo">
      <p className="label" style={{ margin: 0 }}>
        Photo
      </p>
      {photo && src ? (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
          <div style={{ position: "relative", maxWidth: 240, flex: "1 1 200px", cursor: "crosshair" }}>
            <img src={src} alt={`Photo of ${name}. Click to choose the focal point.`} width={photo.width} height={photo.height} style={{ width: "100%", height: "auto", display: "block", borderRadius: 8 }} onClick={pick} />
            {focal && (
              <span
                aria-hidden="true"
                style={{ position: "absolute", left: `${focal.x}%`, top: `${focal.y}%`, width: 18, height: 18, margin: -9, borderRadius: "50%", border: "2px solid #fff", boxShadow: "0 0 0 2px rgba(0,0,0,.6)", pointerEvents: "none" }}
              />
            )}
          </div>
          <div className="stack" style={{ gap: 6 }}>
            <small className="muted">How guests see it</small>
            <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
              <div style={box(92, 92)} title="List">
                <img src={src} alt="" style={{ ...fill, objectPosition: position }} />
              </div>
              <div style={box(120, 90)} title="Cards">
                <img src={src} alt="" style={{ ...fill, objectPosition: position }} />
              </div>
            </div>
            <small className="muted">
              {photo.width}×{photo.height} · {photo.widths.join(", ")} px · {photo.format === "webp" ? "WebP" : "JPEG"}
            </small>
          </div>
        </div>
      ) : (
        <p className="muted" style={{ margin: 0 }}>
          No photo yet. Guests see the section's drawing instead.
        </p>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <input ref={input} type="file" accept={ACCEPT} disabled={busy} onChange={(e) => void upload(e.target.files?.[0])} aria-label={photo ? "Replace photo" : "Upload photo"} style={{ width: "auto" }} />
        {photo && focalChanged && (
          <button type="button" className="primary" disabled={busy} onClick={() => void saveFocal()}>
            Save focal point
          </button>
        )}
        {photo && focal && (
          <button type="button" className="ghost" disabled={busy} onClick={() => setFocal(null)}>
            Centre
          </button>
        )}
        {photo && (
          <button type="button" className="ghost" disabled={busy} onClick={() => void remove()}>
            Remove photo
          </button>
        )}
        {busy && <small className="muted">Working…</small>}
      </div>
      <small className="muted">JPG, PNG or WebP, up to 10 MB and 25 megapixels.</small>
      <Notice kind="error">{error}</Notice>
      <Notice kind="success">{saved}</Notice>
    </div>
  );
}
