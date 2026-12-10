import { useMemo, useRef, useState } from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, SectionList, StyleSheet, Text, View, type TextStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatMoney, menuAt, photoSrc, priceAt, type MenuSnapshot, type SnapshotProduct } from "@menu/core";
import { absolute, type PublicBranch } from "../src/api";
import { useI18n } from "../src/i18n";
import { useMenu } from "../src/useMenu";
import { colors, radius } from "../src/theme";

/** The menu: brand header, sticky section chips, and the dish list. Dish sheet, cart and checkout come next. */
export default function MenuScreen() {
  const menu = useMenu();
  const { t, rtl } = useI18n();

  return (
    <View style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      <Header />
      {menu.state === "loading" && <Centered><ActivityIndicator color={colors.forest} size="large" /><Body style={styles.note}>{t.loading}</Body></Centered>}
      {menu.state === "error" && (
        <Centered>
          <Body style={styles.note}>{t.offline}</Body>
          <Button label={t.retry} onPress={() => void menu.reload()} />
        </Centered>
      )}
      {menu.state === "closed" && <Centered><Body style={styles.note}>{t.noBranches}</Body></Centered>}
      {menu.state === "choose" && <BranchList branches={menu.branches} onPick={(b) => void menu.open(b, menu.branches)} />}
      {menu.state === "ready" && <Dishes snap={menu.snap} />}
    </View>
  );
}

function Header() {
  const { t, lang, font, setLang, rtl } = useI18n();
  const align = { textAlign: rtl ? "right" : "left" } as const;
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
      <View style={styles.headerRow}>
        <Text style={[styles.wordmark, { fontFamily: font.heading }]}>{lang === "ar" ? "مبروم" : "MABROOM"}</Text>
        <Pressable accessibilityRole="button" onPress={() => setLang(lang === "ar" ? "en" : "ar")} style={styles.langPill} hitSlop={8}>
          <Text style={[styles.langText, { fontFamily: font.bodyBold }]}>{t.language}</Text>
        </Pressable>
      </View>
      <Text style={[styles.headline, align, { fontFamily: font.heading }, lang === "en" && styles.upper]}>{t.orderIn}</Text>
      <Text style={[styles.tagline, align, { fontFamily: font.body }]}>{t.tagline}</Text>
    </View>
  );
}

