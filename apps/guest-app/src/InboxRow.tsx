import { Pressable, StyleSheet, Text, View } from "react-native";
import { router, type Href } from "expo-router";
import { useI18n } from "./i18n";
import { useNotices } from "./notices";
import { colors, radius } from "./theme";
import { Strong } from "./ui";

/** A plain row that opens Messages, with how many are new. Hidden until the program answers. */
export function InboxRow() {
  const { t, rtl, font } = useI18n();
  const { unread, loaded } = useNotices();
  if (!loaded) return null;
  return (
    <Pressable accessibilityRole="link" onPress={() => router.push("/inbox" as Href)} style={styles.row}>
      <Strong style={{ flex: 1 }}>{t.inbox}</Strong>
      {unread > 0 && <Text style={[styles.badge, { fontFamily: font.bodyBold }]}>{t.inboxNew(unread)}</Text>}
      <View>
        <Text style={styles.chevron}>{rtl ? "‹" : "›"}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line, minHeight: 48 },
  badge: { backgroundColor: colors.orange, color: colors.ink, fontSize: 13, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 2, overflow: "hidden" },
  chevron: { fontSize: 22, color: colors.muted },
});
