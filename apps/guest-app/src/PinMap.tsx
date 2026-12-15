import type { ComponentType } from "react";
import Constants, { ExecutionEnvironment } from "expo-constants";
import type { Point } from "./location";

type Props = { pin: Point | null; onPin: (p: Point) => void };

/**
 * The Mapbox map needs its native code, which Expo Go doesn't have (only our own builds do). Load it
 * only when it can run; otherwise show no map, and "Use my location" plus the typed address still
 * set the delivery spot, as on the web build.
 */
function load(): ComponentType<Props> | null {
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return null;
  try {
    return (require("./PinMapNative") as typeof import("./PinMapNative")).PinMapNative;
  } catch {
    return null;
  }
}

const Native = load();

/** Whether this build shows a map (no map in Expo Go or on the web). */
export const hasMap = Native !== null;

export function PinMap(props: Props) {
  return Native ? <Native {...props} /> : null;
}
