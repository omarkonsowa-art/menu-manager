import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "../src/i18n";
import { currentPoint, precisePoint, type Point } from "../src/location";
import { PinMap } from "../src/PinMap";
import { newId, useStore } from "../src/store";
import { colors } from "../src/theme";
import { Body, Button, Field, Heading } from "../src/ui";

/** A new delivery address, kept on this phone. The pin decides who delivers and the fee. */
export default function AddressScreen() {
  const store = useStore();
  const { t, rtl } = useI18n();
  const insets = useSafeAreaInsets();
  const [pin, setPin] = useState<Point | null>(null);
  const [locating, setLocating] = useState<"idle" | "busy" | "off">("idle");
  const [f, setF] = useState({ label: store.addresses.length ? "" : t.labelHome, street: "", building: "", floor: "", flat: "", landmark: "" });
  const set = (k: keyof typeof f) => (v: string) => setF((cur) => ({ ...cur, [k]: v }));

  // Start the map where the phone is when location is already allowed; never ask on open.
  useEffect(() => {
    void currentPoint(false).then((p) => p && setPin((cur) => cur ?? p));
  }, []);

  const locate = async () => {
    setLocating("busy");
    const p = await precisePoint();
    setPin(p);
    setLocating(p ? "idle" : "off");
  };

  const ok = !!f.street.trim() && !!f.building.trim();
  const save = () => {
    store.saveAddress({ id: newId(), label: f.label.trim() || t.labelHome, street: f.street.trim(), building: f.building.trim(), floor: f.floor.trim(), flat: f.flat.trim(), landmark: f.landmark.trim(), lat: pin?.lat ?? null, lng: pin?.lng ?? null });
    router.back();
  };

  return (
    <KeyboardAvoidingView style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 120 }]} keyboardShouldPersistTaps="handled">
        <Heading>{t.addressTitle}</Heading>
        <Body style={styles.muted}>{t.pinFirst}</Body>
        <PinMap pin={pin} onPin={setPin} />
        {Platform.OS !== "web" && <Body style={styles.muted}>{t.pinMove}</Body>}
        <Button kind={pin ? "dark" : "plain"} label={locating === "busy" ? t.locating : pin ? t.located : t.useLocation} onPress={() => void locate()} disabled={locating === "busy"} />
        {locating === "off" && <Body style={styles.warn}>{t.locationOff}</Body>}
        <Field label={t.label} value={f.label} onChangeText={set("label")} />
        <Field label={t.street} value={f.street} onChangeText={set("street")} autoComplete="street-address" />
        <View style={styles.three}>
          <Field label={t.building} value={f.building} onChangeText={set("building")} style={styles.third} />
          <Field label={t.floor} value={f.floor} onChangeText={set("floor")} style={styles.third} keyboardType="number-pad" />
          <Field label={t.flat} value={f.flat} onChangeText={set("flat")} style={styles.third} />
        </View>
        <Field label={t.landmark} value={f.landmark} onChangeText={set("landmark")} />
      </ScrollView>
      <View style={[styles.bar, { paddingBottom: insets.bottom + 12 }]}>
        <Button label={t.saveAddress} onPress={save} disabled={!ok} />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  body: { padding: 20, paddingTop: 28, gap: 12 },
  muted: { color: colors.muted, fontSize: 14 },
  warn: { color: colors.tomato, fontSize: 14 },
  three: { flexDirection: "row", gap: 8 },
  third: { flex: 1 },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 16, paddingTop: 12, backgroundColor: colors.cream, borderTopWidth: 2, borderTopColor: colors.ink },
});
