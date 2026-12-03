import { useDrawerProgress } from "expo-router/drawer";
import { useEffect, type ReactNode } from "react";
import { StyleSheet } from "react-native";
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { screenCornerRadius } from "@/lib/screen-corner-radius";
import { useTheme } from "@/lib/theme-context";
import { PAGE_FADE } from "./sidebar-motion";

type Navigation = {
  addListener: (event: "focus", callback: () => void) => () => void;
  isFocused: () => boolean;
};

// The section on screen before the latest focus. A section that regains focus
// because a sheet or session above it closed is the same one, and stays still.
let currentSection: string | null = null;
// Set for one switch that animates itself (Home handing a message to Create,
// where the composer stays put and only the page above it changes).
let skipNextFade = false;

/** The next area switch appears at once, without the page fade. */
export function skipNextSectionFade() {
  skipNextFade = true;
}

// UIKit's deceleration curve, so the fade settles like a native transition.
const EASE = Easing.bezier(0.2, 0.9, 0.3, 1);
const DURATION = 280;

// The page takes the screen's corner curve as soon as it leaves the edge
// (invisible at rest, since it matches the display), and its content fades
// toward the surface as it opens. No shadow, as in Claude and ChatGPT: the
// sidebar panel hides one along the straight edge, so it would only show past
// the panel in the curved corners as a darker patch.
const OPEN_RADIUS = screenCornerRadius();

/**
 * Wraps each sidebar area. Choosing a new area from the sidebar fades it in
 * as the sidebar closes, and opening the sidebar slides the page off,
 * rounded like the screen and fading, to uncover the sidebar beneath (see
 * sidebar-motion). Runs on the UI thread.
 *
 * Opacity and radius only, never a transform: each area hosts a
 * native navigation bar and scroll views whose top insets UIKit reads from the
 * safe area. A scene moved by a transform while it lays out gets a smaller
 * top inset, and UIKit doesn't measure it again when the transform ends, so
 * the bar and the content would stay tucked under the status bar. (The
 * drawer's own sideways slide doesn't change the top inset.)
 */
export function SectionScene({
  name,
  navigation,
  children,
}: {
  name: string;
  navigation: Navigation;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const drawer = useDrawerProgress();
  const fade = useSharedValue(1);

  useEffect(() => {
    // The area open at launch was focused before this listener existed.
    if (currentSection == null && navigation.isFocused()) currentSection = name;
    return navigation.addListener("focus", () => {
      const previous = currentSection;
      currentSection = name;
      // The same area regaining focus (a sheet or session closed) stays still.
      if (previous == null || previous === name) return;
      if (skipNextFade) {
        skipNextFade = false;
        return;
      }
      fade.value = 0;
      fade.value = withTiming(1, { duration: DURATION, easing: EASE });
    });
  }, [name, navigation, fade]);

  // Full radius within the first few points of travel, as in Claude and ChatGPT.
  const card = useAnimatedStyle(() => ({
    borderRadius: interpolate(drawer.value, [0, 0.02], [0, OPEN_RADIUS], "clamp"),
  }));
  const clip = useAnimatedStyle(() => ({
    borderRadius: interpolate(drawer.value, [0, 0.02], [0, OPEN_RADIUS], "clamp"),
  }));
  const content = useAnimatedStyle(() => ({ opacity: fade.value }));
  const wash = useAnimatedStyle(() => ({
    opacity: interpolate(drawer.value, [0, 1], [0, PAGE_FADE]),
  }));
  // Claude's page carries a one-pixel light outline the whole way across,
  // at the same strength from first movement to fully open (measured ~14%
  // white on dark). At rest it would trace the screen's own edge, so it
  // switches on with the corner radius.
  const outline = useAnimatedStyle(() => ({
    borderRadius: interpolate(drawer.value, [0, 0.02], [0, OPEN_RADIUS], "clamp"),
    opacity: interpolate(drawer.value, [0, 0.02], [0, 1], "clamp"),
  }));

  return (
    <Animated.View style={[styles.card, { backgroundColor: colors.bgCanvas }, card]}>
      <Animated.View style={[styles.clip, clip]}>
        <Animated.View style={[styles.fill, content]}>{children}</Animated.View>
        <Animated.View
          pointerEvents="none"
          style={[styles.wash, { backgroundColor: colors.bgRail }, wash]}
        />
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        style={[styles.outline, { borderColor: colors.borderSecondary }, outline]}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: {
    flex: 1,
    borderCurve: "continuous",
  },
  clip: { flex: 1, overflow: "hidden", borderCurve: "continuous" },
  fill: { flex: 1 },
  wash: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  // Above the wash, so it stays at full strength as the page fades.
  outline: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderWidth: StyleSheet.hairlineWidth,
    borderCurve: "continuous",
  },
});
