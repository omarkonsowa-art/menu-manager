import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import MapView, { type Region } from "react-native-maps";
import type { Point } from "./location";
import { colors, radius } from "./theme";

/** Cairo, for a guest who hasn't shared a location yet. */
const CAIRO: Point = { lat: 30.0444, lng: 31.2357 };
const CLOSE = { latitudeDelta: 0.004, longitudeDelta: 0.004 };
const FAR = { latitudeDelta: 0.08, longitudeDelta: 0.08 };

/**
 * The map on "new address": the pin stays in the middle and the guest moves the map under it, the
 * way delivery apps do. Every move the guest makes sets the pin; "Use my location" moves the map.
 */
export function PinMap({ pin, onPin }: { pin: Point | null; onPin: (p: Point) => void }) {
  const map = useRef<MapView>(null);
  const shown = useRef<Point | null>(null);
  useEffect(() => {
    if (!pin || (shown.current && Math.abs(shown.current.lat - pin.lat) < 1e-6 && Math.abs(shown.current.lng - pin.lng) < 1e-6)) return;
    shown.current = pin;
    map.current?.animateToRegion({ latitude: pin.lat, longitude: pin.lng, ...CLOSE }, 350);
  }, [pin]);

  const start = pin ?? CAIRO;
  return (
    <View style={styles.wrap}>
      <MapView
        ref={map}
        style={StyleSheet.absoluteFill}
        initialRegion={{ latitude: start.lat, longitude: start.lng, ...(pin ? CLOSE : FAR) }}
        onRegionChangeComplete={(r: Region, details?: { isGesture?: boolean }) => {
          // Only the guest's own moves set the pin, never the map settling on the opening view.
          if (details?.isGesture === false || (!details && !shown.current && !pin)) return;
          const p = { lat: r.latitude, lng: r.longitude };
          shown.current = p;
          onPin(p);
        }}
        showsUserLocation
        showsMyLocationButton={false}
        toolbarEnabled={false}
        rotateEnabled={false}
        pitchEnabled={false}
      />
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
