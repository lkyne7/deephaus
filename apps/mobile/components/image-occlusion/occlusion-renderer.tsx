import { useMediaUri } from "@/lib/media-storage";
import {
  cardMediaDisplayUrlSized,
  enabledOcclusionRects,
  occlusionMode,
  occlusionRectOrd,
  type ImageOcclusionData,
  type OcclusionRect,
} from "@deephaus/shared";
import { useMemo, useState } from "react";
import { Image, StyleSheet, Text, View, type LayoutChangeEvent, type TextStyle } from "react-native";
import Svg, { Rect } from "react-native-svg";
import { clozePaletteForOrd } from "@/lib/cloze-colors";
import { radius } from "@/lib/theme";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

type Props = {
  data: ImageOcclusionData | null;
  activeOrd?: number | null;
  revealed?: boolean;
  studyView?: boolean;
  imageHeight?: number;
};

export function OcclusionRenderer({
  data,
  activeOrd,
  revealed = false,
  studyView = false,
  imageHeight = 220,
}: Props) {
  const { colors, colorScheme } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [layout, setLayout] = useState({ width: 0, height: imageHeight });

  const rects = useMemo(() => (data ? enabledOcclusionRects(data) : []), [data]);
  const imageUri=useMediaUri(data?.imageUrl??"",cardMediaDisplayUrlSized(data?.imageUrl??"",studyView?"study":"preview"));

  const hideOrd = activeOrd != null && activeOrd > 0 ? activeOrd : null;
  const mode = data ? occlusionMode(data) : "hide-all";
  const hintRects = useMemo(() => {
    if (revealed || hideOrd == null) return [];
    return rects.filter(
      // Only a hint is drawn on the mask; the label is the answer.
      (rect) => occlusionRectOrd(rect) === hideOrd && rect.hint?.trim(),
    );
  }, [rects, hideOrd, revealed]);

  if (!data?.imageUrl) return null;
  return (
    <View
      style={[styles.wrap, { minHeight: imageHeight }]}
      onLayout={(e: LayoutChangeEvent) => {
        const { width, height } = e.nativeEvent.layout;
        if (width > 0 && height > 0) setLayout({ width, height });
      }}
    >
      <Image
        source={{
          uri: imageUri,
        }}
        style={[styles.image, { height: imageHeight }]}
        resizeMode="contain"
        accessibilityLabel="Occlusion image"
      />
      {layout.width > 0 ? (
        <Svg
          style={StyleSheet.absoluteFill}
          width={layout.width}
          height={layout.height}
          pointerEvents="none"
        >
          {rects.map((rect) => {
            const ord = occlusionRectOrd(rect);
            const palette = clozePaletteForOrd(ord, colorScheme);
            const isAsked = hideOrd === ord;
            const box = {
              x: rect.x * layout.width,
              y: rect.y * layout.height,
              width: rect.width * layout.width,
              height: rect.height * layout.height,
            };
            if (hideOrd == null) {
              return <Rect key={rect.id} {...box} rx={6} fill={palette.bg} stroke={palette.border} strokeWidth={2} fillOpacity={0.85} />;
            }
            if (isAsked) {
              // Asked: solid accent until revealed, then an outline around the answer.
              return revealed ? (
                <Rect key={rect.id} {...box} rx={6} fill="none" stroke={colors.accent} strokeWidth={2.5} />
              ) : (
                <Rect key={rect.id} {...box} rx={6} fill={colors.accent} stroke={colors.accent} strokeWidth={2} />
              );
            }
            // Hide all, guess one keeps the other labels covered; hide one leaves them readable.
            if (mode === "hide-one") return null;
            return <Rect key={rect.id} {...box} rx={6} fill={colors.gray200} stroke={colors.lineStrong} strokeWidth={1} />;
          })}
        </Svg>
      ) : null}
      {hintRects.length > 0 && layout.width > 0 ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {hintRects.map((rect) => (
            <HintOverlay
              key={rect.id}
              rect={rect}
              label={rect.hint!.trim()}
              layout={layout}
              labelStyle={styles.hintLabel}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function HintOverlay({
  rect,
  label,
  layout,
  labelStyle,
}: {
  rect: OcclusionRect;
  label: string;
  layout: { width: number; height: number };
  labelStyle: TextStyle;
}) {
  return (
    <View
      style={{
        position: "absolute",
        left: rect.x * layout.width,
        top: rect.y * layout.height,
        width: rect.width * layout.width,
        height: rect.height * layout.height,
        alignItems: "center",
        justifyContent: "center",
        padding: 4,
      }}
    >
      <Text style={labelStyle} numberOfLines={3}>
        {label}
      </Text>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    wrap: {
      width: "100%",
      borderRadius: radius.xl3,
      overflow: "hidden",
      backgroundColor: colors.bgSunken,
      borderWidth: 1,
      borderColor: colors.line,
    },
    image: {
      width: "100%",
    },
    // Sits on the opaque target mask, so it shares the mask's ink pairing.
    hintLabel: {
      maxWidth: "100%",
      color: colors.actionPrimaryFg,
      backgroundColor: colors.actionPrimaryBg,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: radius.md,
      fontSize: 13,
      fontWeight: "500",
      textAlign: "center",
      overflow: "hidden",
    },
  });
}
