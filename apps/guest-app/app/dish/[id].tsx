import { useMemo, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import { defaultSelection, formatMoney, groupLimits, isOpen, optionPrice, photoSrc, priceAt, toggleOption, unitPrice, type OptionGroup, type SnapshotProduct } from "@menu/core";
import { absolute } from "../../src/api";
import { useI18n, type Strings } from "../../src/i18n";
import { useReady } from "../../src/store";
import { colors, radius } from "../../src/theme";
import { Body, Button, Heading, Stepper, Strong } from "../../src/ui";

const groupTitle = (g: OptionGroup, t: Strings) => (g.kind === "size" ? t.size : g.kind === "choice" ? t.choose : t.extras);

function groupNote(g: OptionGroup, t: Strings): string {
  if (g.kind === "size") return t.required;
  const { min, max } = groupLimits(g);
  const limit = max != null && max === min && min > 0 ? t.pickN(min) : max != null ? t.upTo(max) : "";
  return [limit, min > 0 ? t.required : ""].filter(Boolean).join(" · ");
}

/** Why the dish can't go on the order yet, as the web menu says it (selectionProblem in apps/guest). */
function selectionProblem(p: SnapshotProduct, sel: Record<string, string[]>, t: Strings, lang: "ar" | "en"): string | null {
  for (const g of p.optionGroups) {
    const picked = g.options.filter((o) => sel[g.id]?.includes(o.id));
    if (picked.some((o) => !isOpen(o))) return t.optionSoldOut;
    const { min } = groupLimits(g);
    if (picked.length < min) {
      if (g.options.filter(isOpen).length < min) return t.soldOut;
      return t.pickMore(min - picked.length, g.name[lang] || g.name.en || groupTitle(g, t));
    }
  }
  return null;
}

/** The dish sheet: photo, choices with their prices now, quantity, and Add with the running price. */
export default function DishScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const store = useReady();
  const { t, lang, rtl, font } = useI18n();
  const insets = useSafeAreaInsets();
  const p = store?.ready.snap.products[id ?? ""];
  const [sel, setSel] = useState<Record<string, string[]>>(() => (p ? defaultSelection(p) : {}));
  const [qty, setQty] = useState(1);
  const now = useMemo(() => (p && store ? priceAt(p, new Date(), store.ready.snap.branch.timezone ?? "Africa/Cairo") : null), [p, store]);

  if (!store || !p || !now) {
    return (
      <View style={styles.center}>
        <Button label={t.backToMenu} onPress={() => router.back()} />
      </View>
    );
  }

  const currency = store.ready.snap.brand.currency;
  const money = (v: number) => formatMoney(v, currency, lang);
  const problem = p.availability === "sold_out" ? t.soldOut : selectionProblem(p, sel, t, lang);
  const total = unitPrice(p, sel, now) * qty;
  const photo = absolute(p.photo ? photoSrc(p.photo) : p.imageUrl);
  const description = p.description[lang] || p.description.en;

  const add = () => {
    store.add({ pid: p.id, qty, sel });
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    router.back();
  };

  return (
    <View style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      <ScrollView contentContainerStyle={{ paddingBottom: 140 }}>
        {photo ? <Image source={{ uri: photo }} style={styles.photo} resizeMode="contain" accessibilityIgnoresInvertColors /> : <View style={styles.grabber} />}
        <View style={styles.body}>
          <Heading>{p.name[lang] || p.name.en}</Heading>
          {!!description && <Body style={styles.muted}>{description}</Body>}
          {p.optionGroups.map((g) => (
            <View key={g.id} style={styles.group}>
              <View style={styles.groupHead}>
                <Strong style={styles.groupName}>{g.name[lang] || g.name.en || groupTitle(g, t)}</Strong>
                {!!groupNote(g, t) && <Text style={[styles.badge, { fontFamily: font.bodyBold }]}>{groupNote(g, t)}</Text>}
              </View>
              {g.options.map((o) => {
                const on = !!sel[g.id]?.includes(o.id);
                const out = !isOpen(o);
                const price = optionPrice(o, now);
                const single = groupLimits(g).max === 1;
                return (
                  <Pressable
                    key={o.id}
                    accessibilityRole={single ? "radio" : "checkbox"}
                    accessibilityState={{ checked: on, disabled: out }}
                    disabled={out && !on}
                    onPress={() => setSel((cur) => ({ ...cur, [g.id]: toggleOption(g, cur[g.id] ?? [], o.id) }))}
                    style={[styles.option, on && styles.optionOn, out && styles.dim]}
                  >
                    <View style={[styles.tick, single && styles.round, on && styles.tickOn]} />
                    <Body style={styles.optionName}>{o.name[lang] || o.name.en}</Body>
                    <Body style={styles.muted}>{out ? t.soldOut : g.kind === "size" ? money(price) : price ? `+${money(price)}` : ""}</Body>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
      </ScrollView>
      <View style={[styles.bar, { paddingBottom: insets.bottom + 12 }]}>
        {problem && <Body style={styles.problem}>{problem}</Body>}
        <View style={styles.barRow}>
          <Stepper value={qty} onChange={setQty} min={1} />
          <Button label={t.addToOrder} trailing={money(total)} onPress={add} disabled={!!problem} style={styles.addButton} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  center: { flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.cream },
  /* Cut-out dish photos (no background, standing upright, close on the filling) float on the page (11 Dec). */
  photo: { width: "100%", height: 340, marginTop: 24 },
  grabber: { height: 24 },
  body: { padding: 20, gap: 8 },
  muted: { color: colors.muted, fontSize: 14 },
  group: { marginTop: 16, gap: 0 },
  groupHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 },
  groupName: { fontSize: 17, flexShrink: 1 },
  badge: { backgroundColor: colors.sunshine, color: colors.ink, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, overflow: "hidden", fontSize: 12 },
  /* Options as a checklist with hairlines, not a box each (11 Dec): the tick shows the choice. */
  option: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, borderBottomWidth: 1, borderBottomColor: colors.line },
  optionOn: {},
  dim: { opacity: 0.5 },
  tick: { width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: colors.ink },
  round: { borderRadius: 11 },
  tickOn: { backgroundColor: colors.forest, borderColor: colors.forest },
  optionName: { flex: 1 },
  bar: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 16, paddingTop: 12, gap: 8, backgroundColor: colors.cream, borderTopWidth: 2, borderTopColor: colors.ink },
  barRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  addButton: { flex: 1 },
  problem: { color: colors.tomato, fontSize: 14 },
});
