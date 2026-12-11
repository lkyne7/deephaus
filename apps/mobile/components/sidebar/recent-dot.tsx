import type { RecentState } from "@deephaus/shared";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { radius } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/**
 * The dot at the end of a Recents row, as on the web: pulsing while the deck is
 * being worked on, solid once it finished and hasn't been looked at, red when it
 * failed. It sits under the middle of the heading's + button.
 */
export function RecentDot({ state, animate }: { state: NonNullable<RecentState>; animate: boolean }) {
  const { colors } = useTheme();
  const reduceMotion = useReducedMotion();
  const pulse = useSharedValue(1);
  const pulsing = state === "running" && animate && !reduceMotion;

  useEffect(() => {
    if (!pulsing) return;
    pulse.value = withRepeat(
      withTiming(0.35, { duration: 700, easing: Easing.inOut(Easing.ease) }),
      -1,
      true,
    );
    return () => {
      cancelAnimation(pulse);
      pulse.value = 1;
    };
  }, [pulse, pulsing]);

  const pulseStyle = useAnimatedStyle(() => ({ opacity: pulse.value }));
  const color = state === "failed" ? colors.fgError : colors.accent;

  return (
    <View style={styles.slot}>
      <Animated.View style={[styles.dot, { backgroundColor: color }, pulseStyle]} />
    </View>
  );
}

const styles = StyleSheet.create({
  slot: { width: 20, alignItems: "center" },
  dot: { width: 8, height: 8, borderRadius: radius.pill },
});
