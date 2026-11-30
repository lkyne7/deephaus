import { useMediaUri } from "@/lib/media-storage";
import {
  cardMediaDisplayUrlSized,
  enabledOcclusionRects,
  occlusionMode,
  occlusionRectOrd,
  type ImageOcclusionData,
} from "@deephaus/shared";
import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Rect } from "react-native-svg";
import { OcclusionImageFrame } from "@/components/image-occlusion/occlusion-image-frame";
import { haptics } from "@/lib/haptics";
import { cardFontStyle, useCardFont } from "@/lib/study/card-font";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

type Props = {
  data: ImageOcclusionData | null;
  /** The card being asked. Without it every mask is drawn as a light preview. */
  activeOrd?: number | null;
  revealed?: boolean;
  studyView?: boolean;
  /** Height cap for the picture. */
  imageHeight?: number;
  /** Text size multiplier from the study font setting. */
  fontScale?: number;
};

/**
 * An image occlusion card while studying. The asked label is a solid teal mask
 * with its hint (or "?"); the others stay grey ("hide all") or uncovered
 * ("hide one"). Revealed, the asked mask becomes an outline, the answer is set
 * under the picture, and Show all labels uncovers the rest.
 */
export function OcclusionRenderer({ data, activeOrd, revealed = false, studyView = false, imageHeight = 240, fontScale = 1 }: Props) {
  const { colors } = useTheme();
  const cardFont = useCardFont();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [showAll, setShowAll] = useState(false);
  const rects = useMemo(() => (data ? enabledOcclusionRects(data) : []), [data]);
  const imageUri = useMediaUri(data?.imageUrl ?? "", cardMediaDisplayUrlSized(data?.imageUrl ?? "", studyView ? "study" : "preview"));

  const askedOrd = activeOrd != null && activeOrd > 0 ? activeOrd : null;
  const mode = data ? occlusionMode(data) : "hide-all";
  const asked = useMemo(() => rects.filter((rect) => askedOrd != null && occlusionRectOrd(rect) === askedOrd), [rects, askedOrd]);
  const answer = useMemo(
    () =>
      [...new Set(asked.map((rect) => rect.label?.trim()).filter((label): label is string => Boolean(label)))].join(" · "),
    [asked],
  );
  const hasOthers = mode === "hide-all" && rects.length > asked.length;

  // Each card starts with the other labels covered.
  useEffect(() => {
    setShowAll(false);
  }, [askedOrd, revealed, data?.imageUrl]);

  if (!data?.imageUrl) return null;

  return (
    <View style={styles.root}>
      <OcclusionImageFrame
        uri={imageUri}
        maxHeight={imageHeight}
        frameStyle={styles.frame}
        accessibilityLabel={
          askedOrd == null
            ? "Occlusion picture"
            : revealed
              ? `Picture with the asked label uncovered${answer ? `: ${answer}` : ""}`
              : `Picture with a covered label${asked[0]?.hint?.trim() ? `, hint ${asked[0].hint.trim()}` : ""}`
        }
      >
        {(size) => (
          <>
            <Svg pointerEvents="none" style={StyleSheet.absoluteFill} width={size.width} height={size.height}>
              {rects.map((rect) => {
                const box = {
                  x: rect.x * size.width,
                  y: rect.y * size.height,
                  width: rect.width * size.width,
                  height: rect.height * size.height,
                };
                if (askedOrd == null) {
                  return (
                    <Rect key={rect.id} {...box} rx={3} fill={colors.accent} fillOpacity={0.18} stroke={colors.accent} strokeWidth={1.5} />
                  );
                }
                if (occlusionRectOrd(rect) === askedOrd) {
                  return revealed ? (
                    <Rect key={rect.id} {...box} rx={3} fill="none" stroke={colors.accent} strokeWidth={2} />
                  ) : (
                    <Rect key={rect.id} {...box} rx={3} fill={colors.accent} />
                  );
                }
                if (mode === "hide-one" || (revealed && showAll)) return null;
                return (
                  <Rect key={rect.id} {...box} rx={3} fill={colors.gray200} stroke={colors.lineStrong} strokeWidth={StyleSheet.hairlineWidth * 2} />
                );
              })}
            </Svg>
            {askedOrd != null && !revealed
              ? asked.map((rect) => (
                  <View
                    key={rect.id}
                    pointerEvents="none"
                    style={[
                      styles.maskLabel,
                      {
                        left: rect.x * size.width,
                        top: rect.y * size.height,
                        width: rect.width * size.width,
                        height: rect.height * size.height,
                      },
                    ]}
                  >
                    <Text style={styles.maskText} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.7}>
                      {rect.hint?.trim() || "?"}
                    </Text>
                  </View>
                ))
              : null}
          </>
        )}
      </OcclusionImageFrame>

      {askedOrd != null && revealed ? (
        <View style={styles.answerBlock}>
          {answer ? (
            <Text
              style={[styles.answer, cardFontStyle(cardFont), { fontSize: 28 * fontScale, lineHeight: 34 * fontScale }]}
              accessibilityRole="header"
            >
              {answer}
            </Text>
          ) : null}
          {hasOthers ? (
            <Pressable
              accessibilityRole="button"
              hitSlop={10}
              onPress={() => {
                haptics.selection();
                setShowAll((current) => !current);
              }}
            >
              <Text style={styles.toggle}>{showAll ? "Cover other labels" : "Show all labels"}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: { width: "100%", gap: 16 },
    frame: {
      borderRadius: radius.xl2,
      overflow: "hidden",
      backgroundColor: colors.bgSurface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    maskLabel: { position: "absolute", alignItems: "center", justifyContent: "center", paddingHorizontal: 3 },
    maskText: { color: colors.fgOnBrand, fontSize: 12, fontWeight: "600", textAlign: "center" },
    answerBlock: { alignItems: "center", gap: 10 },
    answer: { color: colors.fgPrimary, textAlign: "center" },
    toggle: { fontSize: 15, color: colors.accentInk },
  });
}
