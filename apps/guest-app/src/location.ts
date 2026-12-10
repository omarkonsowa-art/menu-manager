import * as Location from "expo-location";

export type Point = { lat: number; lng: number };
let last: { at: number; point: Point } | null = null;

/**
 * Where the phone is now, for "closest address" and "nearest branch". Asks for permission the first
 * time; null when the guest says no or the phone can't tell. A fix stays good for two minutes.
 */
export async function currentPoint(ask = true): Promise<Point | null> {
  if (last && Date.now() - last.at < 120_000) return last.point;
  try {
    const perm = ask ? await Location.requestForegroundPermissionsAsync() : await Location.getForegroundPermissionsAsync();
    if (perm.status !== "granted") return null;
    const known = await Location.getLastKnownPositionAsync({ maxAge: 120_000 });
    const pos = known ?? (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }));
    last = { at: Date.now(), point: { lat: pos.coords.latitude, lng: pos.coords.longitude } };
    return last.point;
  } catch {
    return null;
  }
}

/** A precise fix for pinning a new address. */
export async function precisePoint(): Promise<Point | null> {
  try {
    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== "granted") return null;
    const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
    last = { at: Date.now(), point: { lat: pos.coords.latitude, lng: pos.coords.longitude } };
    return last.point;
  } catch {
    return null;
  }
}
