import { Switch, View } from "react-native";
import { colors } from "./theme";

/** The platform switch in Mabroom colours. Kept left-to-right: on the web it breaks apart in RTL. */
export function Toggle({ label, value, disabled, onChange }: { label: string; value: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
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
