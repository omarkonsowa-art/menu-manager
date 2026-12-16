import { Linking, Platform } from "react-native";

/** A branch in Apple Maps on iPhone, Google Maps (app or web) elsewhere. */
export function openMap(at: { lat: number; lng: number }, name: string) {
  const q = encodeURIComponent(name);
  const url = Platform.OS === "ios" ? `https://maps.apple.com/?ll=${at.lat},${at.lng}&q=${q}` : `https://www.google.com/maps/search/?api=1&query=${at.lat},${at.lng}`;
  void Linking.openURL(url);
}
