import { useEffect, useRef, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type ScrollViewInstance } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { bannersAt, formatMoney, type BrandDesign } from "@menu/core";
import { absolute, fetchMenu } from "../src/api";
import { useI18n } from "../src/i18n";
import { Grain, LiveDot, Pop, Rise, useReducedMotion } from "../src/motion";
import { useTracking } from "../src/tracking";
import { updateLive } from "../src/push";
import { livePropsFrom } from "../src/live/props";
import { isActive, useStore, type PastOrder } from "../src/store";
import { colors, radius } from "../src/theme";
import { Body, Button, Heading, Strong, ui } from "../src/ui";
import { isOn, useLoyalty } from "../src/loyalty";
import { LoyaltyCard } from "../src/LoyaltyCard";
import { StampCard } from "../src/Passport";
import { useAchievements, unseen } from "../src/achievements";
import { NewBadge } from "../src/Badges";
import { unseenDone, useChallenges } from "../src/challenges";

const LOGO = require("../assets/logo-orange.png");

/**
 * Home: where the app opens. An order on its way jumps to the top, then Start an order, deals (the
 * brand's menu banners), Mabroom rewards, and the last order to repeat. Account sits in the corner.
 */
export default function HomeScreen() {
  const store = useStore();
  const { t, lang, rtl, font } = useI18n();
  const insets = useSafeAreaInsets();
  const banners = useBanners();
  const active = store.orders.filter((o) => isActive(o));
  const last = store.orders[0];
  const { loyalty, retry } = useLoyalty();
  const badges = useAchievements();
  const fresh = unseen(badges.list);
  const challenges = useChallenges();
  const finished = unseenDone(challenges.list);

  const reorder = (o: PastOrder) => {
    store.queueReorder(o.lines);
    router.push("/start");
  };

  return (
    <View style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      {/* The header stays put above the scrolling page, so the account button is always on top and reachable. */}
      <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
        <Grain />
        <View style={styles.headRow}>
          {/* Account on the leading side, logo on the trailing side: on iPhone the trailing end of the top strip belongs
              to iOS's (hidden) navigation bar, which swallowed taps on a button there. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t.account}
            onPress={() => router.navigate("/account")}
            style={({ pressed }) => [styles.iconButton, pressed && styles.iconPressed]}
            hitSlop={12}
          >
            <PersonIcon />
          </Pressable>
          <Image source={LOGO} style={styles.logo} resizeMode="contain" accessibilityLabel="Mabroom" />
        </View>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: insets.bottom + 112 }}>

        <View style={styles.body}>
          {active.map((o, i) => (
            <Rise key={o.number} delay={60 * i}>
              <ActiveCard order={o} />
            </Rise>
          ))}


          {/* One celebration at a time: a new badge first, then a finished challenge. */}
          {fresh.length > 0 ? (
            <Rise delay={40}>
              <NewBadge list={fresh} onDone={badges.markSeen} />
            </Rise>
          ) : finished.length > 0 ? (
            <Rise delay={40}>
              <NewBadge list={finished} onDone={challenges.markSeen} kicker={t.challengeComplete} more={t.moreChallenges} seeLabel={t.seeChallenges} />
            </Rise>
          ) : null}

          <Rise delay={80}>
            {isOn(loyalty) && loyalty.passport ? <StampCard p={loyalty.passport} /> : <LoyaltyCard loyalty={loyalty} retry={retry} />}
          </Rise>

          {banners.length > 0 && (
            <Rise delay={140} style={styles.section}>
              <Heading style={styles.sectionTitle}>{t.deals}</Heading>
              <Deals banners={banners} />
            </Rise>
          )}


          {last && (
            <Rise delay={260} style={styles.section}>
              <Heading style={styles.sectionTitle}>{t.again}</Heading>
              <View style={styles.again}>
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
      {/* Start order stays pinned to the bottom (Omar, 15 Dec). */}
      <View style={[styles.startBar, { paddingBottom: insets.bottom + 12 }]}>
        <Rise delay={200}>
          <Button label={t.orderNow} onPress={() => router.push("/start")} style={styles.start} />
        </Rise>
      </View>
    </View>
  );
}

/**
 * The deals carousel: one banner across the section at a time, swiped or moving on by itself every
 * few seconds (not with Reduce Motion, and not while a finger is on it), with dots underneath.
 */
function Deals({ banners }: { banners: BrandDesign["banners"] }) {
  const { lang, rtl, font } = useI18n();
  const reduced = useReducedMotion();
  const { width: screen } = useWindowDimensions();
  const width = screen - 40;
  const list = useRef<ScrollViewInstance>(null);
  const [index, setIndex] = useState(0);
  const touching = useRef(false);

  useEffect(() => {
    if (reduced || banners.length < 2) return;
    const id = setInterval(() => {
      if (touching.current) return;
      setIndex((i) => {
        const next = (i + 1) % banners.length;
        list.current?.scrollTo({ x: next * width, animated: true });
        return next;
      });
    }, 5000);
    return () => clearInterval(id);
  }, [reduced, banners.length, width]);

  return (
    <View style={styles.carousel}>
      {/* Paging runs left to right in both languages (scroll offsets differ in right-to-left); the text inside follows the language. */}
      <ScrollView
        ref={list}
        horizontal
        pagingEnabled
        decelerationRate="fast"
        showsHorizontalScrollIndicator={false}
        style={[styles.dealsList, { width, direction: "ltr" }]}
        onTouchStart={() => (touching.current = true)}
        onTouchEnd={() => (touching.current = false)}
        onMomentumScrollEnd={(e) => setIndex(Math.round(Math.abs(e.nativeEvent.contentOffset.x) / width))}
        onScroll={(e) => setIndex(Math.round(Math.abs(e.nativeEvent.contentOffset.x) / width))}
        scrollEventThrottle={64}
      >
        {banners.map((b) => {
          const look = b.style === "highlight" ? { bg: colors.sunshine, fg: colors.ink } : b.style === "deep" ? { bg: colors.forest, fg: colors.cream } : { bg: colors.orange, fg: colors.ink };
          const img = absolute(b.imageUrl);
          return (
            <Pressable key={b.id} accessibilityRole="button" onPress={() => router.push("/start")} style={[styles.deal, { width, backgroundColor: look.bg, flexDirection: rtl ? "row-reverse" : "row" }]}>
              {b.style === "deep" && <Grain opacity={0.25} />}
              <View style={styles.dealText}>
                {!!(b.kicker[lang] || b.kicker.en) && <Text style={[styles.dealTag, { fontFamily: font.bodyBold }, rtl && styles.selfEnd]}>{b.kicker[lang] || b.kicker.en}</Text>}
                <Text numberOfLines={3} adjustsFontSizeToFit minimumFontScale={0.8} style={[styles.dealTitle, { fontFamily: font.heading, color: look.fg, textAlign: rtl ? "right" : "left" }, lang === "en" && ui.upper]}>{b.headline[lang] || b.headline.en}</Text>
                {!!(b.meta[lang] || b.meta.en) && <Text numberOfLines={2} style={[styles.dealSub, { fontFamily: font.body, color: look.fg, textAlign: rtl ? "right" : "left" }]}>{b.meta[lang] || b.meta.en}</Text>}
              </View>
              {img ? <Image source={{ uri: img }} style={styles.dealImg} /> : !!b.badge && <Text style={[styles.dealBadge, { fontFamily: font.heading, color: look.fg }]}>{b.badge}</Text>}
            </Pressable>
          );
        })}
      </ScrollView>
      {banners.length > 1 && (
        <View style={styles.dots}>
          {banners.map((b, i) => (
            <View key={b.id} style={[styles.dot, i === index && styles.dotOn]} />
          ))}
        </View>
      )}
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
    <View pointerEvents="none" style={{ width: 20, height: 20, alignItems: "center" }}>
      <View style={{ width: 9, height: 9, borderRadius: 5, borderWidth: 2, borderColor: colors.forest }} />
      <View style={{ width: 16, height: 8, marginTop: 2, borderTopLeftRadius: 8, borderTopRightRadius: 8, borderWidth: 2, borderBottomWidth: 0, borderColor: colors.forest }} />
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
  header: { backgroundColor: colors.forest, paddingHorizontal: 20, paddingBottom: 12, overflow: "hidden" },
  headRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", zIndex: 1 },
  logo: { width: 96, height: 52 },
  iconButton: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.cream, alignItems: "center", justifyContent: "center" },
  iconPressed: { backgroundColor: "rgba(243,232,204,0.2)" },
  body: { padding: 20, gap: 18 },
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  active: { gap: 6 },
  tagRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  activeTitle: { fontSize: 22 },
  tag: { backgroundColor: colors.sunshine, color: colors.ink, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, overflow: "hidden", fontSize: 12 },
  muted: { color: colors.muted, fontSize: 13 },
  start: { minHeight: 64 },
  startBar: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 16, paddingTop: 12 },
  section: { gap: 10 },
  sectionTitle: { fontSize: 22 },
  carousel: { gap: 10 },
  dealsList: { borderRadius: radius.card, borderWidth: 2, borderColor: colors.ink, overflow: "hidden" },
  deal: { height: 170, overflow: "hidden" },
  dealText: { flex: 1, padding: 18, gap: 6, justifyContent: "flex-end" },
  selfEnd: { alignSelf: "flex-end" },
  dots: { flexDirection: "row", justifyContent: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.line, borderWidth: 1.5, borderColor: colors.ink },
  dotOn: { width: 22, backgroundColor: colors.ink },
  dealTag: { alignSelf: "flex-start", backgroundColor: colors.sunshine, color: colors.ink, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 2, overflow: "hidden", fontSize: 11 },
  dealTitle: { fontSize: 24, lineHeight: 28 },
  dealSub: { fontSize: 14 },
  dealImg: { width: "42%" },
  dealBadge: { fontSize: 36, alignSelf: "center", paddingHorizontal: 16 },
  again: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.line },
  againButton: { minHeight: 44, paddingHorizontal: 14 },
});
