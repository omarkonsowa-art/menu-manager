import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { fetchDelivery, type PublicBranch } from "./api";
import { useI18n } from "./i18n";
import { useReady, type SavedAddress } from "./store";
import { colors } from "./theme";
import { Sheet } from "./sheet";
import { Body, Strong } from "./ui";
import { addressText } from "./where";

/**
 * Change where the order goes without leaving the order page (Omar, 16 Dec): a sheet like the
 * payment one. Delivery lists the saved addresses (and a way to add one); pickup lists the branches.
 * Picking one that another branch serves opens that branch's menu with the same order on it.
 */
export function WhereSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const store = useReady();
  const { t, lang } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Addresses saved before "New address" was tapped: a new one picked up on the way back is chosen. */
  const before = useRef<Set<string> | null>(null);

  // The shared sheet fades its shade in and slides up (src/sheet.tsx).
  useEffect(() => {
    if (open) setProblem(null);
  }, [open]);

  const mode = store?.mode;
  const channel = mode?.channel ?? "pickup";
  const current = mode?.channel === "delivery" ? mode.addressId : (mode?.branchId ?? store?.ready.branch.id);

  const moveTo = useCallback(
    (branch: PublicBranch, next: NonNullable<typeof mode>) => {
      if (!store) return;
      store.setMode(next);
      if (branch.id !== store.ready.branch.id) {
        // Same order, other branch: the menu there is fitted to it when it loads.
        store.queueReorder(store.lines);
        void store.openMenu(branch);
      }
      onClose();
    },
    [store, onClose],
  );

  const pickAddress = useCallback(
    async (a: SavedAddress) => {
      if (!store) return;
      const branches = store.brand?.branches ?? [];
      setProblem(null);
      if (a.lat == null || a.lng == null) return moveTo(store.ready.branch, { channel: "delivery", addressId: a.id, branchId: store.ready.branch.id });
      setBusy(a.id);
      const m = await fetchDelivery({ lat: a.lat, lng: a.lng }).catch(() => null);
      setBusy(null);
      if (m && !m.deliverable) return setProblem(t.notDeliverable);
      const branch = (m?.branchId && branches.find((b) => b.id === m.branchId)) || store.ready.branch;
      moveTo(branch, { channel: "delivery", addressId: a.id, branchId: branch.id });
    },
    [store, moveTo, t],
  );

  // Back from "New address": choose the address that was just saved.
  useFocusEffect(
    useCallback(() => {
      const seen = before.current;
      if (!seen || !store) return;
      before.current = null;
      const added = store.addresses.find((a) => !seen.has(a.id));
      if (added) void pickAddress(added);
    }, [store, pickAddress]),
  );

  if (!store) return null;
  const branches = store.brand?.branches ?? [];
  const rows =
    channel === "delivery"
      ? store.addresses.map((a) => ({ id: a.id, name: a.label, sub: addressText(a, { building: t.building, floor: t.floor, flat: t.flat }), pick: () => void pickAddress(a) }))
      : branches.map((b) => ({ id: b.id, name: b.name[lang] || b.name.en, sub: b.hours[lang] ?? null, pick: () => moveTo(b, { channel: "pickup", branchId: b.id }) }));

  return (
    <Sheet visible={open} onClose={onClose} title={channel === "delivery" ? t.deliverWhere : t.whichBranch}>
        <ScrollView>
          {rows.map((r) => {
            const on = r.id === current;
            return (
              <Pressable key={r.id} accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={r.pick} disabled={!!busy} style={styles.option}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Strong>{r.name}</Strong>
                  {r.sub ? <Body style={styles.muted} numberOfLines={2}>{r.sub}</Body> : null}
                </View>
                {busy === r.id ? <ActivityIndicator color={colors.forest} /> : <View style={[styles.radio, on && styles.radioOn]}>{on && <View style={styles.radioDot} />}</View>}
              </Pressable>
            );
          })}
          {channel === "delivery" && (
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                before.current = new Set(store.addresses.map((a) => a.id));
                onClose();
                router.push("/address");
              }}
              style={styles.option}
            >
              <Strong style={styles.add}>{t.newAddress}</Strong>
            </Pressable>
          )}
        </ScrollView>
        {problem && <Body style={styles.warn}>{problem}</Body>}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  option: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.line },
  muted: { color: colors.muted, fontSize: 13 },
  add: { color: colors.forest },
  warn: { color: colors.tomato, fontSize: 14, marginTop: 8 },
  radio: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: colors.muted, alignItems: "center", justifyContent: "center" },
  radioOn: { borderColor: colors.forest },
  radioDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.forest },
});
