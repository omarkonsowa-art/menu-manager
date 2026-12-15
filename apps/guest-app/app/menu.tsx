import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Image, Pressable, SectionList, StyleSheet, Text, View, type ListViewToken as ViewToken } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatMoney, menuAt, photoSrc, priceAt, type MenuSnapshot, type SnapshotProduct } from "@menu/core";
import { absolute } from "../src/api";
import { useI18n } from "../src/i18n";
import { useStore } from "../src/store";
import { Grain, MenuSkeleton, Pop } from "../src/motion";
import { Back, Body, Button, Heading } from "../src/ui";
import { router } from "expo-router";
import { colors, radius } from "../src/theme";

const LOGO = require("../assets/logo-orange.png");

/** Step 2: the menu for the chosen branch. */
export default function MenuScreen() {
  const store = useStore();
  const menu = store.menu;
  const { t, rtl, lang } = useI18n();
  const insets = useSafeAreaInsets();
  const branch = store.brand?.branches.find((b) => b.id === store.mode?.branchId);

  return (
    <View style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      <Header />
      {(menu.state === "loading" || menu.state === "idle") && <MenuSkeleton />}
      {menu.state === "error" && (
        <Centered>
          <Body style={styles.note}>{t.offline}</Body>
          <Button label={t.retry} onPress={() => branch && void store.openMenu(branch)} />
        </Centered>
      )}
      {menu.state === "ready" && <Dishes snap={menu.snap} />}
      {menu.state === "ready" && store.count > 0 && (
        <View style={[styles.cartBar, { paddingBottom: insets.bottom + 12 }]}>
          <Pop value={store.count}>
            <Button kind="dark" label={`${t.viewOrder} · ${store.count}`} trailing={formatMoney(store.subtotal, menu.snap.brand.currency, lang)} onPress={() => router.push("/cart")} />
          </Pop>
        </View>
      )}
    </View>
  );
}

/** Slim forest band: back and the logo. Where the order goes is confirmed in the cart. */
function Header() {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
      <Grain />
      <View style={styles.headerRow}>
        <Back light />
        <Image source={LOGO} style={styles.logo} resizeMode="contain" accessibilityLabel="Mabroom" />
      </View>
    </View>
  );
}

function Dishes({ snap }: { snap: MenuSnapshot }) {
  const { lang } = useI18n();
  const [active, setActive] = useState(0);
  const list = useRef<SectionList<SnapshotProduct>>(null);
  const now = useMemo(() => new Date(), [snap]);
  const tz = snap.branch.timezone ?? "Africa/Cairo";
  const sections = useMemo(
    () =>
      menuAt(snap, now)
        .categories.map((c) => ({ key: c.id, title: c.name[lang] || c.name.en, data: c.productIds.map((id) => snap.products[id]).filter((p): p is SnapshotProduct => !!p) }))
        .filter((s) => s.data.length),
    [snap, now, lang],
  );

  // The section tabs stay pinned above the list (Omar, 15 Dec) and follow the scroll: the tab of the
  // section at the top of the list lights up. A tap scrolls there; the follow pauses until it lands.
  const jumping = useRef(0);
  const jump = (i: number) => {
    setActive(i);
    jumping.current = Date.now() + 700;
    list.current?.scrollToLocation({ sectionIndex: i, itemIndex: 0, viewOffset: 8 });
  };
  const keys = useMemo(() => new Map(sections.map((s, i) => [s.key, i])), [sections]);
  const onViewable = useRef((_: { viewableItems: ViewToken[] }) => {});
  onViewable.current = ({ viewableItems }) => {
    if (Date.now() < jumping.current) return;
    const top = viewableItems.find((v) => v.section);
    const i = top ? keys.get((top.section as { key: string }).key) : undefined;
    if (i != null) setActive(i);
  };
  const viewable = useCallback((info: { viewableItems: ViewToken[] }) => onViewable.current(info), []);

  return (
    <View style={styles.menu}>
      <Chips titles={sections.map((s) => s.title)} active={active} onPick={jump} />
      <SectionList
        ref={list}
        sections={sections}
        keyExtractor={(p) => p.id}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={styles.list}
        renderSectionHeader={({ section }) => <Heading style={styles.heading}>{section.title}</Heading>}
        renderItem={({ item }) => <DishCard p={item} currency={snap.brand.currency} now={now} tz={tz} />}
        onViewableItemsChanged={viewable}
        viewabilityConfig={{ itemVisiblePercentThreshold: 60 }}
        onScrollToIndexFailed={() => {}}
        initialNumToRender={8}
      />
    </View>
  );
}

