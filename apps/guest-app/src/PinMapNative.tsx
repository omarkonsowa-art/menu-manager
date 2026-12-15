import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import Mapbox, { Camera, LocationPuck, MapView } from "@rnmapbox/maps";
import { config } from "./config";
import type { Point } from "./location";
import { colors, radius } from "./theme";

// Mapbox on both phones, like the dashboard. The public token comes from the EAS variable
// MAPBOX_PUBLIC_TOKEN (app.config.js); without it the map stays blank and "Use my location" still works.
if (config.mapboxToken) void Mapbox.setAccessToken(config.mapboxToken);

/** Cairo, for a guest who hasn't shared a location yet. */
const CAIRO: Point = { lat: 30.0444, lng: 31.2357 };
const CLOSE = 16.5;
const FAR = 12;

/**
 * The map on "new address": the pin stays in the middle and the guest moves the map under it, the
 * way delivery apps do. Every move the guest makes sets the pin; "Use my location" moves the map.
 */
export function PinMapNative({ pin, onPin }: { pin: Point | null; onPin: (p: Point) => void }) {
  const camera = useRef<Camera>(null);
  const shown = useRef<Point | null>(null);
  // Set when the guest touches the map, so only their own moves set the pin, never the map
  // settling on the opening view or flying to "Use my location".
  const touched = useRef(false);
  useEffect(() => {
    if (!pin || (shown.current && Math.abs(shown.current.lat - pin.lat) < 1e-6 && Math.abs(shown.current.lng - pin.lng) < 1e-6)) return;
    shown.current = pin;
    camera.current?.setCamera({ centerCoordinate: [pin.lng, pin.lat], zoomLevel: CLOSE, animationDuration: 350, animationMode: "easeTo" });
  }, [pin]);

  const start = pin ?? CAIRO;
  return (
    <View style={styles.wrap} onTouchStart={() => (touched.current = true)}>
      <MapView
        style={StyleSheet.absoluteFill}
        styleURL={Mapbox.StyleURL.Street}
        onMapIdle={(state) => {
          if (!touched.current) return;
          touched.current = false;
          const [lng, lat] = state.properties.center;
          if (lat === undefined || lng === undefined) return;
          const p = { lat, lng };
          shown.current = p;
          onPin(p);
        }}
        rotateEnabled={false}
        pitchEnabled={false}
        scaleBarEnabled={false}
        compassEnabled={false}
      >
        <Camera ref={camera} defaultSettings={{ centerCoordinate: [start.lng, start.lat], zoomLevel: pin ? CLOSE : FAR }} />
        <LocationPuck />
      </MapView>
      <View pointerEvents="none" style={styles.center}>
        <View style={styles.pin}>
          <View style={styles.head}>
            <View style={styles.dot} />
          </View>
          <View style={styles.stem} />
        </View>
        <View style={styles.shadow} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { height: 240, borderRadius: radius.card, borderWidth: 2, borderColor: colors.ink, overflow: "hidden", backgroundColor: colors.line },
  center: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  // Drawn so its tip sits on the map's centre.
  pin: { alignItems: "center", marginBottom: 46 },
  head: { width: 30, height: 30, borderRadius: 15, backgroundColor: colors.orange, borderWidth: 2.5, borderColor: colors.ink, alignItems: "center", justifyContent: "center" },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.cream },
  stem: { width: 3, height: 16, backgroundColor: colors.ink },
  shadow: { position: "absolute", width: 12, height: 5, borderRadius: 6, backgroundColor: "rgba(20,17,15,0.35)" },
});
