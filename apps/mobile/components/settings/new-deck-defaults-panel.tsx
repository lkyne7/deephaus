import type { NewDeckSettings } from "@deephaus/shared";
import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";

import { CardOptionsFields } from "@/components/create/card-options-sheet";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_CREATE_OPTIONS,
  createOptionsFromNewDeckSettings,
  newDeckSettingsFromOptions,
} from "@/lib/create-options";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/**
 * Settings → New deck defaults: the Create card options a new deck starts
 * with, on every device. Each change saves as it is made. Exam is not here:
 * it has its own row in Settings, and a deck can pick its own in Create.
 */
export function NewDeckDefaultsPanel({
  value,
  onChange,
  error,
}: {
  value: NewDeckSettings | null;
  onChange: (settings: NewDeckSettings | null) => void;
  error?: string | null;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const options = value ? createOptionsFromNewDeckSettings(value) : DEFAULT_CREATE_OPTIONS;
  return (
    <View style={styles.body}>
      <CardOptionsFields
        options={options}
        onChange={(next) => onChange(newDeckSettingsFromOptions(next, value))}
        footnote={
          value
            ? "Create starts with these on every device. You can still change them before you make cards."
            : "Not set yet: Create starts with your last choice on each device. Change anything here to set them."
        }
      />
      {error ? (
        <Text style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      {value ? (
        <Button
          variant="secondary"
          size="md"
          label="Use my last choice instead"
          onPress={() => onChange(null)}
          fullWidth
        />
      ) : null}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    body: { gap: 16 },
    error: { paddingLeft: 4, fontSize: 13, lineHeight: 18, color: colors.fgError },
  });
}
