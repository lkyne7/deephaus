import {
  CARD_REGION_OPTIONS,
  TARGET_EXAM_OPTIONS,
  cardRegionOption,
  targetExamOption,
} from "@deephaus/shared";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { NewDeckDefaultsPanel } from "@/components/settings/new-deck-defaults-panel";
import {
  GENERATION_PREFERENCES_FOOTNOTE,
  useGenerationPreferences,
} from "@/components/settings/use-generation-preferences";
import { Icon } from "@/components/ui/icon";
import { NativeMenu } from "@/components/ui/native-menu";
import { NativeSheet } from "@/components/ui/native-sheet";
import { newDeckDefaultsSummary } from "@/lib/create-options";
import { haptics } from "@/lib/haptics";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/**
 * Exam, Region and New deck defaults for the Android settings screen (iOS
 * draws them as native Form rows). They live on the server, so until they
 * have loaded (or offline) a line says so instead.
 */
export function GenerationPreferencesRows() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { preferences, error, setTargetExam, setRegion, setNewDeckSettings } =
    useGenerationPreferences();
  const [defaultsOpen, setDefaultsOpen] = useState(false);
  if (!preferences) {
    return <Text style={styles.hint}>Connect to the internet to change your exam, region and new deck defaults.</Text>;
  }

  return (
    <View style={styles.group}>
      <NativeMenu
        label="Exam"
        fill
        entries={[
          {
            items: [
              {
                label: "None",
                selected: preferences.targetExam == null,
                onPress: () => void setTargetExam(null),
              },
              ...TARGET_EXAM_OPTIONS.map((option) => ({
                label: option.label,
                selected: preferences.targetExam === option.value,
                onPress: () => {
                  haptics.selection();
                  void setTargetExam(option.value);
                },
              })),
            ],
          },
        ]}
      >
        <Row
          styles={styles}
          colors={colors}
          title="Exam"
          value={targetExamOption(preferences.targetExam)?.label ?? "None"}
        />
      </NativeMenu>
      <NativeMenu
        label="Region"
        fill
        entries={[
          {
            items: [
              {
                label: "Same as source",
                selected: preferences.region == null,
                onPress: () => void setRegion(null),
              },
              ...CARD_REGION_OPTIONS.map((option) => ({
                label: option.label,
                selected: preferences.region === option.value,
                onPress: () => {
                  haptics.selection();
                  void setRegion(option.value);
                },
              })),
            ],
          },
        ]}
      >
        <Row
          styles={styles}
          colors={colors}
          title="Region"
          value={cardRegionOption(preferences.region)?.label ?? "Same as source"}
          divider
        />
      </NativeMenu>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="New deck defaults"
        onPress={() => setDefaultsOpen(true)}
        style={({ pressed }) => pressed && styles.pressed}
      >
        <Row
          styles={styles}
          colors={colors}
          title="New deck defaults"
          value={newDeckDefaultsSummary(preferences.newDeckSettings)}
          divider
        />
      </Pressable>
      <Text style={styles.hint}>{GENERATION_PREFERENCES_FOOTNOTE}</Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <NativeSheet
        visible={defaultsOpen}
        onClose={() => setDefaultsOpen(false)}
        title="New deck defaults"
        detents={["large"]}
      >
        <ScrollView contentContainerStyle={styles.sheetBody}>
          <NewDeckDefaultsPanel
            value={preferences.newDeckSettings}
            onChange={(next) => void setNewDeckSettings(next)}
            error={error}
          />
        </ScrollView>
      </NativeSheet>
    </View>
  );
}

function Row({
  styles,
  colors,
  title,
  value,
  divider,
}: {
  styles: ReturnType<typeof createStyles>;
  colors: ThemeColors;
  title: string;
  value: string;
  divider?: boolean;
}) {
  return (
    <View style={[styles.row, divider && styles.divider]}>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.value} numberOfLines={1}>
        {value}
      </Text>
      <Icon name="arrowRightSmall" size={16} color={colors.fgTertiary} />
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    group: { gap: 6 },
    row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52 },
    divider: { borderTopWidth: 1, borderTopColor: colors.line },
    title: { flex: 1, fontSize: 16, lineHeight: 22, color: colors.fgPrimary },
    value: { flexShrink: 1, fontSize: 15, lineHeight: 20, color: colors.fgTertiary },
    hint: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary, marginTop: 2 },
    error: { fontSize: 13, lineHeight: 18, color: colors.fgError },
    pressed: { opacity: 0.6 },
    sheetBody: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 },
  });
}