/** The pinned section tabs. The strip scrolls itself so the lit tab is always in view. */
function Chips({ titles, active, onPick }: { titles: string[]; active: number; onPick: (i: number) => void }) {
  const { font } = useI18n();
  const strip = useRef<FlatList<string>>(null);
  useEffect(() => {
    if (titles.length) strip.current?.scrollToIndex({ index: active, viewPosition: 0.5, animated: true });
  }, [active, titles.length]);
  return (
    <View style={styles.tabs}>
      <FlatList
        ref={strip}
        horizontal
        data={titles}
        keyExtractor={(title, i) => title + i}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chips}
        onScrollToIndexFailed={() => {}}
        renderItem={({ item: title, index: i }) => (
          <Pressable accessibilityRole="tab" accessibilityState={{ selected: i === active }} onPress={() => onPick(i)} style={[styles.chip, i === active && styles.chipOn]}>
            <Text style={[styles.chipText, { fontFamily: font.bodyBold }, i === active && styles.chipTextOn]}>{title}</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

function DishCard({ p, currency, now, tz }: { p: SnapshotProduct; currency: string; now: Date; tz: string }) {
  const { t, lang } = useI18n();
  const price = priceAt(p, now, tz);
  const soldOut = p.availability === "sold_out";
  const photo = absolute(p.photo ? photoSrc(p.photo) : p.imageUrl);
  const description = p.description[lang] || p.description.en;
  return (
    <Pressable accessibilityRole="button" disabled={soldOut} onPress={() => router.push({ pathname: "/dish/[id]", params: { id: p.id } })} style={({ pressed }) => [styles.dish, soldOut && styles.dim, pressed && styles.pressedRow]}>
      <View style={styles.dishText}>
        <Body style={styles.dishName} numberOfLines={2}>{p.name[lang] || p.name.en}</Body>
        {!!description && <Body style={styles.dishDesc} numberOfLines={2}>{description}</Body>}
        <View style={styles.priceRow}>
          {price.displayPrice != null && (
            <Body style={styles.price}>
              {price.priceIsFrom ? `${t.from} ` : ""}
              {formatMoney(price.displayPrice, currency, lang)}
            </Body>
          )}
          {price.wasPrice != null && <Body style={styles.was}>{formatMoney(price.wasPrice, currency, lang)}</Body>}
          {soldOut && <Text style={styles.soldOut}>{t.soldOut}</Text>}
        </View>
      </View>
      {photo && <Image source={{ uri: photo }} style={styles.photo} resizeMode="contain" accessibilityIgnoresInvertColors />}
    </Pressable>
  );
}

/* ----- small pieces ----- */

function Centered({ children }: { children: React.ReactNode }) {
  return <View style={styles.centered}>{children}</View>;
}




const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  header: { backgroundColor: colors.forest, paddingHorizontal: 16, paddingBottom: 8, overflow: "hidden" },
  logo: { width: 84, height: 44 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  upper: { textTransform: "uppercase" },
  menu: { flex: 1 },
  list: { paddingHorizontal: 16, paddingBottom: 120 },
  tabs: { backgroundColor: colors.cream, borderBottomWidth: 1, borderBottomColor: colors.line, paddingVertical: 10 },
  pressed: { transform: [{ scale: 0.99 }] },
  cartBar: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 16, paddingTop: 12 },
  chips: { gap: 8, paddingHorizontal: 16 },
  chip: { borderWidth: 2, borderColor: colors.ink, borderRadius: radius.pill, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: colors.card },
  chipOn: { backgroundColor: colors.forest, borderColor: colors.forest },
  chipText: { color: colors.ink, fontSize: 14 },
  chipTextOn: { color: colors.cream },
  heading: { marginTop: 24, marginBottom: 2 },
  note: { textAlign: "center", color: colors.muted, marginTop: 12 },
  /* A plain list, not cards (11 Dec): dishes are alike, so rows with a hairline scan faster and fit more on screen. */
  dish: { flexDirection: "row", gap: 14, minHeight: 124, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.line },
  pressedRow: { opacity: 0.7 },
  dim: { opacity: 0.6 },
  dishText: { flex: 1, gap: 4 },
  dishName: { fontSize: 17, fontWeight: "700" },
  dishDesc: { color: colors.muted, fontSize: 14 },
  priceRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: "auto" },
  price: { fontSize: 16, fontWeight: "700" },
  was: { color: colors.muted, textDecorationLine: "line-through", fontSize: 14 },
  soldOut: { color: colors.cream, backgroundColor: colors.tomato, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 2, overflow: "hidden", fontSize: 12, fontWeight: "700" },
  /* Cut-out photos, no frame or background, standing upright (11 Dec). */
  photo: { width: 104, height: 124, marginBottom: -14 },
  centered: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 16 },
});
