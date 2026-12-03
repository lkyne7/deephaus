import { useEffect, useMemo, useState, type ReactNode } from "react";
import { StyleSheet, View, type DimensionValue, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { useTheme } from "@/lib/theme-context";
import { radius as radii } from "@/lib/theme";

/**
 * Loading placeholders, the phone's twin of the web's `.skeleton-bar`
 * (components/ui/overlays.css): a soft bar in the hover tint with a highlight
 * sweeping across it every 1.4 s. With Reduce Motion on the bar holds still.
 *
 * Use skeletons for page content that is on its way; keep a spinner for a
 * button or a small inline action, as on the web.
 */

const SWEEP_MS = 1400;

type SkeletonBarProps = {
  width?: DimensionValue;
  height?: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
};

export function SkeletonBar({ width = "100%", height = 12, radius = 6, style }: SkeletonBarProps) {
  const { colors } = useTheme();
  const reduceMotion = useReducedMotion();
  const [barWidth, setBarWidth] = useState(0);
  const progress = useSharedValue(0);

  useEffect(() => {
    if (reduceMotion || barWidth === 0) return;
    progress.value = 0;
    progress.value = withRepeat(
      withTiming(1, { duration: SWEEP_MS, easing: Easing.inOut(Easing.ease) }),
      -1,
      false,
    );
    return () => cancelAnimation(progress);
  }, [barWidth, progress, reduceMotion]);

  const sweepStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (progress.value * 2 - 1) * barWidth }],
  }));

  // Hover over hover lands close to the web's `--active` stop in both themes.
  const band = useMemo<ViewStyle>(
    () => ({
      experimental_backgroundImage: `linear-gradient(90deg, rgba(0,0,0,0) 0%, ${colors.bgHover} 50%, rgba(0,0,0,0) 100%)`,
    }),
    [colors.bgHover],
  );

  return (
    <View
      onLayout={(event) => setBarWidth(Math.round(event.nativeEvent.layout.width))}
      style={[
        styles.bar,
        { width, height, borderRadius: radius, backgroundColor: colors.bgHover },
        style,
      ]}
    >
      {reduceMotion || barWidth === 0 ? null : (
        <Animated.View style={[StyleSheet.absoluteFill, band, sweepStyle]} />
      )}
    </View>
  );
}

/**
 * A bar standing in for one line of text: it takes the line's full height, so
 * the layout doesn't jump when the words arrive, with the bar about cap height.
 */
export function SkeletonLine({
  width = "100%",
  fontSize = 15,
  lineHeight = 20,
  style,
}: {
  width?: DimensionValue;
  fontSize?: number;
  lineHeight?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const height = Math.round(fontSize * 0.72);
  return (
    <View style={[{ height: lineHeight, justifyContent: "center" }, style]}>
      <SkeletonBar width={width} height={height} radius={Math.min(6, height / 2)} />
    </View>
  );
}

/** A round placeholder, for avatars, icons and the study button. */
export function SkeletonCircle({ size, style }: { size: number; style?: StyleProp<ViewStyle> }) {
  return <SkeletonBar width={size} height={size} radius={size / 2} style={style} />;
}

/**
 * Wraps a placeholder layout: VoiceOver reads it once as "Loading" instead of
 * landing on every bar. Pass `label={null}` when a status line nearby already
 * says what is happening, and the bars are hidden from VoiceOver altogether.
 */
export function SkeletonGroup({
  label = "Loading",
  children,
  style,
}: {
  label?: string | null;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  if (label === null) {
    return (
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={style}>
        {children}
      </View>
    );
  }
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
      style={style}
    >
      {children}
    </View>
  );
}

/** The bordered surface most phone rows and cards sit on. */
export function SkeletonSurface({
  children,
  style,
  hairline = false,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  hairline?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        {
          backgroundColor: colors.bgSurface,
          borderColor: colors.line,
          borderWidth: hairline ? StyleSheet.hairlineWidth : 1,
          borderRadius: radii.xl3,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { overflow: "hidden" },
});
