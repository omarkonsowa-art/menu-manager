import { api } from "./api";
import { preparePhoto } from "./pages/DishPhoto";

export interface PosPhoto {
  productId: string;
  url: string;
}

/**
 * Copy POS photos into their dishes, a few at a time. Each goes through the same resizing as a photo
 * picked by hand. Leaving the page stops the copy, so the browser asks first while it runs; photos
 * left over can be copied later from the Import page.
 */
export async function copyPosPhotos(photos: PosPhoto[], progress: (done: number) => void): Promise<{ added: number; failed: number; reason?: string }> {
  const warn = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener("beforeunload", warn);
  let next = 0;
  let added = 0;
  let failed = 0;
  // Why the first copy failed, so the page can say it instead of only counting.
  let reason: string | undefined;
  const worker = async () => {
    while (next < photos.length) {
      const ph = photos[next++]!;
      try {
        const res = await fetch(`/api/products/${ph.productId}/pos-photo?url=${encodeURIComponent(ph.url)}`, { credentials: "same-origin" });
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Request failed (${res.status})`);
        const blob = await res.blob();
        await api("POST", `/products/${ph.productId}/photo`, await preparePhoto(new File([blob], "photo", { type: blob.type })));
        added++;
      } catch (e) {
        failed++;
        reason ??= e instanceof Error ? e.message : String(e);
      }
      progress(added + failed);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(4, photos.length) }, worker));
  } finally {
    window.removeEventListener("beforeunload", warn);
  }
  return { added, failed, reason };
}
