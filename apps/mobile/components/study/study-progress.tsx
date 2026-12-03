import { useEffect, useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/** The web study bar's --motion-slow / --motion-ease. */
const DURATION = 220;
const EASE = Easing.bezier(0.4, 0, 0.2, 1);

/**
 * Where a study session stands, like the web review page's header: a rounded
 * bar on a soft track that grows as cards are answered, with "12 of 40" beside it.
 */
export function StudyProgress({ value, label }: { value: number; label?: string }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const reduceMotion = useReducedMotion();
  const clamped = Math.max(0, Math.min(1, value));
  const fill = useSharedValue(clamped);

  useEffect(() => {
    fill.value = reduceMotion ? clamped : withTiming(clamped, { duration: DURATION, easing: EASE });
  }, [clamped, fill, reduceMotion]);

  const fillStyle = useAnimatedStyle(() => ({ width: `${fill.value * 100}%` }));

  return (
    <View style={styles.row}>
      <View
        style={styles.track}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel="Session progress"
        accessibilityValue={{ min: 0, max: 100, now: Math.round(clamped * 100), text: label }}
      >
        <Animated.View style={[styles.fill, fillStyle]} />
      </View>
      {label ? (
        <Text style={styles.label} numberOfLines={1} importantForAccessibility="no" accessibilityElementsHidden>
          {label}
        </Text>
      ) : null}
    </View>
  );
}

/** "3 of 40": the card on screen, counted across everything left today. */
export function studyPositionLabel(done: number, remaining: number): string {
  const total = Math.max(1, done + remaining);
  return `${Math.min(done + 1, total)} of ${total}`;
}

const HEIGHT = 6;

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: 16,
      paddingTop: 4,
      paddingBottom: 8,
    },
    track: {
      flex: 1,
      height: HEIGHT,
      borderRadius: HEIGHT / 2,
      overflow: "hidden",
      backgroundColor: colors.bgActive,
    },
    fill: {
      height: HEIGHT,
      borderRadius: HEIGHT / 2,
      backgroundColor: colors.accent,
    },
    label: {
      minWidth: 44,
      fontSize: 12,
      lineHeight: 16,
      color: colors.fgQuaternary,
      textAlign: "right",
      fontVariant: ["tabular-nums", "lining-nums"],
    },
  });
}
