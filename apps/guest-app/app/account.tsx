import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { formatMoney } from "@menu/core";
import { useI18n } from "../src/i18n";
import { Rise } from "../src/motion";
import { useSession } from "../src/session";
import { useStore, type PastOrder } from "../src/store";
import { colors } from "../src/theme";
import { Back, Body, Button, Heading, Strong } from "../src/ui";
import { useLoyalty } from "../src/loyalty";
import { LoyaltyCard } from "../src/LoyaltyCard";
import { InboxRow } from "../src/InboxRow";
import { isOn } from "../src/loyalty";

/**
 * Account, behind the icon on Home: past orders to repeat, saved addresses, and the rest as it comes
 * (points, rewards messages). Name and number come from the signed-in account; orders and addresses
 * still live on this phone.
 */
export default function AccountScreen() {
  const store = useStore();
  const { t, lang, rtl } = useI18n();
  const insets = useSafeAreaInsets();
  const session = useSession();
  const who = session.customer ?? { name: null, phone: null };
  const { loyalty, retry } = useLoyalty();

  const reorder = (o: PastOrder) => {
    store.queueReorder(o.lines);
    router.push("/start");
  };
  const when = (iso: string) =>
    new Date(iso).toLocaleDateString(lang === "ar" ? "ar-EG" : "en-GB", {
      day: "numeric",
      month: "short",
    });

  return (
    <View style={[styles.screen, { direction: rtl ? "rtl" : "ltr" }]}>
      <ScrollView
        contentContainerStyle={[
          styles.body,
          { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 32 },
        ]}
      >
        <Back />
        {!!who.name && (
          <View>
            <Heading>{who.name}</Heading>
            {!!who.phone && <Body style={styles.muted}>{who.phone}</Body>}
          </View>
        )}

        <Heading style={styles.title}>{t.pastOrders}</Heading>
        {!store.orders.length && <Body style={styles.muted}>{t.noOrders}</Body>}
        <View>
          {store.orders.map((o, i) => (
            <Rise key={o.number} delay={40 * Math.min(i, 6)}>
              <View style={[styles.row, styles.order]}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() =>
                    router.push({
                      pathname: "/order/[number]",
                      params: { number: o.number },
                    })
                  }
                  style={{ flex: 1, gap: 2 }}
                >
                  <Strong numberOfLines={2}>
                    {o.names.map((n) => n[lang] || n.en).join(" · ")}
                  </Strong>
                  <Body style={styles.muted}>
                    {[
                      when(o.placedAt),
                      o.channel === "delivery" ? t.delivery : t.pickup,
                      formatMoney(o.total, o.currency, lang),
                    ].join(" · ")}
                  </Body>
                  {o.status && (
                    <Body style={styles.muted}>{t.status[o.status]}</Body>
                  )}
                </Pressable>
                <Button
                  kind="plain"
                  label={t.reorder}
                  onPress={() => reorder(o)}
                  style={styles.small}
                />
              </View>
            </Rise>
          ))}
        </View>

        <Heading style={styles.title}>{t.savedAddresses}</Heading>
        <View>
          {store.addresses.map((a) => (
            <View key={a.id} style={[styles.row, { gap: 2 }]}>
              <Strong>{a.label}</Strong>
              <Body style={styles.muted}>
                {[a.street, a.building].filter(Boolean).join("، ")}
              </Body>
            </View>
          ))}
        </View>
        <Button
          kind="plain"
          label={t.newAddress}
          onPress={() => router.push("/address")}
        />

        <View style={styles.points}>
          <LoyaltyCard loyalty={loyalty} retry={retry} />
        </View>
        {isOn(loyalty) && <InboxRow />}
        <Button
          kind="plain"
          label={t.signOut}
          onPress={() => void session.signOut()}
          style={{ marginTop: 10 }}
        />
        <Body style={[styles.muted, styles.center]}>{t.langNote}</Body>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.cream },
  body: { paddingHorizontal: 20, gap: 12 },
  title: { fontSize: 22, marginTop: 10 },
  muted: { color: colors.muted, fontSize: 13 },
  center: { textAlign: "center", marginTop: 8 },
  order: { flexDirection: "row", alignItems: "center", gap: 10 },
  small: { minHeight: 44, paddingHorizontal: 14 },
  points: { marginTop: 18 },
  /* Lists with hairlines, not a card per order or address (11 Dec). */
  row: {
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
});
