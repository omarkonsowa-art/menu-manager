import { Image, Platform, Pressable, StyleSheet, Text, View, type ImageSourcePropType, type TextStyle } from "react-native";
import { useI18n } from "./i18n";

/**
 * The order as an old till receipt: off-white paper with torn zigzag edges, typewriter type,
 * dashed rules, and dotted leaders between each line and its price. Quantities stay editable with
 * small − / + marks, so the receipt is also where the guest changes the order.
 */

const PAPER = "#FFFCF2";
const INK = "#2A2520";
/** Typewriter type for Latin; Arabic keeps the app's Arabic face (no Arabic monospace looks right). */
const MONO = Platform.select({ ios: "Courier", android: "monospace", default: "'Courier New', Courier, monospace" });

export interface ReceiptLine {
  key: string;
  name: string;
  picks: string[];
  qty: number;
  amount: string;
  onQty?: (n: number) => void;
}

/** Where the order goes, printed on the receipt like a delivery ticket, with a Change link. */
export interface ReceiptWhere {
  heading: string;
  name: string;
  lines: string[];
  changeLabel: string;
  onChange: () => void;
  /** A small drawing before the name (the payment row's cash or card). */
  icon?: ImageSourcePropType;
}

export interface ReceiptRow {
  label: string;
  value: string;
  strong?: boolean;
}

/** One row of torn paper teeth, pointing up (top edge) or down (bottom edge). */
function Teeth({ down }: { down?: boolean }) {
  return (
    <View style={[styles.teeth, down ? { marginTop: -1 } : { marginBottom: -1 }]} aria-hidden>
      {Array.from({ length: 40 }, (_, i) => (
        <View key={i} style={[styles.tooth, down ? styles.toothDown : styles.toothUp]} />
      ))}
    </View>
  );
}

/** Drawn, not typed: text dashes get an ellipsis on the web where they overflow. */
function Rule({ double }: { double?: boolean }) {
  const dash = (k: number) => (
    <View key={k} style={styles.dashRow}>
      {Array.from({ length: 60 }, (_, i) => (
        <View key={i} style={[styles.dash, double && styles.dashDark]} />
      ))}
    </View>
  );
  return (
    <View style={styles.rule} aria-hidden>
      {dash(0)}
      {double && dash(1)}
    </View>
  );
}

function Dots() {
  return (
    <View style={styles.dots} aria-hidden>
      {Array.from({ length: 80 }, (_, i) => (
        <View key={i} style={styles.dot} />
      ))}
    </View>
  );
}

const BARS = [3, 1, 2, 1, 1, 3, 1, 2, 2, 1, 3, 1, 1, 2, 1, 3, 2, 1, 1, 2, 3, 1, 2, 1, 1, 3, 1, 2];

function Barcode() {
  return (
    <View style={styles.barcode} aria-hidden>
      {BARS.map((w, i) => (
        <View key={i} style={{ width: w * 2, height: 34, backgroundColor: i % 2 ? "transparent" : INK }} />
      ))}
    </View>
  );
}

