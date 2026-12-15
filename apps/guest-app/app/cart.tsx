import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { formatMoney } from "@menu/core";
import { cancelRedemption, fetchPayment, placeOrder, quoteOrder, startPayment, type GuestOrderBody, type PayMethod, type PaymentState, type Quote } from "../src/api";
import { affordableDiscounts, heldDiscount, useMarketplace } from "../src/rewards";
import { count } from "../src/loyalty";
import { useI18n } from "../src/i18n";
import { useSession } from "../src/session";
import { useReady } from "../src/store";
import { addressText } from "../src/where";
import { followOrder } from "../src/push";
import { hasEmbeddedPaymob, PaymobCardView, payWithPaymob, type PaymobKeys } from "../src/paymob";
import { colors, radius } from "../src/theme";
import { Receipt } from "../src/receipt";
import { priceLines } from "../src/store";
import { Back, Body, Button, Field, Heading, Strong, ui } from "../src/ui";

const CONTACT_KEY = "contact";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * After the payment page closes: the provider tells the server (not the app) whether the money came,
 * so ask for a little while. Null when it's still unknown (no connection, or the bank is slow).
 */
async function paymentOutcome(id: string, lang: "ar" | "en"): Promise<PaymentState | null> {
  for (let i = 0; i < 15; i++) {
    const r = await fetchPayment(id, lang).catch(() => null);
    if (r && r.state !== "pending") return r;
    await sleep(i < 5 ? 1500 : 3000);
  }
  return null;
}

