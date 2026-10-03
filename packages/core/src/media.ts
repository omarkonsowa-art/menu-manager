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
