import { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { FIRST_CARD_COACH } from "@/lib/onboarding";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/**
 * The first session's one-time note over the grades, on the first answer
 * shown: how to grade honestly, and the swipe. It goes on the first grade
 * too, so it never sits over a second card.
 */
export function FirstCardCoach({ onClose }: { onClose: () => void }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.bubble} accessibilityRole="alert">
      <Text style={styles.text}>{FIRST_CARD_COACH}</Text>
      <Pressable accessibilityRole="button" hitSlop={8} onPress={onClose} style={styles.button}>
        <Text style={styles.buttonText}>Got it</Text>
      </Pressable>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    bubble: {
      backgroundColor: colors.actionPrimaryBg,
      borderRadius: 16,
      paddingHorizontal: 14,
      paddingVertical: 12,
      gap: 8,
    },
    text: { fontSize: 15, lineHeight: 21, color: colors.actionPrimaryFg },
    button: { alignSelf: "flex-end" },
    buttonText: { fontSize: 15, fontWeight: "600", color: colors.actionPrimaryFg },
  });
}
