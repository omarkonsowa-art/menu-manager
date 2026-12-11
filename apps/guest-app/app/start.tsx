import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { fetchDelivery, type DeliveryMatch, type PublicBranch } from "../src/api";
import { useI18n } from "../src/i18n";
import { currentPoint, type Point } from "../src/location";
import { Rise } from "../src/motion";
import { meters, useStore, type SavedAddress } from "../src/store";
import { colors, radius } from "../src/theme";
import { Back, Body, Button, Heading, Strong } from "../src/ui";

type Channel = "delivery" | "pickup";
const km = (m: number) => (m / 1000).toFixed(m < 10_000 ? 1 : 0);

/**
 * Start an order, step 1: delivery or pickup, then where. The closest saved address (delivery) or
 * the nearest branch (pickup) is picked from where the phone is; the guest can pick another.
 * For delivery the server says which branch delivers to the pin (delivery zones).
 */
export default function StartScreen() {
  const store = useStore();
  const { t, lang, rtl, font } = useI18n();
  const insets = useSafeAreaInsets();
  const [channel, setChannel] = useState<Channel>(store.mode?.channel ?? "delivery");
  const [here, setHere] = useState<Point | null>(null);
  const [addressId, setAddressId] = useState<string | null>(null);
  const [branchId, setBranchId] = useState<string | null>(null);
  const [match, setMatch] = useState<{ for: string; m: DeliveryMatch | null } | null>(null);

  useEffect(() => {
    void currentPoint().then(setHere);
  }, []);

  const branches = store.brand?.branches ?? [];
  const pinOf = (a: SavedAddress) => (a.lat != null && a.lng != null ? { lat: a.lat, lng: a.lng } : null);

  // Saved addresses, closest to the phone first (the most recently used first when it can't tell).
  const addresses = useMemo(() => {
    const withDist = store.addresses.map((a) => ({ a, d: here && pinOf(a) ? meters(here, pinOf(a)!) : null }));
    return here ? [...withDist].sort((x, y) => (x.d ?? Infinity) - (y.d ?? Infinity)) : withDist;
  }, [store.addresses, here]);

  // Branches, nearest to the phone first.
  const nearBranches = useMemo(() => {
    const withDist = branches.map((b) => ({ b, d: here && b.location ? meters(here, b.location) : null }));
    return here ? [...withDist].sort((x, y) => (x.d ?? Infinity) - (y.d ?? Infinity)) : withDist;
  }, [branches, here]);

  const address = addresses.find((x) => x.a.id === addressId)?.a ?? addresses[0]?.a ?? null;
  const pickupBranch = nearBranches.find((x) => x.b.id === branchId)?.b ?? nearBranches[0]?.b ?? null;

  // Which branch delivers to the chosen address.
  useEffect(() => {
    if (channel !== "delivery" || !address) return;
    const pin = pinOf(address);
    if (!pin) return setMatch({ for: address.id, m: null });
    let live = true;
    setMatch(null);
    void fetchDelivery(pin)
      .then((m) => live && setMatch({ for: address.id, m }))
      .catch(() => live && setMatch({ for: address.id, m: null }));
    return () => {
      live = false;
    };
  }, [channel, address?.id]);

  const deliveryBranch = (): PublicBranch | null => {
    if (!address || match?.for !== address.id) return null;
    const m = match.m;
    if (m?.branchId) return branches.find((b) => b.id === m.branchId) ?? null;
    if (m && !m.deliverable) return null;
    // No zones anywhere (or no pin): the nearest branch to the address, else the one used last, else the first.
    const pin = pinOf(address);
    const near = pin ? [...branches].filter((b) => b.location).sort((a, b) => meters(pin, a.location!) - meters(pin, b.location!))[0] : undefined;
    return near ?? branches.find((b) => b.id === store.mode?.branchId) ?? branches[0] ?? null;
  };

  const checking = channel === "delivery" && !!address && match?.for !== address.id;
  const refused = channel === "delivery" && !!address && match?.for === address.id && match.m != null && !match.m.deliverable;
  const target = channel === "pickup" ? pickupBranch : deliveryBranch();

  const go = () => {
    if (!target) return;
    store.setMode(channel === "pickup" ? { channel, branchId: target.id } : { channel, addressId: address!.id, branchId: target.id });
    void store.openMenu(target);
    router.push("/menu");
  };

  const Option = ({ on, title, line, dist, closest, onPress }: { on: boolean; title: string; line: string; dist: string | null; closest: boolean; onPress: () => void }) => (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={onPress} style={[styles.option, on && styles.optionOn]}>
      <View style={[styles.dot, on && styles.dotOn]} />
      <View style={{ flex: 1, gap: 2 }}>
        <View style={styles.nameRow}>
          <Strong>{title}</Strong>
          {closest && <Text style={[styles.badge, { fontFamily: font.bodyBold }]}>{t.closest}</Text>}
        </View>
        {!!line && <Body style={styles.muted} numberOfLines={2}>{line}</Body>}
      </View>
      {dist && <Body style={styles.muted}>{t.kmAway(dist)}</Body>}
    </Pressable>
  );

  return (
    <View style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      <ScrollView contentContainerStyle={[styles.body, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 120 }]}>
        <View style={styles.topRow}>
          <Back />
          <Body style={styles.muted}>{t.step(1, 3)}</Body>
        </View>
        <Heading style={styles.title}>{t.howGetIt}</Heading>
        <View style={styles.modes}>
          {(["delivery", "pickup"] as const).map((c) => {
            const on = channel === c;
            return (
              <Pressable key={c} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={() => setChannel(c)} style={[styles.mode, on && styles.modeOn]}>
                <Text style={styles.modeIcon}>{c === "delivery" ? "🛵" : "🥡"}</Text>
                <View>
                  <Text style={[styles.modeLabel, { fontFamily: font.bodyBold, textAlign: rtl ? "right" : "left" }, on && { color: colors.cream }]}>{c === "delivery" ? t.delivery : t.pickup}</Text>
                  <Text style={[styles.modeSub, { fontFamily: font.body, textAlign: rtl ? "right" : "left" }, on && { color: colors.cream }]}>{c === "delivery" ? t.deliverySub : t.pickupSub}</Text>
                </View>
              </Pressable>
            );
          })}
        </View>

        <Rise key={channel} style={styles.list}>
          <View style={styles.listHead}>
            <Heading style={styles.subtitle}>{channel === "delivery" ? t.deliverWhere : t.whichBranch}</Heading>
            {here && <Body style={styles.muted}>{channel === "delivery" ? t.nearestAddress : t.nearestBranch}</Body>}
          </View>
          {channel === "delivery" ? (
            <>
              {!addresses.length && <Body style={styles.muted}>{t.noAddresses}</Body>}
              {addresses.map(({ a, d }, i) => (
                <Option key={a.id} on={a.id === address?.id} title={a.label} line={[a.street, a.building].filter(Boolean).join("، ")} dist={d != null ? km(d) : null} closest={!!here && i === 0 && d != null} onPress={() => setAddressId(a.id)} />
              ))}
              <Button kind="plain" label={t.newAddress} onPress={() => router.push("/address")} style={styles.dashed} />
            </>
          ) : (
            nearBranches.map(({ b, d }, i) => (
              <Option key={b.id} on={b.id === pickupBranch?.id} title={b.name[lang] || b.name.en} line={b.hours[lang] || b.hours.en || ""} dist={d != null ? km(d) : null} closest={!!here && i === 0 && d != null} onPress={() => setBranchId(b.id)} />
            ))
          )}
          {refused && <Body style={styles.warn}>{t.notDeliverable}</Body>}
        </Rise>
      </ScrollView>
      <View style={[styles.bar, { paddingBottom: insets.bottom + 12 }]}>
        {checking ? (
          <View style={styles.checking}>
            <ActivityIndicator color={colors.forest} />
            <Body style={styles.muted}>{t.checking}</Body>
          </View>
        ) : (
          <Button label={t.seeMenu} trailing={target ? target.name[lang] || target.name.en : undefined} onPress={go} disabled={!target} />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  body: { paddingHorizontal: 20, gap: 16 },
  topRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  title: { fontSize: 32, lineHeight: 36 },
  subtitle: { fontSize: 22 },
  muted: { color: colors.muted, fontSize: 13 },
  warn: { color: colors.tomato, fontSize: 14 },
  modes: { flexDirection: "row", gap: 10 },
  mode: { flex: 1, height: 112, borderRadius: radius.card, borderWidth: 2, borderColor: colors.ink, backgroundColor: colors.card, padding: 14, justifyContent: "space-between" },
  modeOn: { backgroundColor: colors.forest },
  modeIcon: { fontSize: 26 },
  modeLabel: { fontSize: 17, color: colors.ink },
  modeSub: { fontSize: 12, color: colors.muted },
  list: { gap: 0 },
  listHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 10, marginBottom: 4 },
  /* A radio list with hairlines, not boxed options (11 Dec): the filled dot already shows the pick. */
  option: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 64, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  optionOn: {},
  dot: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.ink },
  dotOn: { backgroundColor: colors.forest, borderColor: colors.forest },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  badge: { backgroundColor: colors.sunshine, color: colors.ink, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 1, overflow: "hidden", fontSize: 11 },
  dashed: { borderStyle: "dashed", backgroundColor: "transparent", marginTop: 12 },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 16, paddingTop: 12, backgroundColor: colors.cream, borderTopWidth: 2, borderTopColor: colors.ink },
  checking: { minHeight: 54, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
});
