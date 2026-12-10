import type { MenuSnapshot } from "@menu/core";
import { config } from "./config";

/** One branch as GET /api/public/brands/:slug/branches lists it. */
export interface PublicBranch {
  id: string;
  name: { en: string; ar: string };
  /** The branch's menu token: the same key the web menu uses for /m/:token/menu.json and orders. */
  token: string;
  phone: string | null;
  whatsapp: string | null;
  hours: { en: string | null; ar: string | null };
  location: { lat: number; lng: number } | null;
  zones: boolean;
}

export interface BrandBranches {
  brand: { slug: string; name: { en: string; ar: string }; currency: string; defaultLocale: string };
  branches: PublicBranch[];
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(res.status, body?.error ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export const fetchBranches = () => getJson<BrandBranches>(`${config.apiBaseUrl}/public/brands/${encodeURIComponent(config.brandSlug)}/branches`);

export const fetchMenu = (token: string) => getJson<MenuSnapshot>(`${config.guestBaseUrl}/m/${encodeURIComponent(token)}/menu.json`);

/** Dish photos are served by the guest worker under /media; the snapshot keeps them relative. */
export const absolute = (url: string | null | undefined) => (!url ? null : /^https?:/.test(url) ? url : `${config.guestBaseUrl}${url}`);
