/**
 * Dish photos. The dashboard resizes in the browser (Workers can't run an image library) and
 * uploads the original plus one file per width; the API checks every file's real format and size
 * from its bytes before storing it. Files are keyed by the hash of the original, so a published
 * menu always points at the exact photo it was published with.
 */

export type PhotoFormat = "jpeg" | "png" | "webp";

export interface DishPhoto {
  /** First 32 hex characters of the SHA-256 of the original upload; every file of the photo is named by it. */
  id: string;
  /** Brand whose media folder holds the files. */
  brandId: string;
  /** Format of the original, kept as uploaded. */
  original: PhotoFormat;
  /** Format of the resized files: WebP, or JPEG from browsers that can't encode WebP. */
  format: "webp" | "jpeg";
  /** Widths of the resized files, smallest first. */
  widths: number[];
  /** Size of the largest resized file, upright (as guests see it). */
  width: number;
  height: number;
  /** Point to keep in view when the photo is cropped, in percent from the top-left. Null = centre. */
  focal: { x: number; y: number } | null;
  /**
   * The part of the photo to show whole in every frame (the plate), in percent of the upright
   * photo. Set, the photo is scaled so this box fits each frame and the rest is filled with `bg`;
   * unset (older photos, or "Fill the frame"), the photo covers the frame around `focal`.
   */
  frame?: PhotoFrame | null;
  /** The photo's plain background colour, "#rrggbb", used to fill around a framed photo. */
  bg?: string | null;
}

export interface PhotoFrame {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const PHOTO_LIMITS = { bytes: 10 * 1024 * 1024, pixels: 25_000_000 };
export const PHOTO_WIDTHS = [320, 640, 1280] as const;

const EXT: Record<PhotoFormat, string> = { jpeg: "jpg", png: "png", webp: "webp" };
export const extOf = (f: PhotoFormat) => EXT[f];
export const contentTypeOf = (f: PhotoFormat) => `image/${f}`;

/** The widths to make for an original this wide: 320, 640 and 1280, never wider than the original. */
export function variantWidths(originalWidth: number): number[] {
  const out = PHOTO_WIDTHS.filter((w) => w < originalWidth) as number[];
  const top = Math.min(originalWidth, PHOTO_WIDTHS[PHOTO_WIDTHS.length - 1]!);
  if (!out.includes(top)) out.push(top);
  return out;
}

/** Storage keys, relative to the bucket. Brand first, so one tenant's files never share a name with another's. */
export const mediaKeys = {
  original: (brandId: string, id: string, f: PhotoFormat) => `media/${brandId}/${id}.${EXT[f]}`,
  variant: (brandId: string, id: string, width: number, f: PhotoFormat) => `media/${brandId}/${id}-${width}.${EXT[f]}`,
};

/** Every stored file of a photo: the original and each resized width. */
export const photoFiles = (p: DishPhoto) => [mediaKeys.original(p.brandId, p.id, p.original), ...p.widths.map((w) => mediaKeys.variant(p.brandId, p.id, w, p.format))];

/** The only file names the guest worker serves under /media/<brandId>/. */
export const MEDIA_FILE = /^[0-9a-f]{32}(-\d{2,4})?\.(jpg|png|webp)$/;
export const MEDIA_BRAND = /^[A-Za-z0-9_-]{1,64}$/;

/** A brand logo is shown small in the menu header, so one modest file is enough. */
export const LOGO_LIMITS = { bytes: 2 * 1024 * 1024, side: 4000 };

/** Path of an uploaded logo on the guest site (the dashboard shows it through /api). */
export const logoPath = (brandId: string, id: string, f: PhotoFormat) => `/media/${brandId}/${id}.${EXT[f]}`;
/** Folders of the brand media library. */
export const MEDIA_FOLDERS = ["logos", "banners", "backgrounds", "decorative"] as const;
export type MediaFolder = (typeof MEDIA_FOLDERS)[number];
/** An uploaded brand image on the guest site (logos, banners, backgrounds): /media/<brandId>/<hash>.<ext>. */
export const LOGO_PATH = /^\/media\/[A-Za-z0-9_-]{1,64}\/[0-9a-f]{32}\.(jpg|png|webp)$/;

/** Path of one resized file on the guest site. */
export const photoUrl = (p: DishPhoto, width: number) => `/${mediaKeys.variant(p.brandId, p.id, width, p.format)}`;

/** The medium size, used as the plain src (and as imageUrl for older readers). */
export const photoSrc = (p: DishPhoto) => photoUrl(p, p.widths.find((w) => w >= 640) ?? p.widths[p.widths.length - 1]!);

export const photoSrcset = (p: DishPhoto) => p.widths.map((w) => `${photoUrl(p, w)} ${w}w`).join(",");

/**
 * Read the real format and pixel size from a file's first bytes. Null when it isn't a JPEG, PNG or
 * WebP we can read, whatever its name or declared type says.
 */
export function sniffImage(b: Uint8Array): { format: PhotoFormat; width: number; height: number } | null {
  const u16be = (i: number) => (b[i]! << 8) | b[i + 1]!;
  const u16le = (i: number) => b[i]! | (b[i + 1]! << 8);
  const u24le = (i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16);
  const u32be = (i: number) => ((b[i]! << 24) >>> 0) + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!;
  const ascii = (i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));
  const ok = (format: PhotoFormat, width: number, height: number) => (width > 0 && height > 0 ? { format, width, height } : null);

