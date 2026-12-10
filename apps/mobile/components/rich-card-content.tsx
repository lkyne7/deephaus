import { CardAudioPlayer } from "@/components/card-audio-player";
import { ManagedCardImage } from "@/components/managed-card-image";
import { useMemo } from "react";
import {
  StyleSheet,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import {
  cardMediaDisplayUrlSized,
  parseCardContent,
  type CardMediaDisplaySize,
} from "@deephaus/shared";
import { ClozeText } from "@/components/cloze-text";
import { countAskedClozes, formulaInClozeMode } from "@/lib/cloze-segments";
import { BlockMath } from "@/components/math-formula";
import { splitMathBlocks } from "@/lib/math-svg";
import { cardFontStyle, useCardFont } from "@/lib/study/card-font";
import { useTheme } from "@/lib/theme-context";
import { radius } from "@/lib/theme";

type Props = {
  content: string | null | undefined;
  clozeMode?: "hidden" | "revealed" | "plain" | "list";
  activeClozeOrd?: number | null;
  /** One-by-one cards: asked blanks shown so far (see ClozeText). */
  clozeRevealed?: number;
  studyView?: boolean;
  /** Card faces share one size and colour; extras are secondary. */
  studyRole?: "face" | "extra";
  fontScale?: number;
  imageHeight?: number;
  /** Resize card-media via Supabase transforms; defaults from studyView / imageHeight. */
  mediaSize?: CardMediaDisplaySize;
  style?: StyleProp<ViewStyle>;
  /** Overrides the size derived from `studyView` / `fontScale`, e.g. to match an editor. */
  textStyle?: TextStyle;
  /** Ends each paragraph with an ellipsis after this many lines, for list rows. */
  numberOfLines?: number;
};

export function RichCardContent({
  content,
  clozeMode = "plain",
  activeClozeOrd,
  clozeRevealed,
  studyView,
  studyRole = "face",
  fontScale = 1,
  imageHeight = 180,
  mediaSize: mediaSizeProp,
  style,
  textStyle: textStyleOverride,
  numberOfLines,
}: Props) {
  const { colors } = useTheme();
  const cardFont = useCardFont();
  const mediaSize =
    mediaSizeProp ?? (studyView ? "study" : imageHeight <= 140 ? "browse" : "study");
  const segments = useMemo(() => parseCardContent(content ?? ""), [content]);
  const styles = useMemo(
    () =>
      StyleSheet.create({
        wrap: { gap: 10 },
        image: {
          width: "100%",
          height: imageHeight,
          borderRadius: radius.xl,
          backgroundColor: colors.gray100,
        },
      }),
    [colors, imageHeight],
  );

  if (!content || segments.length === 0) return null;

  const studyMetrics = {
    face: { fontSize: 27, lineHeight: 35, color: colors.fgPrimary },
    extra: { fontSize: 17, lineHeight: 25, color: colors.fgTertiary },
  }[studyRole];
  const baseFontSize = studyView ? studyMetrics.fontSize : 14;
  const baseLineHeight = studyView ? studyMetrics.lineHeight : 20;
  const textStyle = {
    ...(studyView ? cardFontStyle(cardFont) : null),
    fontSize: baseFontSize * fontScale,
    lineHeight: baseLineHeight * fontScale,
    color: studyView ? studyMetrics.color : colors.fgPrimary,
    ...(studyView ? { textAlign: "center" as const } : null),
    ...textStyleOverride,
  };

  const stepping = clozeMode === "hidden" && clozeRevealed != null && activeClozeOrd != null;
  // Asked blanks in the parts already drawn, so the count runs across the card.
  let stepOffset = 0;

  return (
    <View style={[styles.wrap, style]}>
      {segments.map((segment, index) =>
        segment.type === "text" ? (
          segment.value ? (
            <View key={`t-${index}`} style={styles.wrap}>
              {splitMathBlocks(segment.value).map((part, partIndex, parts) => {
                if (part.type === "math") {
                  return (
                    <BlockMath
                      key={`m-${partIndex}`}
                      // A deletion inside the formula is a `[...]` until it is answered.
                      formula={formulaInClozeMode(part.formula, {
                        mode: clozeMode,
                        activeClozeOrd,
                        studyView,
                        shownStep: stepping ? () => stepOffset++ < (clozeRevealed ?? 0) : undefined,
                      })}
                      fontSize={textStyle.fontSize}
                      color={textStyle.color}
                    />
                  );
                }
                // Blank lines around media and display formulas separate markdown
                // blocks; the wrapper's gap already spaces them.
                const value = part.value.replace(/^\s*\n/, "").replace(/\n\s*$/, "");
                if (!value.trim()) return null;
                const offset = stepOffset;
                if (stepping) stepOffset += countAskedClozes(value, activeClozeOrd);
                return (
                  <ClozeText
                    key={`c-${partIndex}`}
                    text={value}
                    mode={clozeMode}
                    activeClozeOrd={activeClozeOrd}
                    clozeRevealed={stepping ? clozeRevealed : undefined}
                    clozeStepOffset={offset}
                    studyView={studyView}
                    textStyle={textStyle}
                    numberOfLines={numberOfLines}
                  />
                );
              })}
            </View>
          ) : null
        ) : segment.type === "audio" ? (
          <CardAudioPlayer
            key={`a-${index}`}
            original={segment.src}
            title={segment.title}
            fontScale={fontScale}
          />
        ) : (
          <ManagedCardImage
            key={`i-${index}`}
            original={segment.src}
            fallback={cardMediaDisplayUrlSized(segment.src, mediaSize)}
            style={[
              styles.image,
              {
                width: `${segment.displayWidth}%`,
                alignSelf: "center",
                ...(segment.aspectRatio
                  ? { height: undefined, aspectRatio: segment.aspectRatio }
                  : {}),
              },
            ]}
            contentFit="contain"
            cachePolicy="disk"
            accessibilityLabel={segment.alt}
          />
        ),
      )}
    </View>
  );
}
