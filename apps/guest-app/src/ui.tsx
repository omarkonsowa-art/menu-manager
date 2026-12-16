import type { ReactNode, Ref } from "react";
import { router } from "expo-router";
import { Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputInstance, type TextInputProps, type TextStyle, type ViewStyle } from "react-native";
import { useI18n } from "./i18n";
import { colors, radius } from "./theme";

/** Body text in the language's font, aligned to the reading direction. */
export function Body({ style, children, numberOfLines }: { style?: StyleProp<TextStyle>; children: ReactNode; numberOfLines?: number }) {
  const { font, rtl } = useI18n();
  return <Text numberOfLines={numberOfLines} style={[ui.body, { fontFamily: font.body, textAlign: rtl ? "right" : "left", writingDirection: rtl ? "rtl" : "ltr" }, style]}>{children}</Text>;
}

/** Bold body text (names, prices). */
export function Strong({ style, children, numberOfLines }: { style?: StyleProp<TextStyle>; children: ReactNode; numberOfLines?: number }) {
  const { font } = useI18n();
  return <Body numberOfLines={numberOfLines} style={[{ fontFamily: font.bodyBold }, style]}>{children}</Body>;
}

/** Loud heading: Archivo Black in capitals for English, Lalezar for Arabic. */
export function Heading({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const { font, lang, rtl } = useI18n();
  return <Text style={[ui.heading, { fontFamily: font.heading, textAlign: rtl ? "right" : "left" }, lang === "en" && ui.upper, style]}>{children}</Text>;
}

/** Orange call to action with ink text (white on orange fails contrast). Forest for the quieter kind. */
export function Button({ label, onPress, disabled, kind = "cta", style, trailing }: { label: string; onPress: () => void; disabled?: boolean; kind?: "cta" | "dark" | "plain" | "light"; style?: StyleProp<ViewStyle>; trailing?: string }) {
  const { font } = useI18n();
  // Every button is the Reorder button (Omar, 15 Dec): forest, no outline, the label in the page's
  // cream so it reads as cut out of the button.
  const text = kind === "light" ? colors.forest : colors.cream;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [ui.button, ui[kind], disabled && ui.disabled, pressed && ui.pressed, style]}>
      <Text numberOfLines={1} style={[ui.buttonText, ui.shrink, { fontFamily: font.bodyBold, color: text }]}>{label}</Text>
      {trailing != null && <Text numberOfLines={1} style={[ui.buttonText, { fontFamily: font.bodyBold, color: text }]}>{trailing}</Text>}
    </Pressable>
  );
}

/** − n + stepper. */
export function Stepper({ value, onChange, min = 0 }: { value: number; onChange: (n: number) => void; min?: number }) {
  const { font } = useI18n();
  return (
    <View style={ui.stepper}>
      <Pressable accessibilityRole="button" accessibilityLabel="−" onPress={() => onChange(Math.max(min, value - 1))} style={ui.step} hitSlop={6}>
        <Text style={[ui.stepText, { fontFamily: font.bodyBold }]}>−</Text>
      </Pressable>
      <Text style={[ui.stepValue, { fontFamily: font.bodyBold }]}>{value}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="+" onPress={() => onChange(Math.min(99, value + 1))} style={ui.step} hitSlop={6}>
        <Text style={[ui.stepText, { fontFamily: font.bodyBold }]}>+</Text>
      </Pressable>
    </View>
  );
}

/** A row of two or more choices (delivery or pickup). */
export function Segmented<T extends string>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  const { font } = useI18n();
  return (
    <View style={ui.segment}>
      {options.map((o) => (
        <Pressable key={o.value} accessibilityRole="tab" accessibilityState={{ selected: o.value === value }} onPress={() => onChange(o.value)} style={[ui.segOption, o.value === value && ui.segOn]}>
          <Text style={[ui.segText, { fontFamily: font.bodyBold }, o.value === value && ui.segTextOn]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Round back button; the arrow flips for right-to-left. */
export function Back({ onPress, light }: { onPress?: () => void; light?: boolean }) {
  const { rtl } = useI18n();
  const fill = light ? colors.cream : colors.forest;
  const c = light ? colors.forest : colors.cream;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={rtl ? "رجوع" : "Back"} onPress={onPress ?? (() => (router.canGoBack() ? router.back() : router.replace("/")))} hitSlop={8} style={[ui.back, { backgroundColor: fill }]}>
      <Text style={[ui.backArrow, { color: c }]}>{rtl ? "→" : "←"}</Text>
    </Pressable>
  );
}

/** A labelled text field. */
export function Field({ label, style, inputRef, ...rest }: TextInputProps & { label: string; inputRef?: Ref<TextInputInstance> }) {
  const { font, rtl } = useI18n();
  return (
    <View style={[ui.field, style]}>
      <Body style={ui.fieldLabel}>{label}</Body>
      <TextInput ref={inputRef} {...rest} placeholderTextColor={colors.muted} style={[ui.input, rest.multiline && ui.multi, { fontFamily: font.body, textAlign: rtl ? "right" : "left" }]} />
    </View>
  );
}

/** Label and amount on one line (totals). */
export function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  const T = strong ? Strong : Body;
  return (
    <View style={ui.row}>
      <T style={ui.rowLabel}>{label}</T>
      <T>{value}</T>
    </View>
  );
}

export const ui = StyleSheet.create({
  field: { gap: 4 },
  fieldLabel: { fontSize: 13, color: colors.muted },
  input: { minHeight: 50, borderWidth: 2, borderColor: colors.ink, borderRadius: 14, paddingHorizontal: 14, backgroundColor: colors.card, color: colors.ink, fontSize: 16 },
  multi: { minHeight: 80, paddingTop: 12, textAlignVertical: "top" },
  back: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  backArrow: { fontSize: 20, fontWeight: "700", marginTop: -2 },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  rowLabel: { flexShrink: 1 },
  body: { color: colors.ink, fontSize: 15 },
  heading: { color: colors.ink, fontSize: 26 },
  upper: { textTransform: "uppercase" },
  card: { backgroundColor: colors.card, borderRadius: radius.card, borderWidth: 2, borderColor: colors.ink, padding: 14 },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 12, borderRadius: radius.pill, paddingHorizontal: 18, minHeight: 54 },
  cta: { backgroundColor: colors.forest },
  dark: { backgroundColor: colors.forest },
  plain: { backgroundColor: colors.forest },
  /** The same button on a forest page: cream, the label cut out in forest. */
  light: { backgroundColor: colors.cream },
  disabled: { opacity: 0.45 },
  pressed: { transform: [{ scale: 0.98 }] },
  buttonText: { fontSize: 17 },
  shrink: { flexShrink: 1 },
  stepper: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: radius.pill, backgroundColor: colors.forest },
  step: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  stepText: { fontSize: 20, color: colors.cream },
  stepValue: { minWidth: 22, textAlign: "center", fontSize: 16, color: colors.cream },
  segment: { flexDirection: "row", borderRadius: radius.pill, padding: 3, backgroundColor: colors.line },
  segOption: { flex: 1, alignItems: "center", paddingVertical: 10, borderRadius: radius.pill },
  segOn: { backgroundColor: colors.forest },
  segText: { color: colors.ink, fontSize: 15 },
  segTextOn: { color: colors.cream },
});