  if (b.length >= 24 && u32be(0) === 0x89504e47 && u32be(4) === 0x0d0a1a0a && ascii(12, 4) === "IHDR") return ok("png", u32be(16), u32be(20));

  if (b.length >= 30 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    const chunk = ascii(12, 4);
    if (chunk === "VP8 " && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return ok("webp", u16le(26) & 0x3fff, u16le(28) & 0x3fff);
    if (chunk === "VP8L" && b[20] === 0x2f) {
      const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24);
      return ok("webp", (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (chunk === "VP8X") return ok("webp", u24le(24) + 1, u24le(27) + 1);
    return null;
  }

  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    // Walk the segments to the frame header (SOF), which holds the size.
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1]!;
      if (m === 0xff) {
        i++;
        continue;
      }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2;
        continue;
      }
      if (m === 0xd9 || m === 0xda) return null;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return ok("jpeg", u16be(i + 7), u16be(i + 5));
      i += 2 + u16be(i + 2);
    }
  }
  return null;
}

/**
 * Check a set of uploaded files: the original within the limits, and one resized file per expected
 * width, each the right shape. Returns the photo's measurements or the problems found.
 */
export function checkPhotoFiles(
  original: Uint8Array,
  variants: Map<number, Uint8Array>,
): { ok: true; original: PhotoFormat; format: "webp" | "jpeg"; widths: number[]; width: number; height: number } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  if (original.length > PHOTO_LIMITS.bytes) return { ok: false, problems: ["The photo is larger than 10 MB"] };
  const o = sniffImage(original);
  if (!o) return { ok: false, problems: ["The photo must be a JPG, PNG or WebP image"] };
  if (o.width * o.height > PHOTO_LIMITS.pixels) return { ok: false, problems: ["The photo is larger than 25 megapixels"] };
  // A sideways original is resized upright, so its height may set the widths instead.
  const widths = [variantWidths(o.width), variantWidths(o.height)].find((ws) => ws.length === variants.size && ws.every((w) => variants.has(w))) ?? variantWidths(o.width);
  let format: "webp" | "jpeg" | null = null;
  let largest = { width: 0, height: 0 };
  for (const w of widths) {
    const file = variants.get(w);
    if (!file) {
      problems.push(`The ${w} px version is missing`);
      continue;
    }
    if (file.length > PHOTO_LIMITS.bytes) problems.push(`The ${w} px version is larger than 10 MB`);
    const v = sniffImage(file);
    if (!v || (v.format !== "webp" && v.format !== "jpeg")) {
      problems.push(`The ${w} px version must be a WebP or JPEG image`);
      continue;
    }
    if (format && v.format !== format) problems.push("All resized versions must have the same format");
    format ??= v.format;
    // Phones store photos sideways with a rotation flag the browser applies, so either orientation of the original counts.
    const fits = (W: number, H: number) => Math.abs(v.height - (w * H) / W) <= 2;
    if (v.width !== w || !(fits(o.width, o.height) || fits(o.height, o.width))) problems.push(`The ${w} px version is ${v.width}×${v.height}, which doesn't match the photo`);
    else if (w >= largest.width) largest = { width: v.width, height: v.height };
  }
  for (const w of variants.keys()) if (!widths.includes(w)) problems.push(`A ${w} px version wasn't expected for a photo ${o.width} px wide`);
  if (problems.length || !format) return { ok: false, problems };
  return { ok: true, original: o.format, format, widths, ...largest };
}

