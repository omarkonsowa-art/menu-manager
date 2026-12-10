import { useEffect, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { bannersAt, formatMoney, type BrandDesign } from "@menu/core";
import { absolute, fetchMenu } from "../src/api";
import { useI18n } from "../src/i18n";
import { Grain, LiveDot, Pop, Rise } from "../src/motion";
import { useTracking } from "../src/tracking";
import { updateLive } from "../src/push";
import { livePropsFrom } from "../src/live/props";
import { isActive, useStore, type PastOrder } from "../src/store";
import { colors, radius } from "../src/theme";
import { Body, Button, Heading, Strong, ui } from "../src/ui";

const LOGO = require("../assets/logo-orange.png");

/**
 * Home: where the app opens. An order on its way jumps to the top, then Start an order, deals (the
 * brand's menu banners), Mabroom points, and the last order to repeat. Account sits in the corner.
 */
export default function HomeScreen() {
  const store = useStore();
  const { t, lang, rtl, font } = useI18n();
  const insets = useSafeAreaInsets();
  const banners = useBanners();
  const active = store.orders.filter((o) => isActive(o));
  const last = store.orders[0];

  const reorder = (o: PastOrder) => {
    store.queueReorder(o.lines);
    router.push("/start");
  };

  return (
    <View style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}>
        <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
          <Grain />
          <View style={styles.headRow}>
            <Image source={LOGO} style={styles.logo} resizeMode="contain" accessibilityLabel="Mabroom" />
            <Pressable accessibilityRole="button" accessibilityLabel={t.account} onPress={() => router.push("/account")} style={styles.iconButton} hitSlop={8}>
              <PersonIcon />
            </Pressable>
          </View>
          <Text style={[styles.tagline, { fontFamily: "IBMPlexSansArabic_700Bold", textAlign: rtl ? "right" : "left" }]}>تزعلك الدنيا يرضيك واحد مبروم</Text>
          <Text style={[styles.hi, { fontFamily: font.heading, textAlign: rtl ? "right" : "left" }, lang === "en" && ui.upper]}>{t.hi}</Text>
        </View>

        <View style={styles.body}>
          {active.map((o, i) => (
            <Rise key={o.number} delay={60 * i}>
              <ActiveCard order={o} />
            </Rise>
          ))}

          <Rise delay={80}>
            <Button label={t.startOrder} onPress={() => router.push("/start")} style={styles.start} />
          </Rise>

          {banners.length > 0 && (
            <Rise delay={140} style={styles.section}>
              <Heading style={styles.sectionTitle}>{t.deals}</Heading>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.deals} style={styles.bleed}>
                {banners.map((b) => {
                  const look = b.style === "highlight" ? { bg: colors.sunshine, fg: colors.ink } : b.style === "deep" ? { bg: colors.forest, fg: colors.cream } : { bg: colors.orange, fg: colors.ink };
                  const img = absolute(b.imageUrl);
                  return (
                    <Pressable key={b.id} onPress={() => router.push("/start")} style={[styles.deal, { backgroundColor: look.bg }]}>
                      <View style={styles.dealText}>
                        {!!(b.kicker[lang] || b.kicker.en) && <Text style={[styles.dealTag, { fontFamily: font.bodyBold }]}>{b.kicker[lang] || b.kicker.en}</Text>}
                        <Text numberOfLines={2} style={[styles.dealTitle, { fontFamily: font.heading, color: look.fg }, lang === "en" && ui.upper]}>{b.headline[lang] || b.headline.en}</Text>
                        {!!(b.meta[lang] || b.meta.en) && <Text numberOfLines={2} style={[styles.dealSub, { fontFamily: font.body, color: look.fg }]}>{b.meta[lang] || b.meta.en}</Text>}
                      </View>
                      {img ? <Image source={{ uri: img }} style={styles.dealImg} /> : !!b.badge && <Text style={[styles.dealBadge, { fontFamily: font.heading, color: look.fg }]}>{b.badge}</Text>}
                    </Pressable>
                  );
                })}
              </ScrollView>
            </Rise>
          )}

          <Rise delay={200}>
            <View style={[ui.card, styles.points]}>
              <View style={styles.rowBetween}>
                <Heading style={styles.sectionTitle}>{t.points}</Heading>
              </View>
              <View style={styles.stamps}>
                {Array.from({ length: 10 }, (_, i) => (
                  <View key={i} style={[styles.stamp, i === 9 && { backgroundColor: colors.sunshine }]} />
                ))}
              </View>
              <Body style={styles.muted}>{t.pointsSoon}</Body>
            </View>
          </Rise>

          {last && (
            <Rise delay={260} style={styles.section}>
              <Heading style={styles.sectionTitle}>{t.again}</Heading>
              <View style={[ui.card, styles.again]}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Strong numberOfLines={2}>{last.names.map((n) => n[lang] || n.en).join(" · ")}</Strong>
                  <Body style={styles.muted}>{formatMoney(last.total, last.currency, lang)}</Body>
                </View>
                <Button kind="dark" label={t.reorder} onPress={() => reorder(last)} style={styles.againButton} />
              </View>
            </Rise>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

/** The brand's banners from the last branch's live menu (or the first branch), for the deals strip. */
function useBanners(): BrandDesign["banners"] {
  const store = useStore();
  const [banners, setBanners] = useState<BrandDesign["banners"]>([]);
  const branches = store.brand?.branches ?? [];
  const preferred = store.mode ? branches.find((b) => b.id === store.mode!.branchId) : undefined;
  const branch = preferred ?? branches[0];
  useEffect(() => {
    if (!branch) return;
    let live = true;
    void fetchMenu(branch.token)
      .then((snap) => {
        if (!live || !snap.brand.design) return;
        setBanners(bannersAt(snap.brand.design, new Date(), snap.branch.timezone ?? "Africa/Cairo"));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [branch?.token]);
  return banners;
}

function PersonIcon() {
  return (
    <View style={{ width: 20, height: 20, alignItems: "center" }}>
      <View style={{ width: 9, height: 9, borderRadius: 5, borderWidth: 2, borderColor: colors.cream }} />
      <View style={{ width: 16, height: 8, marginTop: 2, borderTopLeftRadius: 8, borderTopRightRadius: 8, borderWidth: 2, borderBottomWidth: 0, borderColor: colors.cream }} />
    </View>
  );
}

/** An order still under way: its live status when it has a tracking link. Tap to follow it. */
function ActiveCard({ order: o }: { order: PastOrder }) {
  const store = useStore();
  const { t, lang, font } = useI18n();
  const live = useTracking(o.trackToken, (d) => {
    store.noteStatus(d.order.number, d.status);
    void updateLive(livePropsFrom(d, t, lang));
  });
  const status = live.kind === "ready" ? live.data.status : null;
  return (
    <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: "/order/[number]", params: { number: o.number } })} style={({ pressed }) => [ui.card, styles.active, pressed && ui.pressed]}>
      <View style={styles.rowBetween}>
        <View style={styles.tagRow}>
          {status && <LiveDot color={colors.forest} />}
          <Text style={[styles.tag, { fontFamily: font.bodyBold }]}>{t.activeTag}</Text>
        </View>
        <Body style={styles.muted}>{new Date(o.placedAt).toLocaleTimeString(lang === "ar" ? "ar-EG" : "en-GB", { hour: "numeric", minute: "2-digit" })}</Body>
      </View>
      {status ? (
        <Pop value={status}>
          <Heading style={styles.activeTitle}>{t.status[status]}</Heading>
        </Pop>
      ) : (
        <Heading style={styles.activeTitle}>{t.activeLine(o.number)}</Heading>
      )}
      <Body style={styles.muted}>{o.trackToken ? `${o.number} · ${t.tapToTrack}` : t.activeSub}</Body>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  header: { backgroundColor: colors.forest, paddingHorizontal: 20, paddingBottom: 24, borderBottomLeftRadius: 28, borderBottomRightRadius: 28, overflow: "hidden", gap: 8 },
  headRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" },
  logo: { width: 140, height: 90 },
  iconButton: { width: 44, height: 44, borderRadius: 22, borderWidth: 2, borderColor: colors.cream, alignItems: "center", justifyContent: "center" },
  tagline: { color: colors.sunshine, fontSize: 14, writingDirection: "rtl" },
  hi: { color: colors.cream, fontSize: 32, lineHeight: 36 },
  body: { padding: 20, gap: 18 },
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  active: { gap: 6 },
  tagRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  activeTitle: { fontSize: 22 },
  tag: { backgroundColor: colors.sunshine, color: colors.ink, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, overflow: "hidden", fontSize: 12 },
  muted: { color: colors.muted, fontSize: 13 },
  start: { minHeight: 64 },
  section: { gap: 10 },
  sectionTitle: { fontSize: 22 },
  bleed: { marginHorizontal: -20 },
  deals: { gap: 10, paddingHorizontal: 20 },
  deal: { width: 270, minHeight: 120, borderRadius: radius.card, borderWidth: 2, borderColor: colors.ink, flexDirection: "row", overflow: "hidden" },
  dealText: { flex: 1, padding: 14, gap: 4 },
  dealTag: { alignSelf: "flex-start", backgroundColor: colors.sunshine, color: colors.ink, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 2, overflow: "hidden", fontSize: 11 },
  dealTitle: { fontSize: 20, lineHeight: 23 },
  dealSub: { fontSize: 12 },
  dealImg: { width: 100 },
  dealBadge: { fontSize: 30, alignSelf: "center", paddingHorizontal: 14 },
  points: { gap: 10 },
  stamps: { flexDirection: "row", gap: 5 },
  stamp: { flex: 1, aspectRatio: 1, borderRadius: 99, borderWidth: 2, borderColor: colors.ink },
  again: { flexDirection: "row", alignItems: "center", gap: 12 },
  againButton: { minHeight: 44, paddingHorizontal: 14 },
});
