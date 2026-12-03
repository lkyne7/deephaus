import { useEffect, useState } from "react";
import { StyleSheet, Text, View, type StyleProp, type TextStyle } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { useTheme } from "@/lib/theme-context";

/**
 * A one-line status while AI works ("Writing hints…", "Thinking…"): muted
 * text with a brighter band passing over it every 2.2 s, the phone's twin of
 * the web's `.dh-shimmer-text`. Two bands, a wide faint one around a narrow
 * full one, give the highlight soft edges without a text mask. With Reduce
 * Motion on it is plain muted text.
 */

const SWEEP_MS = 2200;

export function ShimmerText({ children, style }: { children: string; style?: StyleProp<TextStyle> }) {
  const { colors } = useTheme();
  const reduceMotion = useReducedMotion();
  const [width, setWidth] = useState(0);
  const progress = useSharedValue(0);

  useEffect(() => {
    if (reduceMotion || width === 0) return;
    progress.value = 0;
    progress.value = withRepeat(withTiming(1, { duration: SWEEP_MS, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(progress);
  }, [progress, reduceMotion, width]);

  const base = [style, { color: colors.fgTertiary }];
  const peak = [style, { color: colors.fgPrimary, width }];

  return (
    <View accessible accessibilityLabel={children} accessibilityRole="text">
      <Text
        style={base}
        numberOfLines={1}
        onLayout={(event) => setWidth(Math.ceil(event.nativeEvent.layout.width))}
      >
        {children}
      </Text>
      {reduceMotion || width === 0 ? null : (
        <View
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Band width={width} fraction={0.5} opacity={0.45} progress={progress} textStyle={peak}>
            {children}
          </Band>
          <Band width={width} fraction={0.22} opacity={1} progress={progress} textStyle={peak}>
            {children}
          </Band>
        </View>
      )}
    </View>
  );
}

/** A window that slides across the text and shows the bright copy inside it. */
function Band({
  width,
  fraction,
  opacity,
  progress,
  textStyle,
  children,
}: {
  width: number;
  fraction: number;
  opacity: number;
  progress: SharedValue<number>;
  textStyle: StyleProp<TextStyle>;
  children: string;
}) {
  const band = width * fraction;
  const windowStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -band + progress.value * (width + band) }],
  }));
  // The copy moves the other way, so it stays lined up with the text below.
  const copyStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: band - progress.value * (width + band) }],
  }));
  return (
    <Animated.View style={[styles.window, { width: band, opacity }, windowStyle]}>
      <Animated.Text style={[textStyle, copyStyle]} numberOfLines={1}>
        {children}
      </Animated.Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  window: { position: "absolute", top: 0, bottom: 0, left: 0, overflow: "hidden" },
});