/** A focal point in whole percent, or null when it isn't one. */
export function parseFocal(v: unknown): { x: number; y: number } | null | undefined {
  if (v === null) return null;
  if (!v || typeof v !== "object") return undefined;
  const { x, y } = v as Record<string, unknown>;
  const pct = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100;
  return pct(x) && pct(y) ? { x: Math.round(x as number), y: Math.round(y as number) } : undefined;
}

/** A frame box in whole percent inside the photo, or null for none; undefined when it isn't one. */
export function parseFrame(v: unknown): PhotoFrame | null | undefined {
  if (v === null) return null;
  if (!v || typeof v !== "object") return undefined;
  const { x, y, w, h } = v as Record<string, unknown>;
  const num = (n: unknown) => typeof n === "number" && Number.isFinite(n);
  if (![x, y, w, h].every(num)) return undefined;
  const f = { x: Math.round(x as number), y: Math.round(y as number), w: Math.round(w as number), h: Math.round(h as number) };
  if (f.x < 0 || f.y < 0 || f.w < 5 || f.h < 5 || f.x + f.w > 100 || f.y + f.h > 100) return undefined;
  return f;
}

/** "#rrggbb", or null; undefined when it isn't a colour. */
export function parseBg(v: unknown): string | null | undefined {
  if (v === null) return null;
  return typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : undefined;
}

/**
 * Find the dish in a studio-style photo: the colour around the edges is the background, and the
 * box holding everything clearly different from it is the dish (with a little room around it).
 * Works on a small RGBA copy of the upright photo (about 200 px wide is plenty). Returns no frame
 * when the edges aren't one plain colour (a table scene, say), or when the dish already fills the
 * photo, so such photos keep covering the frame as before. A cut-out with a transparent
 * background gets neither frame nor background colour.
 */
