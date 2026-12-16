import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Modal, Platform, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "./i18n";
import { colors, radius } from "./theme";
import { Heading } from "./ui";

/**
 * A bottom sheet for picking from a short list (Omar, 16 Dec): the dark layer behind it fades in on
 * its own while only the sheet slides up, and both go away the same way. Used by the order page's
 * Change rows (how to pay; where it goes). Tapping the dark layer or Back closes it.
 */
export function Sheet({ visible, onClose, title, children }: { visible: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { rtl } = useI18n();
  const shade = useRef(new Animated.Value(0)).current;
  const rise = useRef(new Animated.Value(0)).current;
  // Kept mounted while it animates out, then the Modal closes.
  const [mounted, setMounted] = useState(visible);
  const [height, setHeight] = useState(600);

  useEffect(() => {
    if (visible) setMounted(true);
    const native = Platform.OS !== "web";
    const run = Animated.parallel([
      Animated.timing(shade, { toValue: visible ? 1 : 0, duration: visible ? 260 : 200, easing: Easing.out(Easing.quad), useNativeDriver: native }),
      Animated.timing(rise, { toValue: visible ? 1 : 0, duration: visible ? 300 : 220, easing: visible ? Easing.out(Easing.cubic) : Easing.in(Easing.cubic), useNativeDriver: native }),
    ]);
    run.start(({ finished }) => {
      if (finished && !visible) setMounted(false);
    });
    return () => run.stop();
  }, [visible]);

  if (!mounted) return null;
  const translateY = rise.interpolate({ inputRange: [0, 1], outputRange: [height, 0] });
  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <View style={styles.fill}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.shade, { opacity: shade }]}>
          <Pressable style={styles.fill} onPress={onClose} accessibilityRole="button" accessibilityLabel={title} />
        </Animated.View>
        <Animated.View
          onLayout={(e) => setHeight(e.nativeEvent.layout.height)}
          style={[styles.sheet, { paddingBottom: insets.bottom + 16, direction: rtl ? "rtl" : "ltr", transform: [{ translateY }] }]}
        >
          <Heading style={styles.title}>{title}</Heading>
          {children}
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: "flex-end" },
  shade: { backgroundColor: "rgba(20,17,15,0.4)" },
  sheet: { maxHeight: "85%", backgroundColor: colors.cream, borderTopLeftRadius: radius.card, borderTopRightRadius: radius.card, paddingHorizontal: 16, paddingTop: 18 },
  title: { fontSize: 20, marginBottom: 6 },
});