/**
 * The order and checkout on one page (Omar, 10 Dec): View order opens it, the guest reads the order
 * as a till receipt (changing quantities right on it), confirms where it goes and who it's for, and
 * places it at the end. Delivery or pickup and the place were chosen at the start. The server quotes
 * the fee and prices every line again; the app never sends prices. A discount reward the guest holds
 * (taken on the rewards screen) is sent with the order and shows on the receipt; the server checks it.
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
  const [paying, setPaying] = useState<"cash" | PayMethod>("cash");
  /** A card payment started with Paymob's fields showing on this page (builds that have them). */
  const [cardPay, setCardPay] = useState<{ paymentId: string; keys: PaymobKeys } | null>(null);
  const asked = useRef(0);

  const { customer: account, token: session } = useSession();
  const market = useMarketplace();
  const [skipped, setSkipped] = useState<string | null>(null);
  const held = heldDiscount(market.redemptions);
  const reward = held && held.id !== skipped ? held : null;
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
      // When the quote said the reward can't be used here, the order goes at the price shown, without it.
      ...(reward && !(forOrder && quote?.rewardMessage) ? { redemptionId: reward.id } : {}),
      ...(channel === "delivery" && address
        ? { address: { text: addressText(address, { building: t.building, floor: t.floor, flat: t.flat }), area: null, lat: address.lat, lng: address.lng, notes: address.landmark || null } }
        : {}),
    }),
    [lang, channel, lines, name, phone, address, t, reward?.id, quote?.rewardMessage],
  );

  const ask = useCallback(async () => {
    if (!token || !lines.length) return;
    const n = ++asked.current;
    setQuoting(true);
    const r = await quoteOrder(token, body(false), session);
    if (n !== asked.current) return;
    setQuoting(false);
    if (r.ok) {
      setQuote(r.data);
      setProblem(r.data.deliverable ? null : (r.data.message ?? null));
    } else {
      setQuote(null);
      setProblem(r.error ?? t.failed);
    }
  }, [token, lines, channel, address?.id, reward?.id]);

  useEffect(() => {
    void ask();
  }, [ask]);
  // A changed order or way to pay makes the started payment stale; the guest presses Pay again.
  useEffect(() => setCardPay(null), [ask, paying]);

  if (!store) return null;
  const { snap, branch } = store.ready;
  const money = (v: number) => formatMoney(v, snap.brand.currency, lang);
  /** "−EGP 50"; in Arabic the minus stays on its number ("‎−50 ج.م"). */
  const off = (v: number) => (lang === "ar" ? money(v).replace(/^([\d.]+)/, "\u2066−$1\u2069") : `−${money(v)}`);

  const place = async () => {
    const missing = !name.trim() ? t.needName : phone.replace(/\D/g, "").length < 7 ? t.needPhone : channel === "delivery" && !address ? t.needAddress : null;
    if (missing) return setProblem(missing);
    setSending(true);
    setProblem(null);
    if (online) return void payOnline();
    const r = await placeOrder(branch.token, body(true), session);
    setSending(false);
    if (!r.ok) {
      // The reward may have run out or been used meanwhile: fetch it again so the receipt tells the truth.
      if (reward) market.reload();
      return setProblem(r.error ?? t.failed);
    }
    await finish(r.data, false);
  };

  /** The order is in (placed cash, or paid online): keep it, empty the cart, and say so. */
  const finish = async (o: { number: string; total: number; placedAt: string; trackToken?: string | null }, paid: boolean) => {
    await AsyncStorage.setItem(CONTACT_KEY, JSON.stringify({ name: name.trim(), phone: phone.trim() }));
    store.recordOrder({
      number: o.number,
      total: o.total,
      channel,
      placedAt: o.placedAt,
      branchId: branch.id,
      branchName: branch.name,
      currency: snap.brand.currency,
      lines,
      names: lines.map((l) => snap.products[l.pid]?.name ?? { en: "", ar: "" }),
      trackToken: o.trackToken ?? null,
    });
    store.clear();
    // Ask for notifications now (the guest just ordered, so the reason is plain) and start the live banner.
    if (o.trackToken)
      void followOrder(o.trackToken, { number: o.number, status: "confirmed", title: t.status.confirmed, body: `${t.number} ${o.number}`, step: 0, steps: 5, etaEarliest: null, etaLatest: null, driver: null, pin: null, rtl: lang === "ar" }, lang);
    router.dismissAll();
    router.replace({ pathname: "/done", params: { number: o.number, total: String(o.total), channel, ...(paid ? { paid: "1" } : {}) } });
  };

  /**
   * Card: Paymob's card fields right on this page where the build has its embedded view, else its card
   * screen over the app. Apple Pay: Paymob's native checkout (src/paymob.ts), in Apple's own sheet. Wallets, and builds without the SDK (Expo Go), use the provider's page in the system browser
   * sheet, which comes back to mabroom://payment. Either way the server decides whether it's paid, and
   * the cart stays until it is.
   */
  const payOnline = async () => {
    const r = await startPayment(branch.token, body(true), paying as PayMethod, session);
    if (!r.ok) {
      setSending(false);
      if (reward) market.reload();
      return setProblem(r.error ?? t.failed);
    }
    const embed = r.data.embed?.provider === "paymob" ? r.data.embed : null;
    if (embed && paying === "card" && hasEmbeddedPaymob) {
      // Card: Paymob's fields open here on the page, with their own Pay button (onCard below).
      setSending(false);
      return setCardPay({ paymentId: r.data.paymentId, keys: embed });
    }
    const sdk = embed ? await payWithPaymob(embed, snap.brand.name[lang] || snap.brand.name.en).catch(() => null) : null;
    if (sdk === "cancelled" || sdk === "fail") {
      // Closed or declined in Paymob's screen: nothing was taken, so the guest can simply try again.
      setSending(false);
      return setProblem(sdk === "fail" ? t.payFailed : null);
    }
    if (sdk == null) await WebBrowser.openAuthSessionAsync(r.data.checkoutUrl, "mabroom://payment").catch(() => null);
    await settle(r.data.paymentId);
  };

  /** Paymob's answer from the fields on the page. A decline keeps the fields, so the guest can try another card. */
  const onCard = (o: "success" | "fail" | "cancelled" | "pending") => {
    if (!cardPay) return;
    if (o === "fail") return setProblem(t.payFailed);
    if (o === "cancelled") return setProblem(null);
    setSending(true);
    void settle(cardPay.paymentId);
  };

  /** Asks our server whether the payment went through; it alone decides, and the cart stays until it's paid. */
  const settle = async (paymentId: string) => {
    setProblem(t.checkingPay);
    const outcome = await paymentOutcome(paymentId, lang);
    setSending(false);
    if (outcome?.state === "paid" && outcome.order) {
      setProblem(null);
      return finish(outcome.order, true);
    }
    setCardPay(null);
    setProblem(outcome ? t.payFailed : t.payWait);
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
  // Online payment only where the server offers it; cash otherwise, as before.
  // Online payment only where the server offers that method (Apple Pay only on iPhone); cash otherwise.
  const methods = (quote?.payOnline ? (quote.payMethods ?? ["card"]) : []).filter((m) => m !== "apple_pay" || Platform.OS === "ios");
  const online = paying !== "cash" && methods.includes(paying);
  const methodLabel: Record<PayMethod, string> = { card: t.payCard, apple_pay: t.payApple, wallet: t.payWallet };
  const discount = reward && quote && !quote.rewardMessage ? (quote.discount ?? 0) : 0;
  const spendable = !reward && !held ? affordableDiscounts(market.rewards) : [];
  const tokens = market.rewards?.enabled ? market.rewards.tokens : 0;
  const dropReward = async () => {
    if (!reward || !session) return;
    setSkipped(reward.id);
    // Tokens back to the wallet; if that fails the hold simply runs out.
    await cancelRedemption(session, reward.id, lang).catch(() => undefined);
    market.reload();
  };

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
      {/* Back and the title stay pinned at the top, Place order at the bottom (Omar, 15 Dec). */}
      <View style={[styles.top, { paddingTop: insets.top + 12 }]}>
        <Back />
        <Heading style={styles.topTitle}>{t.yourOrder}</Heading>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">

        <Receipt
          title={snap.brand.name[lang] || snap.brand.name.en}
          subtitle={[branch.name[lang] || branch.name.en, when]}
          lines={receiptLines}
          rows={[
            { label: t.subtotal, value: money(quote?.subtotal ?? store.subtotal) },
            ...(discount > 0 && reward ? [{ label: t.rewardLine(reward.name[lang] || reward.name.en), value: off(discount) }] : []),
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
          footer={`${online ? methodLabel[paying as PayMethod] : channel === "pickup" ? t.cashPickup : t.cash} · ${t.receiptThanks}`}
        />

        {/* Pickup: where the branch is, opened in the phone's maps app (Omar, 15 Dec). */}
        {channel === "pickup" && branch.location && (
          <Button label={t.branchLocation} onPress={() => openMap(branch.location!, branch.name[lang] || branch.name.en)} />
        )}

        {/* Just the receipt and where it goes (Omar, 11 Dec): name and phone come from the account.
            A name field shows only if the account has none yet, since the branch needs one to call out. */}
        {account && !account.name?.trim() && (
          <Field label={t.name} value={name} onChangeText={setName} autoComplete="name" textContentType="name" />
        )}

        {/* The reward, as a plain row under the receipt (no card): what's held, or a way to spend tokens. */}
        {reward && (
          <View style={styles.rewardRow}>
            <View style={{ flex: 1, gap: 2 }}>
              <Strong numberOfLines={1}>{t.rewardLine(reward.name[lang] || reward.name.en)}</Strong>
              {quote?.rewardMessage ? <Body style={styles.warn}>{quote.rewardMessage}</Body> : null}
            </View>
            <Pressable accessibilityRole="button" onPress={() => void dropReward()} hitSlop={8}>
              <Body style={styles.link}>{t.removeReward}</Body>
            </Pressable>
          </View>
        )}
        {spendable.length > 0 && (
          <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: "/rewards", params: { from: "order" } })} style={styles.rewardRow}>
            <Strong style={{ flex: 1 }}>{t.useTokens(count(tokens))}</Strong>
            <Body style={styles.link}>{rtl ? "‹" : "›"}</Body>
          </Pressable>
        )}

        {/* Payment method (Omar's reference, 14 Dec): one list with a round button per way to pay. */}
        {methods.length > 0 && (
          <View style={{ gap: 8, marginTop: 8 }}>
            <Strong>{t.payMethods}</Strong>
            <View style={styles.methods}>
              {(["cash", ...methods] as ("cash" | PayMethod)[]).map((m, i) => (
                <Pressable
                  key={m}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: paying === m }}
                  onPress={() => !sending && setPaying(m)}
                  style={[styles.method, i > 0 && styles.methodLine]}
                >
                  <View style={styles.methodIcon}>
                    <Body style={styles.methodGlyph}>{m === "cash" ? "💵" : m === "card" ? "💳" : m === "apple_pay" ? "" : "📱"}</Body>
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Strong>{m === "cash" ? (channel === "pickup" ? t.cashPickup : t.cash) : methodLabel[m]}</Strong>
                    {m === "wallet" && paying === "wallet" ? <Body style={styles.muted}>{t.payWalletHow}</Body> : null}
                  </View>
                  <View style={[styles.radio, paying === m && styles.radioOn]}>{paying === m && <View style={styles.radioDot} />}</View>
                </Pressable>
              ))}
            </View>
          </View>
        )}

        {problem && <Body style={styles.warn}>{problem}</Body>}
      </ScrollView>
      <View style={[styles.foot, { paddingBottom: insets.bottom + 12 }]}>
        {sending ? (
          <ActivityIndicator color={colors.forest} style={{ minHeight: 54 }} />
        ) : cardPay && online && paying === "card" ? (
          <PaymobCardView keys={cardPay.keys} onOutcome={onCard} />
        ) : online && paying === "apple_pay" ? (
          // Apple Pay picked: the black Apple Pay button, as Apple asks.
          <Pressable accessibilityRole="button" accessibilityLabel={`${t.payWith} Apple Pay`} onPress={() => void place()} disabled={blocked} style={[styles.applePay, blocked && { opacity: 0.4 }]}>
            <Body style={styles.applePayText}>{"\uF8FF"}Pay</Body>
          </Pressable>
        ) : (
          <Button label={online ? t.toPay : t.place} onPress={() => void place()} disabled={blocked} />
        )}
      </View>
    </KeyboardAvoidingView>
  );
}