export function detectFrame(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): { frame: PhotoFrame | null; bg: string | null } {
  const at = (x: number, y: number) => (y * width + x) * 4;
  const ring = Math.max(1, Math.round(Math.min(width, height) * 0.02));
  const edge: number[][] = [];
  let clear = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (x >= ring && x < width - ring && y >= ring && y < height - ring) continue;
      const i = at(x, y);
      if (rgba[i + 3]! < 16) clear++;
      edge.push([rgba[i]!, rgba[i + 1]!, rgba[i + 2]!]);
    }
  // A cut-out (transparent background): its clear pixels read as black here, and a black fill
  // would show around the dish. Leave it unframed, so it sits on the menu's own background.
  if (clear / edge.length >= 0.3) return { frame: null, bg: null };
  const median = (c: number) => edge.map((p) => p[c]!).sort((a, b) => a - b)[edge.length >> 1]!;
  const bgRgb = [median(0), median(1), median(2)];
  const diff = (r: number, g: number, b: number) => Math.max(Math.abs(r - bgRgb[0]!), Math.abs(g - bgRgb[1]!), Math.abs(b - bgRgb[2]!));
  const plain = edge.filter((p) => diff(p[0]!, p[1]!, p[2]!) <= 24).length / edge.length;
  if (plain < 0.85) return { frame: null, bg: null };
  const bg = "#" + bgRgb.map((c) => c.toString(16).padStart(2, "0")).join("");

  const rows = new Array<number>(height).fill(0);
  const cols = new Array<number>(width).fill(0);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = at(x, y);
      if (diff(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!) > 40) {
        rows[y]!++;
        cols[x]!++;
      }
    }
  // A row or column belongs to the dish when a few of its pixels do, so specks and noise don't stretch the box.
  const span = (counts: number[], across: number) => {
    const min = Math.max(2, across * 0.015);
    const first = counts.findIndex((n) => n >= min);
    if (first < 0) return null;
    let last = counts.length - 1;
    while (counts[last]! < min) last--;
    return [first, last + 1] as const;
  };
  const sx = span(cols, height);
  const sy = span(rows, width);
  if (!sx || !sy) return { frame: null, bg };
  const pad = 0.03;
  const x0 = Math.max(0, sx[0] / width - pad), x1 = Math.min(1, sx[1] / width + pad);
  const y0 = Math.max(0, sy[0] / height - pad), y1 = Math.min(1, sy[1] / height + pad);
  if (x1 - x0 > 0.95 && y1 - y0 > 0.95) return { frame: null, bg };
  const x = Math.floor(x0 * 100), y = Math.floor(y0 * 100);
  return { frame: { x, y, w: Math.ceil(x1 * 100) - x, h: Math.ceil(y1 * 100) - y }, bg };
}

/**
 * How a framed photo sits in any frame: scaled so the frame box fits (with a little room, and at
 * most 2.5 times the size that would cover the frame), centred on the box, without leaving empty
 * space it doesn't have to; the photo's background fills the rest. One rule for every frame shape
 * (list tile, card, dish page), using the frame's own size (container units). The guest page and
 * the dashboard preview both use it, with the photo's numbers from photoFrameVars.
 */
export const PHOTO_FRAME_CSS = `.tile,.pv{container-type:size}
@supports (width:1cqw){img.fr{object-fit:fill;inset:auto;max-width:none;--iw:min(90cqw/var(--fw),90cqh*var(--fa)/var(--fh),250cqw,250cqh*var(--fa));--ih:calc(var(--iw)/var(--fa));width:var(--iw);height:var(--ih);left:clamp(min(100cqw - var(--iw),(100cqw - var(--iw))/2),50cqw - var(--cx)*var(--iw),max(0px,(100cqw - var(--iw))/2));top:clamp(min(100cqh - var(--ih),(100cqh - var(--ih))/2),50cqh - var(--cy)*var(--ih),max(0px,(100cqh - var(--ih))/2));box-shadow:0 0 0 100vmax var(--pbg)}}`;

const r3 = (n: number) => String(Math.round(n * 1000) / 1000).replace(/^0\./, ".");

/** The numbers PHOTO_FRAME_CSS needs for this photo, as a style attribute value; null when the photo isn't framed. */
export function photoFrameVars(p: Pick<DishPhoto, "frame" | "bg" | "width" | "height">): string | null {
  const f = p.frame;
  if (!f || !p.bg || !p.width || !p.height) return null;
  return `--cx:${r3((f.x + f.w / 2) / 100)};--cy:${r3((f.y + f.h / 2) / 100)};--fw:${r3(f.w / 100)};--fh:${r3(f.h / 100)};--fa:${r3(p.width / p.height)};--pbg:${p.bg}`;
}

/** Roughly how much a framed photo is enlarged in its frame, so `sizes` can ask for a sharp enough file. */
export function photoZoom(p: Pick<DishPhoto, "frame">): number {
  const f = p.frame;
  return f ? Math.min(2.5, Math.max(1, 90 / Math.max(f.w, f.h))) : 1;
}
