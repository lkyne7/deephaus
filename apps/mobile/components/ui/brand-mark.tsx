import { useEffect, useMemo } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import Svg, { Path, Rect } from "react-native-svg";
import { useTheme } from "@/lib/theme-context";

/** How the mark moves. `intro` deals the cards in once; `working` loops while something loads. */
export type BrandMotion = "none" | "intro" | "working";

type Props = {
  /** Mark size in px; everything inside scales proportionally. */
  size?: number;
  motion?: BrandMotion;
  /** Fan the cards out, e.g. while the mark's button is pressed. */
  fanned?: boolean;
  style?: StyleProp<ViewStyle>;
};

// The three cards of the Dekki logo, matching the web `BrandMark` (viewBox 28 × 28).
const VIEW_BOX = "-0.5 0 28 28";
const BACK_CARD =
  "M1.495 8.777C1.253 6.763 2.679 4.934 4.691 4.677L14.241 3.459C16.221 3.206 18.049 4.57 18.372 6.54L20.807 21.399C21.138 23.415 19.771 25.313 17.753 25.638L8.738 27.089C6.041 27.522 3.52 25.622 3.194 22.91L1.495 8.777Z";
const MIDDLE_CARD =
  "M4.259 6.375C4.051 4.343 5.53 2.529 7.563 2.324L18.744 1.199C20.64 1.008 22.374 2.289 22.749 4.159L25.871 19.716C26.305 21.882 24.757 23.94 22.556 24.123L10.135 25.156C7.961 25.336 6.039 23.741 5.817 21.571L4.259 6.375Z";

// Every card turns around the base of the stack (17, 25 in logo units).
const PIVOT = { x: 17.5, y: 25 };
// The line is centred on the front card (the source logo had it half a unit right).
const BAR = { x: 12.2, y: 16.84, w: 10, h: 1.98 };

const EASE = Easing.bezier(0.4, 0, 0.2, 1);
const EASE_OUT = Easing.bezier(0.16, 1, 0.3, 1);
const CYCLE = 1600;

/**
 * Dekki brand mark: three stacked flashcards, mirroring the web `BrandMark`.
 *
 * The middle card, outline and line use `fgPrimary`, the front card fills with
 * `bgSurface`, and the back card is `fgPrimary` at low opacity, so it reads as
 * the black-on-white logo in light mode and inverts in dark mode.
 *
 * Each card is its own layer so Reanimated can turn it on the UI thread:
 * - `motion="intro"`: the cards are dealt in back to front, then the line is written.
 * - `motion="working"`: the line is written in, then the stack riffles; loops.
 * - `fanned`: the back cards fan out and the front card lifts (used on press).
 * All motion is skipped when the system asks for reduced motion.
 */
