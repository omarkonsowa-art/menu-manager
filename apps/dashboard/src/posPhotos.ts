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
export async function copyPosPhotos(photos: PosPhoto[], progress: (done: number) => void): Promise<{ added: number; failed: number }> {
  const warn = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener("beforeunload", warn);
  let next = 0;
  let added = 0;
  let failed = 0;
  const worker = async () => {
    while (next < photos.length) {
      const ph = photos[next++]!;
      try {
        const res = await fetch(`/api/products/${ph.productId}/pos-photo?url=${encodeURIComponent(ph.url)}`, { credentials: "same-origin" });
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        await api("POST", `/products/${ph.productId}/photo`, await preparePhoto(new File([blob], "photo", { type: blob.type })));
        added++;
      } catch {
        failed++;
      }
      progress(added + failed);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(4, photos.length) }, worker));
  } finally {
    window.removeEventListener("beforeunload", warn);
  }
  return { added, failed };
}
