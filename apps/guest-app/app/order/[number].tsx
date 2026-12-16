import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { openMap } from "../../src/maps";
import { useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatMoney } from "@menu/core";
import { FINAL, type Tracking, type TrackNotice } from "../../src/api";
import { useI18n } from "../../src/i18n";
import { Grain, LiveDot, Pop, Progress, Rise, Shimmer } from "../../src/motion";
import { useStore, type PastOrder } from "../../src/store";
import { colors, radius } from "../../src/theme";
import { useTracking } from "../../src/tracking";
import { updateLive } from "../../src/push";
import { livePropsFrom } from "../../src/live/props";
import { Back, Body, Button, Heading, Strong, ui } from "../../src/ui";

/** Notices the guest should act on, shown louder than the rest. */
const URGENT: readonly TrackNotice[] = ["driver_trying_to_reach_you", "driver_cant_find_you"];

const call = (phone: string) => void Linking.openURL(`tel:${phone.replace(/[^\d+]/g, "")}`);

/**
 * One order, followed live: status and how far along it is, the ETA window, the driver and the
 * delivery PIN, and what was ordered. Orders without a tracking link (pickup, or a branch without
 * Dispatch) show what the phone knows.
 */
export default function OrderScreen() {
  const { number } = useLocalSearchParams<{ number: string }>();
  const store = useStore();
  const order = store.orders.find((o) => o.number === number);
  const { t: words, lang: language } = useI18n();
  const live = useTracking(order?.trackToken, (v) => {
    store.noteStatus(v.order.number, v.status);
    void updateLive(livePropsFrom(v, words, language));
  });
  const { t, lang, rtl, font } = useI18n();
  const insets = useSafeAreaInsets();

  const data = live.kind === "ready" ? live.data : null;
  const going = !!data && !FINAL.includes(data.status);
  const time = (iso: string) => new Date(iso).toLocaleTimeString(lang === "ar" ? "ar-EG" : "en-GB", { hour: "numeric", minute: "2-digit" });

  return (
    <View style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}>
        <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
          <Grain live={going} />
          <View style={styles.headRow}>
            <Back light />
            {going && (
              <View style={styles.liveTag}>
                <LiveDot />
                <Text style={[styles.liveText, { fontFamily: font.bodyBold }]}>{t.live}</Text>
              </View>
            )}
          </View>
          <Text style={[styles.kicker, { fontFamily: font.body }]}>{t.yourOrder}</Text>
          <Text style={[styles.number, { fontFamily: font.heading }]} selectable>
            {number}
          </Text>
          {data ? (
            <>
              <Pop value={data.status}>
                <Text accessibilityLiveRegion="polite" style={[styles.status, { fontFamily: font.heading, textAlign: rtl ? "right" : "left" }, lang === "en" && ui.upper]}>
                  {t.status[data.status]}
                </Text>
              </Pop>
              {data.eta && going && <Text style={[styles.eta, { fontFamily: font.bodyBold, textAlign: rtl ? "right" : "left" }]}>{t.eta(time(data.eta.earliest), time(data.eta.latest))}</Text>}
              {data.status === "delivered" && data.deliveredAt && <Text style={[styles.eta, { fontFamily: font.body, textAlign: rtl ? "right" : "left" }]}>{time(data.deliveredAt)}</Text>}
              <View style={styles.progress}>
                <Progress step={data.step} of={data.timeline.length} failed={data.status === "failed" || data.status === "cancelled"} />
              </View>
            </>
          ) : live.kind === "loading" ? (
            <View style={styles.loading}>
              <Shimmer style={styles.shimTitle} />
              <Shimmer style={styles.shimBar} />
            </View>
          ) : (
            <Text style={[styles.status, { fontFamily: font.heading, textAlign: rtl ? "right" : "left" }, lang === "en" && ui.upper]}>{t.status.confirmed}</Text>
          )}
        </View>

        <View style={styles.body}>
          {live.kind === "ready" && live.offline && <Body style={styles.offline}>{t.trackOffline}</Body>}
          {data ? <LiveBody data={data} /> : (live.kind === "ended" || live.kind === "error") && <LocalBody order={order} state={live.kind} />}
        </View>
      </ScrollView>
    </View>
  );
}

