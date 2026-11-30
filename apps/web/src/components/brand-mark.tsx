import type { CSSProperties } from "react";

/** How the mark moves. `intro` deals the cards in once; `working` loops while AI writes. */
export type BrandMotion = "none" | "intro" | "working";

interface BrandMarkProps {
  /** Pixel size for the rendered mark; the SVG is square. */
  size?: number;
  /** Shorthand for `motion="working"`, the loading loop. */
  animated?: boolean;
  motion?: BrandMotion;
  className?: string;
  style?: CSSProperties;
  /** Accessibility label; pass `null` to leave it presentational. */
  title?: string | null;
}

// The three cards of the Dekki logo, traced from its source SVG (27 × 28).
// The back and middle cards are drawn as tilted shapes so the mark matches
// the logo exactly; motion rotates them further around the stack's base.
const BACK_CARD =
  "M1.495 8.777C1.253 6.763 2.679 4.934 4.691 4.677L14.241 3.459C16.221 3.206 18.049 4.57 18.372 6.54L20.807 21.399C21.138 23.415 19.771 25.313 17.753 25.638L8.738 27.089C6.041 27.522 3.52 25.622 3.194 22.91L1.495 8.777Z";
const MIDDLE_CARD =
  "M4.259 6.375C4.051 4.343 5.53 2.529 7.563 2.324L18.744 1.199C20.64 1.008 22.374 2.289 22.749 4.159L25.871 19.716C26.305 21.882 24.757 23.94 22.556 24.123L10.135 25.156C7.961 25.336 6.039 23.741 5.817 21.571L4.259 6.375Z";

/**
 * Dekki brand mark: three stacked flashcards.
 *
 * The middle card, the outline and the line use `currentColor`; the front card
 * fills with `--bg-surface` and the back card is `currentColor` at low
 * opacity. So it reads as the black-on-white logo in light themes and inverts
 * cleanly in dark themes without swapping assets. The line is centred on the
 * front card (the source logo had it half a unit to the right).
 *
 * Motion (keyframes in `globals.css`, all off under reduced motion):
 * - hover: put `dk-mark-hover` on an ancestor link or heading and the back
 *   cards fan out while the front card lifts.
 * - `motion="intro"`: the cards are dealt in one after another, once.
 * - `motion="working"` (or `animated`): the front card's line is written in,
 *   then the stack riffles, on a loop while AI works.
 */
export function BrandMark({
  size = 28,
  animated = false,
  motion,
  className,
  style,
  title = "Dekki",
}: BrandMarkProps) {
  const mode: BrandMotion = motion ?? (animated ? "working" : "none");
  const svgClass = mode === "none" ? "dk-mark" : `dk-mark dk-mark--${mode}`;

  return (
    <span
      className={className}
      style={{ display: "inline-flex", color: "var(--fg-primary)", ...style }}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="-0.5 0 28 28"
        width={size}
        height={size}
        aria-hidden={title === null}
        role={title ? "img" : undefined}
        className={svgClass}
        style={{ display: "block", color: "inherit", overflow: "visible" }}
      >
        {title ? <title>{title}</title> : null}
        <path className="dk-card dk-card-back" d={BACK_CARD} fill="currentColor" fillOpacity={0.24} />
        <path className="dk-card dk-card-mid" d={MIDDLE_CARD} fill="currentColor" />
        <g className="dk-card dk-card-front">
          <rect
            x={8.7}
            y={1}
            width={17}
            height={21.78}
            rx={4}
            fill="var(--bg-surface)"
            stroke="currentColor"
            strokeWidth={2}
          />
          <rect className="dk-card-bar" x={12.2} y={16.84} width={10} height={1.98} rx={0.99} fill="currentColor" />
        </g>
      </svg>
    </span>
  );
}