export function Receipt({ title, logo, subtitle, lines, rows, total, where, pay, footer }: { title: string; /** Printed at the top instead of the title text (the brand logo in black, Omar 16 Dec). */ logo?: ImageSourcePropType; subtitle: string[]; lines: ReceiptLine[]; rows: ReceiptRow[]; total: ReceiptRow; where?: ReceiptWhere; pay?: ReceiptWhere; footer: string }) {
  const { lang, font, rtl } = useI18n();
  const type: TextStyle = { fontFamily: lang === "ar" ? font.body : MONO, color: INK };
  const bold: TextStyle = { fontFamily: lang === "ar" ? font.bodyBold : MONO, fontWeight: lang === "ar" ? undefined : "700", color: INK };
  const upper: TextStyle = lang === "ar" ? {} : { textTransform: "uppercase", letterSpacing: 1 };
  const start: TextStyle = { textAlign: rtl ? "right" : "left" };

  const Leader = ({ label, value, strong }: ReceiptRow) => (
    <View style={styles.leaderRow}>
      <Text style={[strong ? bold : type, styles.text, upper, strong && styles.big]}>{label}</Text>
      <Dots />
      <Text style={[strong ? bold : type, styles.text, strong && styles.big, { writingDirection: "ltr" }]}>{value}</Text>
    </View>
  );

  return (
    <View style={styles.wrap}>
      <Teeth />
      <View style={styles.paper}>
        {logo ? <Image source={logo} style={styles.logo} resizeMode="contain" accessibilityLabel={title} /> : <Text style={[bold, styles.title, upper]}>{title}</Text>}
        {subtitle.map((s) => (
          <Text key={s} style={[type, styles.center, styles.small]}>
            {s}
          </Text>
        ))}
        <Rule />
        {lines.map((l) => (
          <View key={l.key} style={styles.line}>
            <View style={styles.leaderRow}>
              <Text style={[bold, styles.text, upper, styles.name, start]} numberOfLines={2}>
                {`${l.qty}× ${l.name}`}
              </Text>
              <Dots />
              <Text style={[bold, styles.text, { writingDirection: "ltr" }]}>{l.amount}</Text>
            </View>
            {!!l.picks.length && <Text style={[type, styles.small, styles.picks, start]}>{l.picks.map((p) => `+ ${p}`).join("\n")}</Text>}
            {l.onQty && (
              <View style={styles.qtyRow}>
                <Pressable accessibilityRole="button" accessibilityLabel={lang === "ar" ? `قلل ${l.name}` : `One less ${l.name}`} onPress={() => l.onQty!(l.qty - 1)} hitSlop={10} style={styles.qtyButton}>
                  <Text style={[bold, styles.qtyMark]}>−</Text>
                </Pressable>
                <Text style={[bold, styles.qtyValue]}>{l.qty}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={lang === "ar" ? `زوّد ${l.name}` : `One more ${l.name}`} onPress={() => l.onQty!(l.qty + 1)} hitSlop={10} style={styles.qtyButton}>
                  <Text style={[bold, styles.qtyMark]}>+</Text>
                </Pressable>
              </View>
            )}
          </View>
        ))}
        <Rule />
        {rows.map((r) => (
          <Leader key={r.label} {...r} />
        ))}
        <Rule double />
        <Leader {...total} strong />
        <Rule />
        {/* Where it goes, then how it's paid: the same printed block, each with its Change. */}
        {[where, pay].map(
          (w, i) =>
            w && (
              <View key={i} style={styles.where}>
                <Text style={[type, styles.small, upper, start]}>{w.heading}</Text>
                <View style={styles.whereRow}>
                  {w.icon && <Image source={w.icon} style={styles.icon} accessibilityIgnoresInvertColors />}
                  <View style={styles.whereText}>
                    <Text style={[bold, styles.text, upper, start]}>{w.name}</Text>
                    {w.lines.map((l) => (
                      <Text key={l} style={[type, styles.small, start]} numberOfLines={2}>
                        {l}
                      </Text>
                    ))}
                  </View>
                  <Pressable accessibilityRole="button" accessibilityLabel={`${w.changeLabel}: ${w.heading}`} onPress={w.onChange} hitSlop={12}>
                    <Text style={[bold, styles.change, upper]}>{w.changeLabel}</Text>
                  </Pressable>
                </View>
                <Rule />
              </View>
            ),
        )}
        <Text style={[type, styles.center, styles.small, upper]}>{footer}</Text>
        <Barcode />
      </View>
      <Teeth down />
    </View>
  );
}

const TOOTH = 14;

const styles = StyleSheet.create({
  wrap: { marginVertical: 6, shadowColor: "#000", shadowOpacity: 0.12, shadowRadius: 6, shadowOffset: { width: 0, height: 3 }, elevation: 3 },
  paper: { backgroundColor: PAPER, paddingHorizontal: 18, paddingVertical: 14, gap: 6 },
  teeth: { flexDirection: "row", height: TOOTH / 2, overflow: "hidden", direction: "ltr" },
  tooth: { width: TOOTH, height: TOOTH, backgroundColor: PAPER, transform: [{ rotate: "45deg" }] },
  toothUp: { marginTop: TOOTH / 2 - 1 },
  toothDown: { marginTop: -TOOTH / 2 - 1 },
  title: { fontSize: 22, textAlign: "center" },
  logo: { width: 120, height: 76, alignSelf: "center", marginBottom: 2 },
  center: { textAlign: "center" },
  text: { fontSize: 15 },
  small: { fontSize: 13, color: "#5E554C" },
  big: { fontSize: 18 },
  rule: { gap: 3, overflow: "hidden", marginVertical: 4 },
  dashRow: { flexDirection: "row", gap: 4, overflow: "hidden" },
  dash: { width: 6, height: 1.5, backgroundColor: "#9A8F82" },
  dashDark: { backgroundColor: INK },
  line: { gap: 2, paddingVertical: 4 },
  leaderRow: { flexDirection: "row", alignItems: "flex-end", gap: 6 },
  name: { flexShrink: 1 },
  dots: { flex: 1, minWidth: 12, flexDirection: "row", gap: 4, overflow: "hidden", marginBottom: 5, direction: "ltr" },
  dot: { width: 2, height: 2, borderRadius: 1, backgroundColor: "#9A8F82" },
  picks: { paddingStart: 22 },
  qtyRow: { flexDirection: "row", alignItems: "center", gap: 4, paddingStart: 16 },
  qtyButton: { width: 36, height: 32, alignItems: "center", justifyContent: "center" },
  qtyMark: { fontSize: 18, lineHeight: 20 },
  qtyValue: { minWidth: 28, textAlign: "center", fontSize: 15 },
  where: { gap: 4 },
  whereRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  whereText: { flex: 1, gap: 2 },
  icon: { width: 42, height: 30 },
  change: { fontSize: 14, textDecorationLine: "underline" },
  barcode: { flexDirection: "row", justifyContent: "center", marginTop: 6, direction: "ltr" },
});