function BranchList({ branches, onPick }: { branches: PublicBranch[]; onPick: (b: PublicBranch) => void }) {
  const { t, lang } = useI18n();
  return (
    <ScrollView contentContainerStyle={styles.list}>
      <Heading>{t.chooseBranch}</Heading>
      {branches.map((b) => (
        <Pressable key={b.id} accessibilityRole="button" onPress={() => onPick(b)} style={styles.card}>
          <Body style={styles.dishName}>{b.name[lang] || b.name.en}</Body>
        </Pressable>
      ))}
    </ScrollView>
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

  const jump = (i: number) => {
    setActive(i);
    list.current?.scrollToLocation({ sectionIndex: i, itemIndex: 0, viewOffset: 56 });
  };

  return (
    <SectionList
      ref={list}
      sections={sections}
      keyExtractor={(p) => p.id}
      stickySectionHeadersEnabled={false}
      contentContainerStyle={styles.list}
      ListHeaderComponent={<Chips titles={sections.map((s) => s.title)} active={active} onPick={jump} />}
      renderSectionHeader={({ section }) => <Heading>{section.title}</Heading>}
      renderItem={({ item }) => <DishCard p={item} currency={snap.brand.currency} now={now} tz={tz} />}
      onScrollToIndexFailed={() => {}}
      initialNumToRender={8}
    />
  );
}

function Chips({ titles, active, onPick }: { titles: string[]; active: number; onPick: (i: number) => void }) {
  const { font } = useI18n();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
      {titles.map((title, i) => (
        <Pressable key={title + i} accessibilityRole="tab" accessibilityState={{ selected: i === active }} onPress={() => onPick(i)} style={[styles.chip, i === active && styles.chipOn]}>
          <Text style={[styles.chipText, { fontFamily: font.bodyBold }, i === active && styles.chipTextOn]}>{title}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

function DishCard({ p, currency, now, tz }: { p: SnapshotProduct; currency: string; now: Date; tz: string }) {
  const { t, lang } = useI18n();
  const price = priceAt(p, now, tz);
  const soldOut = p.availability === "sold_out";
  const photo = absolute(p.photo ? photoSrc(p.photo) : p.imageUrl);
  const description = p.description[lang] || p.description.en;
  return (
    <View style={[styles.card, styles.dish, soldOut && styles.dim]}>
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
      {photo && <Image source={{ uri: photo }} style={styles.photo} accessibilityIgnoresInvertColors />}
    </View>
  );
}

/* ----- small pieces ----- */

function Centered({ children }: { children: React.ReactNode }) {
  return <View style={styles.centered}>{children}</View>;
}

function Heading({ children }: { children: React.ReactNode }) {
  const { font, lang, rtl } = useI18n();
  return <Text style={[styles.heading, { fontFamily: font.heading, textAlign: rtl ? "right" : "left" }, lang === "en" && styles.upper]}>{children}</Text>;
}

function Body({ style, children, numberOfLines }: { style?: TextStyle | TextStyle[]; children: React.ReactNode; numberOfLines?: number }) {
  const { font, rtl } = useI18n();
  return <Text numberOfLines={numberOfLines} style={[styles.body, { fontFamily: font.body, textAlign: rtl ? "right" : "left", writingDirection: rtl ? "rtl" : "ltr" }, style]}>{children}</Text>;
}

function Button({ label, onPress }: { label: string; onPress: () => void }) {
  const { font } = useI18n();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.button}>
      <Text style={[styles.buttonText, { fontFamily: font.bodyBold }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  header: { backgroundColor: colors.forest, paddingHorizontal: 20, paddingBottom: 20, borderBottomLeftRadius: 28, borderBottomRightRadius: 28 },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  wordmark: { color: colors.cream, fontSize: 22, letterSpacing: 1 },
  langPill: { borderWidth: 2, borderColor: colors.cream, borderRadius: radius.pill, paddingHorizontal: 14, paddingVertical: 6 },
  langText: { color: colors.cream, fontSize: 14 },
  headline: { color: colors.sunshine, fontSize: 40, marginTop: 18 },
  upper: { textTransform: "uppercase" },
  tagline: { color: colors.cream, fontSize: 15, marginTop: 4 },
  list: { padding: 16, paddingBottom: 48, gap: 12 },
  chips: { gap: 8, paddingBottom: 4 },
  chip: { borderWidth: 2, borderColor: colors.ink, borderRadius: radius.pill, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: colors.card },
  chipOn: { backgroundColor: colors.forest, borderColor: colors.forest },
  chipText: { color: colors.ink, fontSize: 14 },
  chipTextOn: { color: colors.cream },
  heading: { color: colors.ink, fontSize: 26, marginTop: 16 },
  body: { color: colors.ink, fontSize: 15 },
  note: { textAlign: "center", color: colors.muted, marginTop: 12 },
  card: { backgroundColor: colors.card, borderRadius: radius.card, borderWidth: 2, borderColor: colors.ink, padding: 14 },
  dish: { flexDirection: "row", gap: 12, minHeight: 112 },
  dim: { opacity: 0.6 },
  dishText: { flex: 1, gap: 4 },
  dishName: { fontSize: 17, fontWeight: "700" },
  dishDesc: { color: colors.muted, fontSize: 14 },
  priceRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: "auto" },
  price: { fontSize: 16, fontWeight: "700" },
  was: { color: colors.muted, textDecorationLine: "line-through", fontSize: 14 },
  soldOut: { color: colors.cream, backgroundColor: colors.tomato, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 2, overflow: "hidden", fontSize: 12, fontWeight: "700" },
  photo: { width: 96, height: 96, borderRadius: 14, backgroundColor: colors.line },
  centered: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 16 },
  button: { backgroundColor: colors.orange, borderRadius: radius.pill, borderWidth: 2, borderColor: colors.ink, paddingHorizontal: 28, paddingVertical: 14, minHeight: 48 },
  buttonText: { color: colors.ink, fontSize: 16 },
});
