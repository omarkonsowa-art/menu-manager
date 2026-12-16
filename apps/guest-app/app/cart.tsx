import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { formatMoney } from "@menu/core";
import { cancelRedemption, fetchCards, fetchPayment, forgetCard, placeOrder, quoteOrder, startPayment, type GuestOrderBody, type PayMethod, type PaymentState, type Quote, type SavedCard } from "../src/api";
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
import { Sheet } from "../src/sheet";
import { priceLines } from "../src/store";
import { Back, Body, Button, Field, Heading, Strong, ui } from "../src/ui";

const CONTACT_KEY = "contact";
/** How the guest paid last time on this phone: the order page starts there (Omar, 16 Dec). */
const LAST_PAY_KEY = "last-pay";
type LastPay = { method: "cash" | PayMethod; cardId?: string | null };

/** The hand-printed drawings (scripts/draw-pay-icons.py), in the look of the opening screen's fire. */
const ICONS = {
  cash: require("../assets/pay-cash.png"),
  card: require("../assets/pay-card.png"),
  newCard: require("../assets/pay-new-card.png"),
};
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
  /** With card: the saved card picked, or null for a new one typed in Paymob's fields. */
  const [cardId, setCardId] = useState<string | null>(null);
  const [cards, setCards] = useState<SavedCard[]>([]);
  const [choosing, setChoosing] = useState(false);
  /** The guest picked a way to pay themselves, so the last-used default stops applying. */
  const picked = useRef(false);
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
  useEffect(() => setCardPay(null), [ask, paying, cardId]);

  useEffect(() => {
    if (session) void fetchCards(session, lang).then(setCards);
  }, [session]);

  // Start on the way they paid last time (the card they used, else their newest), when it's still offered.
  const offered = quote?.payOnline ? (quote.payMethods ?? ["card"]) : [];
  useEffect(() => {
    if (!offered.length) return;
    void AsyncStorage.getItem(LAST_PAY_KEY).then((raw) => {
      if (picked.current || !raw) return;
      const last = JSON.parse(raw) as LastPay;
      if (last.method === "apple_pay" && offered.includes("apple_pay") && Platform.OS === "ios") return setPaying("apple_pay");
      if (last.method === "card" && offered.includes("card")) {
        setPaying("card");
        setCardId(cards.find((c) => c.id === last.cardId)?.id ?? cards[0]?.id ?? null);
      }
    });
  }, [offered.join(), cards]);

  if (!store) return null;
  const { snap, branch } = store.ready;
  const money = (v: number) => formatMoney(v, snap.brand.currency, lang);
  /** "−EGP 50"; in Arabic the minus stays on its number ("‎−50 ج.م"). */
  const off = (v: number) => (lang === "ar" ? money(v).replace(/^([\d.]+)/, "\u2066−$1\u2069") : `−${money(v)}`);

  /** Places the order, or starts paying online; how is the receipt's choice unless given (Add card). */
  const place = async (how: { method: "cash" | PayMethod; cardId: string | null } = { method: paying, cardId }) => {
    const missing = !name.trim() ? t.needName : phone.replace(/\D/g, "").length < 7 ? t.needPhone : channel === "delivery" && !address ? t.needAddress : null;
    if (missing) return setProblem(missing);
    setSending(true);
    setProblem(null);
    if (how.method !== "cash" && methods.includes(how.method)) return void payOnline(how.method, how.cardId);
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
    await AsyncStorage.setItem(LAST_PAY_KEY, JSON.stringify({ method: paid ? paying : "cash", cardId: paid && paying === "card" ? cardId : null } satisfies LastPay));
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
  const payOnline = async (method: PayMethod, card: string | null) => {
    const r = await startPayment(branch.token, body(true), method, session, method === "card" ? card : null);
    if (!r.ok) {
      setSending(false);
      if (reward) market.reload();
      return setProblem(r.error ?? t.failed);
    }
    const embed = r.data.embed?.provider === "paymob" ? r.data.embed : null;
    if (embed && method === "card" && hasEmbeddedPaymob) {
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
  // Online payment only where the server offers that method (Apple Pay only on iPhone); cash otherwise.
  // No mobile wallets in the app (Omar, 16 Dec).
  const methods = offered.filter((m) => m !== "wallet" && (m !== "apple_pay" || Platform.OS === "ios"));
  const online = paying !== "cash" && methods.includes(paying);
  const cashLabel = channel === "pickup" ? t.cashPickup : t.cash;
  const card = paying === "card" && cardId ? cards.find((c) => c.id === cardId) : undefined;
  const expiry = (c: SavedCard) => (c.expMonth && c.expYear ? t.cardExpires(String(c.expMonth).padStart(2, "0"), String(c.expYear % 100).padStart(2, "0")) : null);
  const payName = !online ? cashLabel : paying === "apple_pay" ? t.payApple : card ? t.cardEnding(card.last4) : t.newCard;
  const choose = (m: "cash" | PayMethod, id: string | null = null) => {
    picked.current = true;
    setPaying(m);
    setCardId(id);
    setChoosing(false);
  };
  /** Add card: closes the sheet and opens the card fields to type a new one (saved for next time when ticked). */
  const addCard = () => {
    choose("card", null);
    if (!blocked) void place({ method: "card", cardId: null });
  };
  const forget = async (c: SavedCard) => {
    if (!session) return;
    await forgetCard(session, c.id, lang).catch(() => undefined);
    const left = await fetchCards(session, lang);
    setCards(left);
    if (cardId === c.id) setCardId(left[0]?.id ?? null);
  };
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
          pay={
            methods.length
              ? {
                  heading: t.payingWith,
                  name: payName,
                  lines: card && expiry(card) ? [expiry(card)!] : [],
                  icon: !online ? ICONS.cash : paying === "apple_pay" ? undefined : card ? ICONS.card : ICONS.newCard,
                  changeLabel: t.change,
                  onChange: () => !sending && setChoosing(true),
                }
              : undefined
          }
          footer={methods.length ? t.receiptThanks : `${payName} · ${t.receiptThanks}`}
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

      {/* Change on the receipt's payment row: cash, the saved cards, a new card, Apple Pay. */}
      <Sheet visible={choosing} onClose={() => setChoosing(false)} title={t.choosePay}>
          {(
            [
              { key: "cash", method: "cash", id: null, icon: ICONS.cash, name: cashLabel, sub: null },
              ...(methods.includes("card")
                ? [
                    ...cards.map((c) => ({ key: c.id, method: "card", id: c.id, icon: ICONS.card, name: t.cardEnding(c.last4), sub: expiry(c), saved: c })),
                  ]
                : []),
              ...(methods.includes("apple_pay") ? [{ key: "apple", method: "apple_pay", id: null, icon: null, name: t.payApple, sub: null }] : []),
            ] as { key: string; method: "cash" | PayMethod; id: string | null; icon: number | null; name: string; sub: string | null; saved?: SavedCard }[]
          ).map((o) => {
            const on = paying === o.method && (o.method !== "card" || cardId === o.id);
            return (
              <View key={o.key} style={styles.option}>
                <Pressable accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={() => choose(o.method, o.id)} style={styles.optionMain}>
                  {o.icon != null ? <Image source={o.icon} style={styles.optionIcon} /> : <View style={[styles.optionIcon, styles.appleMark]}><Body style={styles.appleMarkText}>{"\uF8FF"}Pay</Body></View>}
                  <View style={{ flex: 1, gap: 2 }}>
                    <Strong>{o.name}</Strong>
                    {o.sub ? <Body style={styles.muted}>{o.sub}</Body> : null}
                  </View>
                  <View style={[styles.radio, on && styles.radioOn]}>{on && <View style={styles.radioDot} />}</View>
                </Pressable>
                {o.saved && (
                  <Pressable accessibilityRole="button" accessibilityLabel={`${t.forgetCard} ${o.name}`} onPress={() => void forget(o.saved!)} hitSlop={8}>
                    <Body style={styles.link}>{t.forgetCard}</Body>
                  </Pressable>
                )}
              </View>
            );
          })}
          {/* A new card isn't a choice to tick: Add card opens Paymob's card fields straight away (Omar, 16 Dec). */}
          {methods.includes("card") && (
            <Pressable accessibilityRole="button" onPress={addCard} style={styles.addCard}>
              <Image source={ICONS.newCard} style={styles.optionIcon} />
              <Strong style={styles.addCardText}>{t.addCard}</Strong>
            </Pressable>
          )}
      </Sheet>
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
  addCard: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 12, marginTop: 14, minHeight: 54, borderRadius: radius.pill, backgroundColor: colors.forest },
  addCardText: { color: colors.cream },
  option: { flexDirection: "row", alignItems: "center", gap: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  optionMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14 },
  optionIcon: { width: 48, height: 34 },
  appleMark: { backgroundColor: "#000", borderRadius: 6, alignItems: "center", justifyContent: "center" },
  appleMarkText: { color: "#fff", fontSize: 13, fontWeight: "600" },
  radio: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: colors.muted, alignItems: "center", justifyContent: "center" },
  radioOn: { borderColor: colors.forest },
  radioDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.forest },
  applePay: { minHeight: 54, borderRadius: radius.pill, backgroundColor: "#000", alignItems: "center", justifyContent: "center" },
  applePayText: { color: "#fff", fontSize: 22, fontWeight: "600" },
});