export function BrandMark({ size = 64, motion = "none", fanned = false, style }: Props) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const animateIntro = motion === "intro" && !reduced;

  const dealBack = useSharedValue(animateIntro ? 0 : 1);
  const dealMid = useSharedValue(animateIntro ? 0 : 1);
  const dealFront = useSharedValue(animateIntro ? 0 : 1);
  const write = useSharedValue(animateIntro ? 0 : 1);
  const fanBack = useSharedValue(0);
  const fanMid = useSharedValue(0);
  const fanFront = useSharedValue(0);

  useEffect(() => {
    if (reduced) return;
    if (motion === "intro") {
      const deal = (delay: number, duration = 480) =>
        withDelay(delay, withTiming(1, { duration, easing: EASE_OUT }));
      dealBack.value = deal(0);
      dealMid.value = deal(80);
      dealFront.value = deal(160, 500);
      write.value = deal(460, 320);
    }
    if (motion === "working") {
      // Same timeline as the web keyframes: line out and back in over the first
      // 42%, then each card fans and settles, staggered, before the loop restarts.
      write.value = withRepeat(
        withSequence(
          withTiming(0, { duration: CYCLE * 0.08, easing: EASE }),
          withTiming(1, { duration: CYCLE * 0.34, easing: EASE }),
          withDelay(CYCLE * 0.58, withTiming(1, { duration: 0 })),
        ),
        -1,
      );
      const riffle = (start: number, peak: number, end: number) =>
        withRepeat(
          withSequence(
            withDelay(CYCLE * start, withTiming(1, { duration: CYCLE * (peak - start), easing: EASE })),
            withTiming(0, { duration: CYCLE * (end - peak), easing: EASE }),
            withDelay(CYCLE * (1 - end), withTiming(0, { duration: 0 })),
          ),
          -1,
        );
      fanBack.value = riffle(0.46, 0.62, 0.82);
      fanMid.value = riffle(0.5, 0.66, 0.86);
      fanFront.value = riffle(0.54, 0.7, 0.9);
    }
    const values = [dealBack, dealMid, dealFront, write, fanBack, fanMid, fanFront];
    return () => {
      values.forEach((v) => cancelAnimation(v));
      values.forEach((v, i) => {
        v.value = i < 4 ? 1 : 0;
      });
    };
  }, [motion, reduced, dealBack, dealMid, dealFront, write, fanBack, fanMid, fanFront]);

  useEffect(() => {
    if (motion === "working") return;
    const to = fanned && !reduced ? 1 : 0;
    const timing = { duration: 220, easing: EASE_OUT };
    fanBack.value = withTiming(to, timing);
    fanMid.value = withTiming(to, timing);
    fanFront.value = withTiming(to, timing);
  }, [fanned, motion, reduced, fanBack, fanMid, fanFront]);

  const u = size / 28;
  const origin = useMemo(() => [(PIVOT.x) * u, PIVOT.y * u, 0] as [number, number, number], [u]);

  const backStyle = useCardStyle(dealBack, fanBack, u, { rotate: 18, dx: 3, dy: 1 }, { rotate: -8, dx: -0.4 });
  const midStyle = useCardStyle(dealMid, fanMid, u, { rotate: 11, dx: 2, dy: 1 }, { rotate: -4, dx: 0 });
  const frontStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, dealFront.value * 3),
    transform: [
      { translateY: (1 - dealFront.value) * -4 * u - fanFront.value * 0.8 * u },
      { rotate: `${fanFront.value * 2.5}deg` },
      { scale: 0.9 + 0.1 * dealFront.value },
    ],
  }));
  const barStyle = useAnimatedStyle(() => ({
    opacity: 0.3 + 0.7 * write.value,
    transform: [{ scaleX: Math.max(0.001, write.value) }],
  }));

  const ink = colors.fgPrimary;
  const layer = { position: "absolute" as const, top: 0, left: 0, width: size, height: size };

  return (
    <View
      accessibilityRole="image"
      accessibilityLabel="Dekki"
      style={[{ width: size, height: size }, style]}
    >
      <Animated.View style={[layer, { transformOrigin: origin }, backStyle]}>
        <Svg width={size} height={size} viewBox={VIEW_BOX}>
          <Path d={BACK_CARD} fill={ink} fillOpacity={0.24} />
        </Svg>
      </Animated.View>
      <Animated.View style={[layer, { transformOrigin: origin }, midStyle]}>
        <Svg width={size} height={size} viewBox={VIEW_BOX}>
          <Path d={MIDDLE_CARD} fill={ink} />
        </Svg>
      </Animated.View>
      <Animated.View style={[layer, { transformOrigin: origin }, frontStyle]}>
        <Svg width={size} height={size} viewBox={VIEW_BOX}>
          <Rect x={8.7} y={1} width={17} height={21.78} rx={4} fill={colors.bgSurface} stroke={ink} strokeWidth={2} />
        </Svg>
        <Animated.View
          style={[layer, { transformOrigin: [(BAR.x + 0.5) * u, (BAR.y + BAR.h / 2) * u, 0] }, barStyle]}
        >
          <Svg width={size} height={size} viewBox={VIEW_BOX}>
            <Rect x={BAR.x} y={BAR.y} width={BAR.w} height={BAR.h} rx={BAR.h / 2} fill={ink} />
          </Svg>
        </Animated.View>
      </Animated.View>
    </View>
  );
}

/** A back card: dealt in from a steeper tilt, fanned further out on `fan`. */
function useCardStyle(
  deal: SharedValue<number>,
  fan: SharedValue<number>,
  u: number,
  from: { rotate: number; dx: number; dy: number },
  fanTo: { rotate: number; dx: number },
) {
  return useAnimatedStyle(() => {
    const rest = 1 - deal.value;
    return {
      // Opaque early in the move so the cards never show through each other.
      opacity: Math.min(1, deal.value * 3),
      transform: [
        { translateX: (rest * from.dx + fan.value * fanTo.dx) * u },
        { translateY: rest * from.dy * u },
        { rotate: `${rest * from.rotate + fan.value * fanTo.rotate}deg` },
      ],
    };
  });
}

