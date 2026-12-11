import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { formatMoney } from "@menu/core";
import { placeOrder, quoteOrder, type GuestOrderBody, type Quote } from "../src/api";
import { useI18n } from "../src/i18n";
import { useSession } from "../src/session";
import { useReady } from "../src/store";
import { addressText } from "../src/where";
import { followOrder } from "../src/push";
import { colors } from "../src/theme";
import { Receipt } from "../src/receipt";
import { priceLines } from "../src/store";
import { Back, Body, Button, Field, Heading, Strong, ui } from "../src/ui";

const CONTACT_KEY = "contact";

/**
 * The order and checkout on one page (Omar, 10 Dec): View order opens it, the guest reads the order
 * as a till receipt (changing quantities right on it), confirms where it goes and who it's for, and
 * places it at the end. Delivery or pickup and the place were chosen at the start. The server quotes
 * the fee and prices every line again; the app never sends prices.
 */
export default function OrderScreen() {
  const store = useReady();
  const { t, lang, rtl } = useI18n();
  const insets = useSafeAreaInsets();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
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
      ...(forOrder ? { customer: { name: name.trim(), phone: phone.trim() }, notes: null } : {}),
      ...(channel === "delivery" && address
        ? { address: { text: addressText(address, { building: t.building, floor: t.floor, flat: t.flat }), area: null, lat: address.lat, lng: address.lng, notes: address.landmark || null } }
        : {}),
    }),
    [lang, channel, lines, name, phone, address, t],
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

  const amounts = priceLines(snap, lines);
  const receiptLines = lines.map((line, i) => {
    const p = snap.products[line.pid];
    const picks = p ? p.optionGroups.flatMap((g) => g.options.filter((o) => line.sel[g.id]?.includes(o.id)).map((o) => o.name[lang] || o.name.en)) : [];
    return { key: `${line.pid}-${i}`, name: p ? p.name[lang] || p.name.en : "", picks, qty: line.qty, amount: money(amounts[i] ?? 0), onQty: (n: number) => store.setQty(i, n) };
  });
  const when = new Date().toLocaleString(lang === "ar" ? "ar-EG" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const fee = channel === "pickup" ? 0 : quote?.deliveryFee;
  const total = quote?.total ?? store.subtotal + (fee ?? 0);
  const blocked = sending || !lines.length || (quote != null && !quote.deliverable);

  if (!lines.length)
    return (
      <View style={[styles.screen, styles.empty, { direction: rtl ? "rtl" : "ltr" }]}>
        <Heading>{t.yourOrder}</Heading>
        <Body style={styles.muted}>{t.emptyOrder}</Body>
        <Button label={t.backToMenu} kind="dark" onPress={() => router.back()} />
      </View>
    );

  return (
    <KeyboardAvoidingView style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={[styles.list, { paddingTop: insets.top + 12 }]} keyboardShouldPersistTaps="handled">
        <View style={styles.topRow}>
          <Back />
        </View>
        <Heading>{t.yourOrder}</Heading>

        <Receipt
          title={snap.brand.name[lang] || snap.brand.name.en}
          subtitle={[branch.name[lang] || branch.name.en, when]}
          lines={receiptLines}
          rows={[
            { label: t.subtotal, value: money(quote?.subtotal ?? store.subtotal) },
            ...(channel === "delivery" ? [{ label: t.delivery, value: quoting ? "…" : fee == null ? "—" : fee === 0 ? t.free : money(fee) }] : []),
          ]}
          total={{ label: t.total, value: money(total) }}
          where={{
            heading: channel === "delivery" ? t.deliveringTo : t.pickupFrom,
            name: channel === "delivery" ? (address?.label ?? t.needAddress) : branch.name[lang] || branch.name.en,
            lines: channel === "delivery" && address ? [addressText(address, { building: t.building, floor: t.floor, flat: t.flat })] : [],
            changeLabel: t.change,
            onChange: () => router.push("/start"),
          }}
          footer={`${channel === "pickup" ? t.cashPickup : t.cash} · ${t.receiptThanks}`}
        />

        {/* Just the receipt and where it goes (Omar, 11 Dec): name and phone come from the account.
            A name field shows only if the account has none yet, since the branch needs one to call out. */}
        {account && !account.name?.trim() && (
          <Field label={t.name} value={name} onChangeText={setName} autoComplete="name" textContentType="name" />
        )}

        {problem && <Body style={styles.warn}>{problem}</Body>}
        {/* At the end, so the guest scrolls past the whole order before placing it. */}
        <View style={[styles.end, { paddingBottom: insets.bottom + 12 }]}>
          {sending ? <ActivityIndicator color={colors.forest} style={{ minHeight: 54 }} /> : <Button label={t.place} trailing={money(total)} onPress={() => void place()} disabled={blocked} />}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  list: { padding: 16, gap: 10 },
  topRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  muted: { color: colors.muted, fontSize: 13 },
  section: { fontSize: 17, marginTop: 14 },
  empty: { alignItems: "center", justifyContent: "center", gap: 16, padding: 24 },
  warn: { color: colors.tomato, fontSize: 14 },
  end: { marginTop: 18 },
});