/** The branch in Apple Maps on iPhone, Google Maps (app or web) elsewhere. */
function openMap(at: { lat: number; lng: number }, name: string) {
  const q = encodeURIComponent(name);
  const url = Platform.OS === "ios" ? `https://maps.apple.com/?ll=${at.lat},${at.lng}&q=${q}` : `https://www.google.com/maps/search/?api=1&query=${at.lat},${at.lng}`;
  void Linking.openURL(url);
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  list: { padding: 16, gap: 10 },
  top: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingBottom: 10, backgroundColor: colors.cream, borderBottomWidth: 1, borderBottomColor: colors.line },
  topTitle: { flex: 1 },
  foot: { paddingHorizontal: 16, paddingTop: 12, backgroundColor: colors.cream, borderTopWidth: 1, borderTopColor: colors.line },
  muted: { color: colors.muted, fontSize: 13 },
  section: { fontSize: 17, marginTop: 14 },
  empty: { alignItems: "center", justifyContent: "center", gap: 16, padding: 24 },
  warn: { color: colors.tomato, fontSize: 14 },
  rewardRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  link: { color: colors.forest, fontSize: 14, textDecorationLine: "underline" },
  methods: { backgroundColor: colors.card, borderRadius: radius.card, borderWidth: 1, borderColor: colors.line, overflow: "hidden" },
  method: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 16 },
  methodLine: { borderTopWidth: 1, borderTopColor: colors.line },
  methodIcon: { width: 40, height: 28, borderRadius: 6, backgroundColor: colors.cream, alignItems: "center", justifyContent: "center" },
  methodGlyph: { fontSize: 16 },
  radio: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: colors.muted, alignItems: "center", justifyContent: "center" },
  radioOn: { borderColor: colors.forest },
  radioDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.forest },
  applePay: { minHeight: 54, borderRadius: radius.pill, backgroundColor: "#000", alignItems: "center", justifyContent: "center" },
  applePayText: { color: "#fff", fontSize: 22, fontWeight: "600" },
});