// "Dekki" in Quicksand 700 as outlines (same path as web `BrandName`): a 55-unit
// stroke so the letters match the card outline, and a circular i dot. Font
// units, baseline at 0; the view box includes the stroke.
const WORDMARK_VIEW_BOX = "48 -767 2625 805";
const WORDMARK_ASPECT = 2625 / 805;
const WORDMARK_STROKE = 55;
const WORDMARK_PATH =
  "M375 -700Q447 -700 503 -673Q559 -646 597.5 -597.5Q636 -549 655.5 -485.5Q675 -422 675 -350Q675 -253 640 -173.5Q605 -94 538.5 -47Q472 0 375 0L136 0Q110 0 92.5 -17.5Q75 -35 75 -61L75 -639Q75 -665 92.5 -682.5Q110 -700 136 -700L375 -700ZM365 -115Q428 -115 468 -147.5Q508 -180 526.5 -233.5Q545 -287 545 -350Q545 -397 534.5 -439.5Q524 -482 502 -514.5Q480 -547 446 -566Q412 -585 365 -585L190 -585L200 -594L200 -104L194 -115L365 -115ZM1044 10Q959 10 896.5 -25.5Q834 -61 800.5 -122Q767 -183 767 -260Q767 -350 803.5 -413.5Q840 -477 899 -511Q958 -545 1024 -545Q1075 -545 1120.5 -524Q1166 -503 1201 -466.5Q1236 -430 1256.5 -382Q1277 -334 1277 -280Q1276 -256 1258 -241Q1240 -226 1216 -226L834 -226L804 -326L1171 -326L1149 -306L1149 -333Q1147 -362 1128.5 -385Q1110 -408 1082.5 -421.5Q1055 -435 1024 -435Q994 -435 968 -427Q942 -419 923 -400Q904 -381 893 -349Q882 -317 882 -268Q882 -214 904.5 -176.5Q927 -139 962.5 -119.5Q998 -100 1038 -100Q1075 -100 1097 -106Q1119 -112 1132.5 -120.5Q1146 -129 1157 -135Q1175 -144 1191 -144Q1213 -144 1227.5 -129Q1242 -114 1242 -94Q1242 -67 1214 -45Q1188 -23 1141 -6.5Q1094 10 1044 10ZM1456 0Q1430 0 1413 -17.5Q1396 -35 1396 -61L1396 -679Q1396 -705 1413 -722.5Q1430 -740 1456 -740Q1482 -740 1499 -722.5Q1516 -705 1516 -679L1516 -61Q1516 -35 1499 -17.5Q1482 0 1456 0ZM1774 -535Q1797 -535 1814 -516Q1831 -497 1831 -479Q1831 -455 1807 -434L1506 -157L1501 -295L1730 -516Q1749 -535 1774 -535ZM1789 -1Q1763 -1 1745 -21L1560 -217L1651 -301L1831 -105Q1850 -85 1850 -60Q1850 -34 1829.5 -17.5Q1809 -1 1789 -1ZM2024 0Q1998 0 1981 -17.5Q1964 -35 1964 -61L1964 -679Q1964 -705 1981 -722.5Q1998 -740 2024 -740Q2050 -740 2067 -722.5Q2084 -705 2084 -679L2084 -61Q2084 -35 2067 -17.5Q2050 0 2024 0ZM2342 -535Q2365 -535 2382 -516Q2399 -497 2399 -479Q2399 -455 2375 -434L2074 -157L2069 -295L2298 -516Q2317 -535 2342 -535ZM2357 -1Q2331 -1 2313 -21L2128 -217L2219 -301L2399 -105Q2418 -85 2418 -60Q2418 -34 2397.5 -17.5Q2377 -1 2357 -1ZM2640 -61Q2640 -35 2623 -17.5Q2606 0 2580 0Q2554 0 2537 -17.5Q2520 -35 2520 -61L2520 -474Q2520 -500 2537 -517.5Q2554 -535 2580 -535Q2606 -535 2623 -517.5Q2640 -500 2640 -474L2640 -61ZM2518 -666A62 62 0 1 0 2642 -666A62 62 0 1 0 2518 -666Z";

/** The "Dekki" logotype. `height` is the box height; its capitals fill 755/805 of it. */
export function BrandName({ height = 20, color }: { height?: number; color?: string }) {
  const { colors } = useTheme();
  const fill = color ?? colors.fgPrimary;
  return (
    <Svg
      width={height * WORDMARK_ASPECT}
      height={height}
      viewBox={WORDMARK_VIEW_BOX}
      accessibilityLabel="Dekki"
      style={{ overflow: "visible" }}
    >
      <Path d={WORDMARK_PATH} fill={fill} stroke={fill} strokeWidth={WORDMARK_STROKE} strokeLinejoin="round" />
    </Svg>
  );
}

// Lock-up proportions as fractions of the mark size, matching the web
// `BrandLockup`: capitals 72% of the front card's height, a 0.34 em gap from the
// card's outline to the D, and the two boxes centred on each other.
const NAME_HEIGHT = 0.652;
const NAME_GAP = 0.2464;

/** Full Dekki lock-up: card mark + logotype, in the logo's fixed proportions. */
export function BrandLockup({
  markSize = 28,
  motion,
  fanned,
  style,
}: {
  markSize?: number;
  motion?: BrandMotion;
  fanned?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", gap: markSize * NAME_GAP }, style]}>
      <BrandMark size={markSize} motion={motion} fanned={fanned} />
      <BrandName height={markSize * NAME_HEIGHT} />
    </View>
  );
}
