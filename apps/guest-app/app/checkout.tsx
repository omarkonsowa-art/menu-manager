import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TextInput, View, type TextInputProps } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { formatMoney } from "@menu/core";
import { placeOrder, quoteOrder, type GuestOrderBody, type Quote } from "../src/api";
import { useI18n } from "../src/i18n";
import { useReady } from "../src/store";
import { colors, radius } from "../src/theme";
import { Body, Button, Heading, Row, Segmented, Strong, ui } from "../src/ui";

type Channel = "delivery" | "pickup";
interface Contact {
  name: string;
  phone: string;
  street: string;
  building: string;
  floor: string;
  flat: string;
  landmark: string;
}
const EMPTY: Contact = { name: "", phone: "", street: "", building: "", floor: "", flat: "", landmark: "" };
const CONTACT_KEY = "contact";
type Pin = { lat: number; lng: number };

/** Building, floor and flat go into the one address line the API takes, labelled in the guest's language. */
function addressText(c: Contact, labels: { building: string; floor: string; flat: string }): string {
  return [c.street.trim(), c.building.trim() && `${labels.building} ${c.building.trim()}`, c.floor.trim() && `${labels.floor} ${c.floor.trim()}`, c.flat.trim() && `${labels.flat} ${c.flat.trim()}`].filter(Boolean).join("، ");
}

/**
 * Checkout: delivery or pickup, where to, who, cash. The server quotes the fee (delivery zones) and
 * prices every line again; the app never sends prices. Details are kept on the phone for next time.
 */
