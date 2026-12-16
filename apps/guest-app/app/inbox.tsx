import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, View } from "react-native";
import { router, type Href } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { allowLoyaltyPush, saveNoticePrefs, stopLoyaltyPush, type GuestNotice, type NoticeKind, type NoticePrefs } from "../src/api";
import { useI18n } from "../src/i18n";
import { NOTICE_KINDS, QUIET, quietChoice, useNoticePrefs, useNotices, type QuietChoice } from "../src/notices";
import { native, rewardsPushAddress, savedPushToken } from "../src/push";
import { useSession } from "../src/session";
import { Rise } from "../src/motion";
import { colors } from "../src/theme";
import { Back, Body, Heading, Strong } from "../src/ui";

/**
 * Messages, from Rewards and Account: what the rewards program told the guest (tokens, levels,
 * badges, challenges, tokens about to expire), newest first, then their notification choices.
 * Pushes stay off until the guest turns them on here, which asks the phone and is their consent.
 * Plain rows with hairlines, no cards.
 */
export default function InboxScreen() {
  const { t, lang, rtl } = useI18n();
  const insets = useSafeAreaInsets();
  const { token } = useSession();
  const notices = useNotices();
  const [prefs, setPrefs] = useNoticePrefs();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Rows that were new when the screen opened keep their dot while it's open.
  const fresh = useRef<Set<string> | null>(null);
  if (fresh.current === null && notices.loaded) fresh.current = new Set(notices.list.filter((n) => !n.read).map((n) => n.id));
  const { unread, readAll } = notices;
  useEffect(() => {
    if (unread > 0) readAll();
  }, [unread, readAll]);

  const when = (iso: string) => {
    const d = new Date(iso);
    const sameDay = d.toDateString() === new Date().toDateString();
    const loc = lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB";
    return sameDay ? d.toLocaleTimeString(loc, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(loc, { day: "numeric", month: "short" });
  };
  const open = (n: GuestNotice) => {
    if (n.data.link === "/rewards") router.push("/rewards" as Href);
  };

  const save = async (change: Partial<Omit<NoticePrefs, "push">> & { push?: false }) => {
    if (!token || !prefs) return;
    const before = prefs;
    setPrefs({ ...prefs, ...change });
    setProblem(null);
    try {
      setPrefs((await saveNoticePrefs(token, change, lang)).prefs);
    } catch (e) {
      setPrefs(before);
      setProblem((e as Error).message);
    }
  };
  const togglePush = async (on: boolean) => {
    if (!token || !prefs || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      if (!on) {
        setPrefs((await stopLoyaltyPush(token, await savedPushToken(), lang)).prefs);
        return;
      }
      const address = await rewardsPushAddress();
      if ("problem" in address) {
        setProblem(address.problem === "denied" ? t.pushDenied : t.pushUnsupported);
        return;
      }
      setPrefs((await allowLoyaltyPush(token, { ...address, lang })).prefs);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const kindLabel: Record<NoticeKind, string> = { tokens: t.kindTokens, level: t.kindLevel, rank: t.kindRank, badge: t.kindBadge, challenge: t.kindChallenge, expiring: t.kindExpiring, stamp: t.kindStamp };
  const quietLabel: Record<QuietChoice, string> = { night: t.quietNight, late: t.quietLate, none: t.quietNone };
  const quiet = prefs ? quietChoice(prefs) : null;

  return (
    <View style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      <ScrollView contentContainerStyle={[styles.body, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 32 }]}>
        <Back />
        <Heading>{t.inbox}</Heading>
        {notices.loaded && !notices.list.length && <Body style={styles.muted}>{t.noNotices}</Body>}
        <View>
          {notices.list.map((n, i) => (
            <Rise key={n.id} delay={30 * Math.min(i, 8)}>
              <Pressable accessibilityRole={n.data.link ? "link" : undefined} onPress={() => open(n)} style={[styles.line, styles.notice]}>
                <View style={[styles.dot, fresh.current?.has(n.id) && styles.dotOn]} />
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={styles.top}>
                    <Strong style={{ flex: 1 }}>{n.title[lang] || n.title.en}</Strong>
                    <Body style={styles.muted}>{when(n.createdAt)}</Body>
                  </View>
                  <Body style={styles.muted}>{n.body[lang] || n.body.en}</Body>
                </View>
              </Pressable>
            </Rise>
          ))}
        </View>

        {prefs && (
          <>
            <Heading style={styles.title}>{t.notifySettings}</Heading>
            <View style={[styles.line, styles.setting]}>
              <View style={{ flex: 1, gap: 2 }}>
                <Strong>{t.pushOn}</Strong>
                <Body style={styles.muted}>{native ? t.pushOnNote : t.pushUnsupported}</Body>
              </View>
              <Toggle label={t.pushOn} value={prefs.push} disabled={busy || (!native && !prefs.push)} onChange={(v) => void togglePush(v)} />
            </View>
            {!!problem && <Body style={styles.warn}>{problem}</Body>}

            {prefs.push && (
              <>
                <Strong style={styles.sub}>{t.tellMeAbout}</Strong>
                <View>
                  {NOTICE_KINDS.map((k) => {
                    const on = !prefs.muted.includes(k);
                    return (
                      <View key={k} style={[styles.line, styles.setting]}>
                        <Body style={{ flex: 1 }}>{kindLabel[k]}</Body>
                        <Toggle label={kindLabel[k]} value={on} onChange={(v) => void save({ muted: v ? prefs.muted.filter((m) => m !== k) : [...prefs.muted, k] })} />
                      </View>
                    );
                  })}
                </View>

                <Strong style={styles.sub}>{t.quietHours}</Strong>
                <View accessibilityRole="radiogroup">
                  {(Object.keys(QUIET) as QuietChoice[]).map((k) => (
                    <Pressable key={k} accessibilityRole="radio" accessibilityState={{ checked: quiet === k }} onPress={() => void save(QUIET[k])} style={[styles.line, styles.setting]}>
                      <Body style={{ flex: 1 }}>{quietLabel[k]}</Body>
                      <View style={[styles.radio, quiet === k && styles.radioOn]} />
                    </Pressable>
                  ))}
                </View>
                <Body style={styles.muted}>{t.quietNote}</Body>
              </>
            )}
          </>
        )}
      </ScrollView>
    </View>
  );
}

/** The platform switch in Mabroom colours. Kept left-to-right: on the web it breaks apart in RTL. */
function Toggle({ label, value, disabled, onChange }: { label: string; value: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={{ direction: "ltr" }}>
      <Switch
        accessibilityLabel={label}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
        trackColor={{ true: colors.forest, false: colors.line }}
        thumbColor={colors.card}
        {...({ activeThumbColor: colors.card } as object)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  body: { paddingHorizontal: 20, gap: 12 },
  title: { fontSize: 22, marginTop: 18 },
  sub: { marginTop: 10 },
  muted: { color: colors.muted, fontSize: 13 },
  warn: { color: colors.tomato, fontSize: 14 },
  line: { paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  notice: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  top: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 7 },
  dotOn: { backgroundColor: colors.orange },
  setting: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52 },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, borderColor: colors.muted },
  radioOn: { borderColor: colors.forest, borderWidth: 6 },
});
