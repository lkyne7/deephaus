import { useMemo } from "react";
import { StyleSheet, Switch, Text, View } from "react-native";

import {
  ADAPTIVE_GENERATION_FOOTNOTE,
  useAdaptiveGeneration,
} from "@/components/settings/use-adaptive-generation";
import { haptics } from "@/lib/haptics";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/**
 * The adaptive generation switch for the Android settings screen (iOS draws
 * it as a native Form row). The setting lives on the server, so until it has
 * loaded (or offline) the row says so instead of showing a switch.
 */
export function AdaptiveGenerationRow() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { enabled, saving, error, setAdaptiveGeneration } = useAdaptiveGeneration();
  if (enabled === null) {
    return <Text style={styles.hint}>Connect to the internet to change how cards are generated.</Text>;
  }

  return (
    <View style={styles.group}>
      <View style={styles.row}>
        <View style={styles.copy}>
          <Text style={styles.title}>Learn how I like my cards</Text>
          <Text style={styles.hint}>{ADAPTIVE_GENERATION_FOOTNOTE}</Text>
        </View>
        <Switch
          value={enabled}
          disabled={saving}
          onValueChange={(next) => {
            haptics.selection();
            void setAdaptiveGeneration(next);
          }}
          trackColor={{ true: colors.accent }}
        />
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    group: { gap: 6 },
    row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52 },
    copy: { flex: 1, minWidth: 0 },
    title: { fontSize: 16, lineHeight: 22, color: colors.fgPrimary },
    hint: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary, marginTop: 2 },
    error: { fontSize: 13, lineHeight: 18, color: colors.fgError },
  });
}
