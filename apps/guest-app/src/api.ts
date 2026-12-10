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

/** Which branch delivers to a pin, and for how much (delivery zones; free everywhere until a branch has zones). */
export interface DeliveryMatch {
  deliverable: boolean;
  branchId: string | null;
  zone: { id: string; nameEn: string; nameAr: string } | null;
  deliveryFee: number | null;
  minOrder: number | null;
  freeOver: number | null;
  distanceM: number | null;
}

export const fetchDelivery = async (point: { lat: number; lng: number }) =>
  (await getJson<BrandBranches & { delivery: DeliveryMatch }>(`${config.apiBaseUrl}/public/brands/${encodeURIComponent(config.brandSlug)}/branches?lat=${point.lat}&lng=${point.lng}`)).delivery;

export const fetchMenu = (token: string) => getJson<MenuSnapshot>(`${config.guestBaseUrl}/m/${encodeURIComponent(token)}/menu.json`);

/** Dish photos are served by the guest worker under /media; the snapshot keeps them relative. */
export const absolute = (url: string | null | undefined) => (!url ? null : /^https?:/.test(url) ? url : `${config.guestBaseUrl}${url}`);

/** What the guest app sends to order or quote: dishes and options by id, never prices. */
export interface GuestOrderBody {
  lang: "ar" | "en";
  channel: "delivery" | "pickup";
  customer?: { name: string; phone: string };
  address?: { text: string; area: string | null; lat: number | null; lng: number | null; notes: string | null } | null;
  items: { itemId: string; quantity: number; optionIds: string[] }[];
  notes?: string | null;
}

export interface Quote {
  subtotal: number;
  deliveryFee: number;
  total: number;
  deliverable: boolean;
  /** Why it can't go yet (outside the area, under the minimum), in the guest's language. */
  message?: string;
}

export interface Placed {
  number: string;
  subtotal: number;
  deliveryFee: number;
  total: number;
  placedAt: string;
}

/** Problems come back in the guest's language; null means no connection or no message. */
export type Posted<T> = { ok: true; data: T } | { ok: false; status: number; error: string | null };

async function post<T>(path: string, body: unknown): Promise<Posted<T>> {
  try {
    const res = await fetch(`${config.guestBaseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
    const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    if (res.ok && json) return { ok: true, data: json };
    return { ok: false, status: res.status, error: json?.error ?? null };
  } catch {
    return { ok: false, status: 0, error: null };
  }
}

/** Through the guest worker, like the web checkout: it checks the branch takes orders and limits each connection. */
export const quoteOrder = (token: string, body: GuestOrderBody) => post<Quote>(`/m/${encodeURIComponent(token)}/order/quote`, body);
export const placeOrder = (token: string, body: GuestOrderBody) => post<Placed>(`/m/${encodeURIComponent(token)}/order`, body);