// "Dekki" in Quicksand 700 (the DeepHaus wordmark face), as outlines so it
// never waits on a web font. Drawn with a 55-unit stroke (0.055 em) so the
// letters match the weight of the card outline, and the i's squircle dot is
// redrawn as a true circle. Font units, baseline at 0; the view box includes
// the stroke. Built from @expo-google-fonts/quicksand 700 with its kerning.
const WORDMARK_VIEW_BOX = "48 -767 2625 805";
const WORDMARK_ASPECT = 2625 / 805;
const WORDMARK_STROKE = 55;
const WORDMARK_PATH =
  "M375 -700Q447 -700 503 -673Q559 -646 597.5 -597.5Q636 -549 655.5 -485.5Q675 -422 675 -350Q675 -253 640 -173.5Q605 -94 538.5 -47Q472 0 375 0L136 0Q110 0 92.5 -17.5Q75 -35 75 -61L75 -639Q75 -665 92.5 -682.5Q110 -700 136 -700L375 -700ZM365 -115Q428 -115 468 -147.5Q508 -180 526.5 -233.5Q545 -287 545 -350Q545 -397 534.5 -439.5Q524 -482 502 -514.5Q480 -547 446 -566Q412 -585 365 -585L190 -585L200 -594L200 -104L194 -115L365 -115ZM1044 10Q959 10 896.5 -25.5Q834 -61 800.5 -122Q767 -183 767 -260Q767 -350 803.5 -413.5Q840 -477 899 -511Q958 -545 1024 -545Q1075 -545 1120.5 -524Q1166 -503 1201 -466.5Q1236 -430 1256.5 -382Q1277 -334 1277 -280Q1276 -256 1258 -241Q1240 -226 1216 -226L834 -226L804 -326L1171 -326L1149 -306L1149 -333Q1147 -362 1128.5 -385Q1110 -408 1082.5 -421.5Q1055 -435 1024 -435Q994 -435 968 -427Q942 -419 923 -400Q904 -381 893 -349Q882 -317 882 -268Q882 -214 904.5 -176.5Q927 -139 962.5 -119.5Q998 -100 1038 -100Q1075 -100 1097 -106Q1119 -112 1132.5 -120.5Q1146 -129 1157 -135Q1175 -144 1191 -144Q1213 -144 1227.5 -129Q1242 -114 1242 -94Q1242 -67 1214 -45Q1188 -23 1141 -6.5Q1094 10 1044 10ZM1456 0Q1430 0 1413 -17.5Q1396 -35 1396 -61L1396 -679Q1396 -705 1413 -722.5Q1430 -740 1456 -740Q1482 -740 1499 -722.5Q1516 -705 1516 -679L1516 -61Q1516 -35 1499 -17.5Q1482 0 1456 0ZM1774 -535Q1797 -535 1814 -516Q1831 -497 1831 -479Q1831 -455 1807 -434L1506 -157L1501 -295L1730 -516Q1749 -535 1774 -535ZM1789 -1Q1763 -1 1745 -21L1560 -217L1651 -301L1831 -105Q1850 -85 1850 -60Q1850 -34 1829.5 -17.5Q1809 -1 1789 -1ZM2024 0Q1998 0 1981 -17.5Q1964 -35 1964 -61L1964 -679Q1964 -705 1981 -722.5Q1998 -740 2024 -740Q2050 -740 2067 -722.5Q2084 -705 2084 -679L2084 -61Q2084 -35 2067 -17.5Q2050 0 2024 0ZM2342 -535Q2365 -535 2382 -516Q2399 -497 2399 -479Q2399 -455 2375 -434L2074 -157L2069 -295L2298 -516Q2317 -535 2342 -535ZM2357 -1Q2331 -1 2313 -21L2128 -217L2219 -301L2399 -105Q2418 -85 2418 -60Q2418 -34 2397.5 -17.5Q2377 -1 2357 -1ZM2640 -61Q2640 -35 2623 -17.5Q2606 0 2580 0Q2554 0 2537 -17.5Q2520 -35 2520 -61L2520 -474Q2520 -500 2537 -517.5Q2554 -535 2580 -535Q2606 -535 2623 -517.5Q2640 -500 2640 -474L2640 -61ZM2518 -666A62 62 0 1 0 2642 -666A62 62 0 1 0 2518 -666Z";

interface BrandNameProps {
  /** Pixel height of the logotype box. Leave unset to size it from the font size (0.805em). */
  height?: number;
  className?: string;
  style?: CSSProperties;
  title?: string | null;
}

/** The "Dekki" logotype, coloured by `currentColor`. Its capitals fill 755/805 of its height. */
export function BrandName({ height, className, style, title = "Dekki" }: BrandNameProps) {
  const size: CSSProperties =
    height === undefined
      ? { height: "0.805em", width: `${(0.805 * WORDMARK_ASPECT).toFixed(3)}em` }
      : { height, width: height * WORDMARK_ASPECT };
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={WORDMARK_VIEW_BOX}
      className={className}
      style={{ display: "block", flex: "none", overflow: "visible", ...size, ...style }}
      role={title ? "img" : undefined}
      aria-label={title ?? undefined}
      aria-hidden={title === null ? true : undefined}
    >
      <path
        d={WORDMARK_PATH}
        fill="currentColor"
        stroke="currentColor"
        strokeWidth={WORDMARK_STROKE}
        strokeLinejoin="round"
      />
    </svg>
  );
}

// Lock-up proportions, as fractions of the mark size (picked on the logo
// canvas, 2026-11-29): the D's capitals are 72% of the front card's height,
// the gap from the card's outline to the D is 0.34 of the type size, and the
// mark and logotype boxes are centred on each other.
const NAME_HEIGHT = 0.652;
const NAME_GAP = 0.2464;

interface BrandLockupProps {
  /** Pixel size of the mark; the logotype and gap scale with it. */
  markSize?: number;
  motion?: BrandMotion;
  className?: string;
  style?: CSSProperties;
  /** Accessible name for the whole lock-up; pass `null` when the parent names it. */
  title?: string | null;
}

/** Full Dekki lock-up: card mark + logotype, in the logo's fixed proportions. */
export function BrandLockup({ markSize = 28, motion, className, style, title = "Dekki" }: BrandLockupProps) {
  return (
    <span
      className={className}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: Math.round(markSize * NAME_GAP * 10) / 10,
        color: "var(--fg-primary)",
        flex: "none",
        ...style,
      }}
    >
      <BrandMark size={markSize} motion={motion} title={null} />
      <BrandName height={Math.round(markSize * NAME_HEIGHT * 10) / 10} title={title} />
    </span>
  );
}
