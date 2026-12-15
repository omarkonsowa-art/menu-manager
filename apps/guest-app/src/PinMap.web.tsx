import type { Point } from "./location";

/** No map on the web build (the native map is phone-only); "Use my location" still sets the pin. */
export function PinMap(_: { pin: Point | null; onPin: (p: Point) => void }) {
  return null;
}

export const hasMap = false;
