import type { FlagReason } from "@deephaus/api-client";
import { useMemo, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Button } from "@/components/ui/button";
import { NativeSheet } from "@/components/ui/native-sheet";
import { api } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

const REASONS: Array<{ value: FlagReason; label: string }> = [
  { value: "wrong", label: "Wrong" },
  { value: "unclear", label: "Unclear" },
  { value: "duplicate", label: "Duplicate" },
  { value: "outdated", label: "Outdated" },
  { value: "other", label: "Other" },
];

/** Flag the card being studied as a problem in its shared deck. */
export function FlagSheet({ cardId, visible, onClose }: { cardId: string; visible: boolean; onClose: () => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [reason, setReason] = useState<FlagReason>("wrong");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const send = async () => {
    setBusy(true);
    try {
      const result = await api.flagCard(cardId, reason, note.trim() || null);
      haptics.success();
      setNote("");
      onClose();
      Alert.alert(
        "Thanks, it's flagged",
        result.openFlags > 1
          ? `${result.openFlags} learners have flagged this card. The maintainers will take a look.`
          : "The maintainers will take a look. A fix they publish reaches your copy too.",
      );
    } catch (error) {
      Alert.alert("Couldn't flag the card", error instanceof Error ? error.message : "Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <NativeSheet visible={visible} onClose={onClose} title="What's wrong?" detents={["medium"]}>
      <View style={styles.body}>
        <View style={styles.chips} accessibilityRole="radiogroup">
          {REASONS.map((option) => {
            const on = reason === option.value;
            return (
              <Pressable
                key={option.value}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                onPress={() => {
                  haptics.selection();
                  setReason(option.value);
                }}
                style={[styles.chip, on && styles.chipOn]}
              >
                <Text style={[styles.chipText, on && styles.chipTextOn]}>{option.label}</Text>
              </Pressable>
            );
          })}
        </View>
        <TextInput
          style={styles.note}
          value={note}
          onChangeText={setNote}
          placeholder="What should it say? (optional)"
          placeholderTextColor={colors.fgPlaceholder}
          multiline
          maxLength={1000}
        />
        <Text style={styles.hint}>Maintainers see flags next to the card.</Text>
        <Button label="Send flag" variant="primary" size="lg" pill fullWidth loading={busy} disabled={busy} onPress={() => void send()} />
      </View>
    </NativeSheet>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    body: { gap: 14, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24 },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    chip: {
      height: 36,
      paddingHorizontal: 14,
      borderRadius: 18,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
      alignItems: "center",
      justifyContent: "center",
    },
    chipOn: { backgroundColor: colors.fgPrimary, borderColor: colors.fgPrimary },
    chipText: { fontSize: 15, color: colors.fgSecondary },
    chipTextOn: { color: colors.bgCanvas, fontWeight: "600" },
    note: {
      minHeight: 88,
      padding: 12,
      borderRadius: 12,
      backgroundColor: colors.bgSurface,
      fontSize: 16,
      lineHeight: 21,
      color: colors.fgPrimary,
      textAlignVertical: "top",
    },
    hint: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
  });
}