export default function CheckoutScreen() {
  const store = useReady();
  const { t, lang, rtl } = useI18n();
  const insets = useSafeAreaInsets();
  const [channel, setChannel] = useState<Channel>("delivery");
  const [c, setC] = useState<Contact>(EMPTY);
  const [pin, setPin] = useState<Pin | null>(null);
  const [locating, setLocating] = useState<"idle" | "busy" | "done" | "off">("idle");
  const [notes, setNotes] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const asked = useRef(0);

  useEffect(() => {
    void AsyncStorage.getItem(CONTACT_KEY).then((raw) => raw && setC({ ...EMPTY, ...(JSON.parse(raw) as Partial<Contact>) }));
  }, []);

  const token = store?.ready.branch.token;
  const lines = store?.lines ?? [];
  const labels = { building: t.building, floor: t.floor, flat: t.flat };

  const body = useCallback(
    (forOrder: boolean): GuestOrderBody => ({
      lang,
      channel,
      items: lines.map((l) => ({ itemId: l.pid, quantity: l.qty, optionIds: Object.values(l.sel).flat() })),
      ...(forOrder ? { customer: { name: c.name.trim(), phone: c.phone.trim() }, notes: notes.trim() || null } : {}),
      ...(channel === "delivery" && (forOrder || pin || c.street.trim())
        ? { address: { text: addressText(c, labels), area: null, lat: pin?.lat ?? null, lng: pin?.lng ?? null, notes: c.landmark.trim() || null } }
        : {}),
    }),
    [lang, channel, lines, c, pin, notes],
  );

  // Ask for the fee whenever what decides it changes: delivery or pickup, the pin, the order.
  const ask = useCallback(async () => {
    if (!token || !lines.length) return;
    const n = ++asked.current;
    setQuoting(true);
    const r = await quoteOrder(token, body(false));
    if (n !== asked.current) return;
    setQuoting(false);
    if (r.ok) {
      setQuote(r.data);
      setProblem(r.data.deliverable ? null : (r.data.message ?? null));
    } else {
      setQuote(null);
      setProblem(r.error ?? t.failed);
    }
  }, [token, lines, channel, pin]);

  useEffect(() => {
    void ask();
  }, [ask]);

  if (!store) return null;
  const money = (v: number) => formatMoney(v, store.ready.snap.brand.currency, lang);
  const set = (k: keyof Contact) => (v: string) => setC((cur) => ({ ...cur, [k]: v }));

  const locate = async () => {
    setLocating("busy");
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") return setLocating("off");
      const at = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      setPin({ lat: at.coords.latitude, lng: at.coords.longitude });
      setLocating("done");
    } catch {
      setLocating("off");
    }
  };

  const place = async () => {
    const missing = !c.name.trim() ? t.needName : c.phone.replace(/\D/g, "").length < 7 ? t.needPhone : channel === "delivery" && (!c.street.trim() || !c.building.trim()) ? t.needAddress : null;
    if (missing) return setProblem(missing);
    setSending(true);
    setProblem(null);
    const r = await placeOrder(store.ready.branch.token, body(true));
    setSending(false);
    if (!r.ok) return setProblem(r.error ?? t.failed);
    await AsyncStorage.setItem(CONTACT_KEY, JSON.stringify(c));
    store.clear();
    router.dismissAll();
    router.replace({ pathname: "/done", params: { number: r.data.number, total: String(r.data.total), channel } });
  };

  const fee = channel === "pickup" ? 0 : quote?.deliveryFee;
  const total = quote?.total ?? store.subtotal + (fee ?? 0);
  const blocked = sending || !lines.length || (quote != null && !quote.deliverable);

  return (
    <KeyboardAvoidingView style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
        <Heading>{t.checkout}</Heading>

        <Strong style={styles.section}>{t.howGet}</Strong>
        <Segmented<Channel> value={channel} onChange={setChannel} options={[{ value: "delivery", label: t.delivery }, { value: "pickup", label: t.pickup }]} />

        {channel === "delivery" && (
          <View style={styles.block}>
            <Strong style={styles.section}>{t.address}</Strong>
            <Button kind={locating === "done" ? "dark" : "plain"} label={locating === "busy" ? t.locating : locating === "done" ? t.located : t.useLocation} onPress={() => void locate()} disabled={locating === "busy"} />
            {locating === "off" && <Body style={styles.warn}>{t.locationOff}</Body>}
            <Field label={t.street} value={c.street} onChangeText={set("street")} onEndEditing={() => void ask()} autoComplete="street-address" />
            <View style={styles.three}>
              <Field label={t.building} value={c.building} onChangeText={set("building")} style={styles.third} />
              <Field label={t.floor} value={c.floor} onChangeText={set("floor")} style={styles.third} keyboardType="number-pad" />
              <Field label={t.flat} value={c.flat} onChangeText={set("flat")} style={styles.third} />
            </View>
            <Field label={t.landmark} value={c.landmark} onChangeText={set("landmark")} />
          </View>
        )}

        <Strong style={styles.section}>{t.you}</Strong>
        <Field label={t.name} value={c.name} onChangeText={set("name")} autoComplete="name" textContentType="name" />
        <Field label={t.phone} value={c.phone} onChangeText={set("phone")} autoComplete="tel" textContentType="telephoneNumber" keyboardType="phone-pad" />
        <Field label={t.notes} value={notes} onChangeText={setNotes} multiline />

        <Strong style={styles.section}>{t.payment}</Strong>
        <View style={[ui.card, styles.cash]}>
          <Body>{channel === "pickup" ? t.cashPickup : t.cash}</Body>
        </View>

        <View style={[ui.card, styles.totals]}>
          <Row label={t.subtotal} value={money(quote?.subtotal ?? store.subtotal)} />
          {channel === "delivery" && <Row label={t.delivery} value={quoting ? "…" : fee == null ? "—" : fee === 0 ? t.free : money(fee)} />}
          <Row label={t.total} value={money(total)} strong />
        </View>
        {problem && <Body style={styles.warn}>{problem}</Body>}
      </ScrollView>
      <View style={[styles.bar, { paddingBottom: insets.bottom + 12 }]}>
        {sending ? <ActivityIndicator color={colors.forest} /> : <Button label={t.place} trailing={money(total)} onPress={() => void place()} disabled={blocked} />}
      </View>
    </KeyboardAvoidingView>
  );
}

function Field({ label, style, ...rest }: TextInputProps & { label: string }) {
  const { font, rtl } = useI18n();
  return (
    <View style={[styles.field, style]}>
      <Body style={styles.label}>{label}</Body>
      <TextInput {...rest} placeholderTextColor={colors.muted} style={[styles.input, rest.multiline && styles.multi, { fontFamily: font.body, textAlign: rtl ? "right" : "left" }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  list: { padding: 16, paddingTop: 24, paddingBottom: 140, gap: 10 },
  section: { fontSize: 17, marginTop: 14 },
  block: { gap: 10 },
  three: { flexDirection: "row", gap: 8 },
  third: { flex: 1 },
  field: { gap: 4 },
  label: { fontSize: 13, color: colors.muted },
  input: { minHeight: 50, borderWidth: 2, borderColor: colors.ink, borderRadius: 14, paddingHorizontal: 14, backgroundColor: colors.card, color: colors.ink, fontSize: 16 },
  multi: { minHeight: 80, paddingTop: 12, textAlignVertical: "top" },
  cash: { borderRadius: radius.card },
  totals: { gap: 6, marginTop: 8 },
  warn: { color: colors.tomato, fontSize: 14 },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, padding: 16, backgroundColor: colors.cream, borderTopWidth: 2, borderTopColor: colors.ink },
});
