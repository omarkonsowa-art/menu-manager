import { Pressable, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import type { PublicBranch } from "./api";
import { useI18n } from "./i18n";
import type { OrderMode, SavedAddress } from "./store";
import { colors } from "./theme";
import { Body, Strong, ui } from "./ui";

/** Building, floor and flat go into the one address line the API takes, labelled in the guest's language. */
export function addressText(a: SavedAddress, labels: { building: string; floor: string; flat: string }): string {
  return [a.street, a.building && `${labels.building} ${a.building}`, a.floor && `${labels.floor} ${a.floor}`, a.flat && `${labels.flat} ${a.flat}`].filter(Boolean).join("، ");
}

/** Where the order goes, to confirm before paying: the address (or pickup branch), with Change. */
export function WhereCard({ mode, address, branch }: { mode: OrderMode | null | undefined; address: SavedAddress | null | undefined; branch: PublicBranch }) {
  const { t, lang } = useI18n();
  const delivery = mode?.channel === "delivery";
  return (
    <Pressable accessibilityRole="button" onPress={() => router.push("/start")} style={[ui.card, styles.where]}>
      <View style={styles.text}>
        <Body style={styles.muted}>{delivery ? t.deliveringTo : t.pickupFrom}</Body>
        <Strong>{delivery && address ? address.label : branch.name[lang] || branch.name.en}</Strong>
        {delivery && address && (
          <Body style={styles.muted} numberOfLines={2}>
            {addressText(address, { building: t.building, floor: t.floor, flat: t.flat })}
          </Body>
        )}
        {delivery && <Body style={styles.muted}>{branch.name[lang] || branch.name.en}</Body>}
      </View>
      <Strong style={styles.change}>{t.change}</Strong>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  where: { flexDirection: "row", alignItems: "center", gap: 12 },
  text: { flex: 1, gap: 2 },
  muted: { color: colors.muted, fontSize: 13 },
  change: { color: colors.forest },
});