function LiveBody({ data }: { data: Tracking }) {
  const { t, lang } = useI18n();
  const going = !FINAL.includes(data.status);
  return (
    <>
      {data.notices.map((n, i) => (
        <Rise key={n} delay={40 * i}>
          <View style={[ui.card, URGENT.includes(n) ? styles.urgent : styles.notice]}>
            <Strong>{t.notice[n]}</Strong>
            {n === "driver_cant_find_you" || n === "driver_trying_to_reach_you" ? data.driver?.phone && <Button label={t.callDriver} onPress={() => call(data.driver!.phone!)} kind="dark" style={styles.inline} /> : null}
          </View>
        </Rise>
      ))}

      {data.pin && going && (
        <Rise delay={60}>
          <View style={[ui.card, styles.pin]}>
            <Body style={styles.pinLabel}>{t.pinTitle}</Body>
            <Text style={styles.pinValue} selectable accessibilityLabel={data.pin.split("").join(" ")}>
              {data.pin}
            </Text>
            <Body style={styles.center}>{t.pinSub}</Body>
          </View>
        </Rise>
      )}

      {data.driver && going && (
        <Rise delay={90}>
          <View style={styles.driver}>
            <Strong style={styles.flex}>{data.driver.firstName ? t.driverIs(data.driver.firstName) : t.driverAnon}</Strong>
            {data.driver.phone && <Button label={t.callDriver} onPress={() => call(data.driver!.phone!)} kind="dark" />}
          </View>
        </Rise>
      )}

      <Rise delay={120}>
        <View>
          {data.timeline.map((s, i) => (
            <View key={s} style={styles.stepRow}>
              <View style={[styles.stepDot, i < data.step && styles.stepDone, i === data.step && styles.stepNow]}>{i < data.step && <Text style={styles.check}>✓</Text>}</View>
              <Body style={[styles.flex, i > data.step && styles.muted, i === data.step && styles.bold]}>{t.status[s]}</Body>
            </View>
          ))}
        </View>
      </Rise>

      <Rise delay={150}>
        <View style={styles.items}>
          <Heading style={styles.sectionTitle}>{t.whatYouOrdered}</Heading>
          {data.order.items.map((it, i) => (
            <View key={i} style={styles.itemRow}>
              <Strong>{it.quantity}×</Strong>
              <View style={styles.flex}>
                <Body>{it.name}</Body>
                {it.options.length > 0 && <Body style={styles.small}>{it.options.join(" · ")}</Body>}
              </View>
            </View>
          ))}
          <View style={styles.totalRow}>
            <Strong>{formatMoney(data.order.total, data.brand.currency, lang)}</Strong>
          </View>
        </View>
      </Rise>

      {data.branch.phone && <Button label={t.callBranch} onPress={() => call(data.branch.phone!)} kind="plain" />}
    </>
  );
}

/** No live link: what this phone knows about the order. */
function LocalBody({ order, state }: { order: PastOrder | undefined; state: "ended" | "error" }) {
  const { t, lang } = useI18n();
  const store = useStore();
  const branch = store.brand?.branches.find((b) => b.id === order?.branchId);
  const name = order ? order.branchName[lang] || order.branchName.en : "";
  const message = state === "error" ? t.trackError : order?.trackToken ? t.trackEnded : order?.channel === "pickup" ? t.pickupReady(name) : t.noLive;
  return (
    <>
      <View>
        <Body>{message}</Body>
      </View>
      {order && (
        <View style={styles.items}>
          <Heading style={styles.sectionTitle}>{t.whatYouOrdered}</Heading>
          {order.lines.map((l, i) => (
            <View key={i} style={styles.itemRow}>
              <Strong>{l.qty}×</Strong>
              <Body style={styles.flex}>{order.names[i]?.[lang] || order.names[i]?.en}</Body>
            </View>
          ))}
          <View style={styles.totalRow}>
            <Strong>{formatMoney(order.total, order.currency, lang)}</Strong>
          </View>
        </View>
      )}
      {order?.channel === "pickup" && branch?.location && <Button label={t.branchLocation} onPress={() => openMap(branch.location!, name)} />}
      {branch?.phone && <Button label={t.callBranch} onPress={() => call(branch.phone!)} kind="plain" />}
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  header: { backgroundColor: colors.forest, paddingHorizontal: 20, paddingBottom: 26, overflow: "hidden", gap: 4 },
  headRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 12 },
  liveTag: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.ink, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 6 },
  liveText: { color: colors.cream, fontSize: 13, textTransform: "uppercase" },
  kicker: { color: colors.cream, fontSize: 14 },
  number: { alignSelf: "flex-start", color: colors.ink, backgroundColor: colors.sunshine, fontSize: 20, paddingHorizontal: 12, paddingVertical: 4, borderRadius: 10, overflow: "hidden" },
  status: { color: colors.sunshine, fontSize: 34, marginTop: 14, lineHeight: 42 },
  eta: { color: colors.cream, fontSize: 16 },
  progress: { marginTop: 18 },
  loading: { gap: 12, marginTop: 14 },
  shimTitle: { height: 36, width: "70%", borderRadius: 10 },
  shimBar: { height: 14, borderRadius: 7 },
  body: { padding: 20, gap: 14 },
  offline: { color: colors.muted, textAlign: "center" },
  notice: { gap: 10, borderColor: colors.ink },
  urgent: { gap: 10, borderColor: colors.tomato, borderWidth: 3 },
  inline: { minHeight: 46 },
  pin: { alignItems: "center", gap: 6, backgroundColor: colors.sunshine },
  pinLabel: { fontSize: 13 },
  pinValue: { fontSize: 40, letterSpacing: 10, color: colors.ink, fontWeight: "900", fontVariant: ["tabular-nums"] },
  center: { textAlign: "center" },
  /* Only alerts and the PIN stay boxed (11 Dec); driver, steps and items sit on the page. */
  driver: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.line },
  flex: { flex: 1 },
  stepRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 7 },
  stepDot: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.ink, backgroundColor: colors.cream, alignItems: "center", justifyContent: "center" },
  stepDone: { backgroundColor: colors.forest, borderColor: colors.forest },
  stepNow: { backgroundColor: colors.sunshine },
  check: { color: colors.cream, fontSize: 12, fontWeight: "900" },
  muted: { color: colors.muted },
  bold: { fontWeight: "700" },
  items: { gap: 8, marginTop: 6 },
  sectionTitle: { fontSize: 20 },
  itemRow: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  small: { fontSize: 13, color: colors.muted },
  totalRow: { borderTopWidth: 1.5, borderColor: colors.line, paddingTop: 8, alignItems: "flex-end" },
});
