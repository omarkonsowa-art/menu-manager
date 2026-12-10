import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { formatMoney } from "@menu/core";
import { placeOrder, quoteOrder, type GuestOrderBody, type Quote } from "../src/api";
import { useI18n } from "../src/i18n";
import { useSession } from "../src/session";
import { useReady, type SavedAddress } from "../src/store";
import { followOrder } from "../src/push";
import { colors } from "../src/theme";
import { Back, Body, Button, Field, Heading, Row, Strong, ui } from "../src/ui";

const CONTACT_KEY = "contact";

/** Building, floor and flat go into the one address line the API takes, labelled in the guest's language. */
function addressText(a: SavedAddress, labels: { building: string; floor: string; flat: string }): string {
  return [a.street, a.building && `${labels.building} ${a.building}`, a.floor && `${labels.floor} ${a.floor}`, a.flat && `${labels.flat} ${a.flat}`].filter(Boolean).join("، ");
}

/**
 * Checkout, the last step: delivery or pickup and the place were chosen at the start, so this is
 * who, notes, cash and the total. The server quotes the fee and prices every line again; the app
 * never sends prices. Name and phone are kept on the phone for next time.
 */
export default function CheckoutScreen() {
  const store = useReady();
  const { t, lang, rtl } = useI18n();
  const insets = useSafeAreaInsets();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const asked = useRef(0);

  const account = useSession().customer;
  useEffect(() => {
    // The signed-in account first; the last contact used on this phone otherwise.
    if (account) {
      setName(account.name ?? "");
      setPhone(account.phone);
      return;
    }
    void AsyncStorage.getItem(CONTACT_KEY).then((raw) => {
      if (!raw) return;
      const c = JSON.parse(raw) as { name?: string; phone?: string };
      setName(c.name ?? "");
      setPhone(c.phone ?? "");
    });
  }, [account]);

  const mode = store?.mode;
  const channel = mode?.channel ?? "pickup";
  const address = mode?.channel === "delivery" ? (store?.addresses.find((a) => a.id === mode.addressId) ?? null) : null;
  const token = store?.ready.branch.token;
  const lines = store?.lines ?? [];

  const body = useCallback(
    (forOrder: boolean): GuestOrderBody => ({
      lang,
      channel,
      items: lines.map((l) => ({ itemId: l.pid, quantity: l.qty, optionIds: Object.values(l.sel).flat() })),
      ...(forOrder ? { customer: { name: name.trim(), phone: phone.trim() }, notes: notes.trim() || null } : {}),
      ...(channel === "delivery" && address
        ? { address: { text: addressText(address, { building: t.building, floor: t.floor, flat: t.flat }), area: null, lat: address.lat, lng: address.lng, notes: address.landmark || null } }
        : {}),
    }),
    [lang, channel, lines, name, phone, notes, address, t],
  );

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
  }, [token, lines, channel, address?.id]);

  useEffect(() => {
    void ask();
  }, [ask]);

  if (!store) return null;
  const { snap, branch } = store.ready;
  const money = (v: number) => formatMoney(v, snap.brand.currency, lang);

  const place = async () => {
    const missing = !name.trim() ? t.needName : phone.replace(/\D/g, "").length < 7 ? t.needPhone : channel === "delivery" && !address ? t.needAddress : null;
    if (missing) return setProblem(missing);
    setSending(true);
    setProblem(null);
    const r = await placeOrder(branch.token, body(true));
    setSending(false);
    if (!r.ok) return setProblem(r.error ?? t.failed);
    await AsyncStorage.setItem(CONTACT_KEY, JSON.stringify({ name: name.trim(), phone: phone.trim() }));
    store.recordOrder({
      number: r.data.number,
      total: r.data.total,
      channel,
      placedAt: r.data.placedAt,
      branchId: branch.id,
      branchName: branch.name,
      currency: snap.brand.currency,
      lines,
      names: lines.map((l) => snap.products[l.pid]?.name ?? { en: "", ar: "" }),
      trackToken: r.data.trackToken ?? null,
    });
    store.clear();
    // Ask for notifications now (the guest just ordered, so the reason is plain) and start the live banner.
    if (r.data.trackToken)
      void followOrder(r.data.trackToken, { number: r.data.number, status: "confirmed", title: t.status.confirmed, body: `${t.number} ${r.data.number}`, step: 0, steps: 5, etaEarliest: null, etaLatest: null, driver: null, pin: null, rtl: lang === "ar" }, lang);
    router.dismissAll();
    router.replace({ pathname: "/done", params: { number: r.data.number, total: String(r.data.total), channel } });
  };

  const fee = channel === "pickup" ? 0 : quote?.deliveryFee;
  const total = quote?.total ?? store.subtotal + (fee ?? 0);
  const blocked = sending || !lines.length || (quote != null && !quote.deliverable);

  return (
    <KeyboardAvoidingView style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={[styles.list, { paddingTop: insets.top + 12 }]} keyboardShouldPersistTaps="handled">
        <View style={styles.topRow}>
          <Back />
          <Body style={styles.muted}>{t.step(3, 3)}</Body>
        </View>
        <Heading>{t.checkout}</Heading>

        <Pressable accessibilityRole="button" onPress={() => router.push("/start")} style={[ui.card, styles.where]}>
          <View style={{ flex: 1, gap: 2 }}>
            <Body style={styles.muted}>{channel === "delivery" ? t.deliveringTo : t.pickupFrom}</Body>
            <Strong>{channel === "delivery" && address ? address.label : branch.name[lang] || branch.name.en}</Strong>
            {channel === "delivery" && address && <Body style={styles.muted} numberOfLines={2}>{addressText(address, { building: t.building, floor: t.floor, flat: t.flat })}</Body>}
          </View>
          <Strong style={styles.change}>{t.change}</Strong>
        </Pressable>

        <Strong style={styles.section}>{t.you}</Strong>
        <Field label={t.name} value={name} onChangeText={setName} autoComplete="name" textContentType="name" />
        <Field label={t.phone} value={phone} onChangeText={setPhone} autoComplete="tel" textContentType="telephoneNumber" keyboardType="phone-pad" />
        <Field label={t.notes} value={notes} onChangeText={setNotes} multiline />

        <Strong style={styles.section}>{t.payment}</Strong>
        <View style={ui.card}>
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
        {sending ? <ActivityIndicator color={colors.forest} style={{ minHeight: 54 }} /> : <Button label={t.place} trailing={money(total)} onPress={() => void place()} disabled={blocked} />}
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  list: { padding: 16, paddingBottom: 140, gap: 10 },
  topRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  muted: { color: colors.muted, fontSize: 13 },
  where: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 6 },
  change: { color: colors.forest },
  section: { fontSize: 17, marginTop: 14 },
  totals: { gap: 6, marginTop: 8 },
  warn: { color: colors.tomato, fontSize: 14 },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, padding: 16, backgroundColor: colors.cream, borderTopWidth: 2, borderTopColor: colors.ink },
});
