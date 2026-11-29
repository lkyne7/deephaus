import { clamp01, occlusionRectOrd, type OcclusionRect } from "@deephaus/shared";
import { Fragment, useMemo, useRef, useState } from "react";
import { ActivityIndicator, PanResponder, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Rect, Text as SvgText } from "react-native-svg";
import { OcclusionImageFrame, type FrameSize } from "@/components/image-occlusion/occlusion-image-frame";
import type { OcclusionBox, OcclusionEditorState } from "@/components/image-occlusion/use-occlusion-editor";
import { haptics } from "@/lib/haptics";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

export type OcclusionTool = "select" | "box";

type Corner = "nw" | "ne" | "sw" | "se";
type Drag =
  | { kind: "draw"; start: { x: number; y: number }; box: OcclusionBox; moved: boolean }
  | { kind: "move"; id: string; start: { x: number; y: number }; origin: OcclusionBox; box: OcclusionBox; moved: boolean }
  | { kind: "resize"; id: string; corner: Corner; origin: OcclusionBox; box: OcclusionBox }
  | { kind: "tap"; start: { x: number; y: number } };

/** Smallest box, as a fraction of the picture. */
const MIN_SIZE = 0.02;
/** Finger slop for corners and thin boxes, in points. */
const CORNER_SLOP = 22;
const BOX_SLOP = 8;
const CORNERS: Corner[] = ["nw", "ne", "sw", "se"];

function boxOf(rect: OcclusionRect): OcclusionBox {
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function boxFromPoints(a: { x: number; y: number }, b: { x: number; y: number }): OcclusionBox {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

function cornerPoint(box: OcclusionBox, corner: Corner) {
  return {
    x: corner.includes("w") ? box.x : box.x + box.width,
    y: corner.includes("n") ? box.y : box.y + box.height,
  };
}

function resizeBox(origin: OcclusionBox, corner: Corner, p: { x: number; y: number }): OcclusionBox {
  const left = corner.includes("w") ? Math.min(p.x, origin.x + origin.width - MIN_SIZE) : origin.x;
  const top = corner.includes("n") ? Math.min(p.y, origin.y + origin.height - MIN_SIZE) : origin.y;
  const right = corner.includes("e") ? Math.max(p.x, origin.x + MIN_SIZE) : origin.x + origin.width;
  const bottom = corner.includes("s") ? Math.max(p.y, origin.y + MIN_SIZE) : origin.y + origin.height;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The picture and its masks in the phone editor. With Select, tap a mask to
 * pick it, drag it to move it and drag a corner to resize it. With Box, drag
 * on the picture to draw a new mask.
 */
export function OcclusionCanvas({
  editor,
  uri,
  tool,
  maxHeight,
  disabled = false,
  detecting = false,
}: {
  editor: OcclusionEditorState;
  uri: string;
  tool: OcclusionTool;
  maxHeight: number;
  disabled?: boolean;
  detecting?: boolean;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const sizeRef = useRef<FrameSize>({ width: 0, height: 0 });
  // The responder is built once; it reads the latest values through this ref.
  const live = useRef({ editor, tool, disabled, detecting, drag });
  live.current = { editor, tool, disabled, detecting, drag };

  const responder = useMemo(() => {
    const toNorm = (x: number, y: number) => {
      const { width, height } = sizeRef.current;
      return { x: width > 0 ? clamp01(x / width) : 0, y: height > 0 ? clamp01(y / height) : 0 };
    };
    /** The topmost mask under a point, with a little slop for thin labels. */
    const hitRect = (p: { x: number; y: number }) => {
      const { width, height } = sizeRef.current;
      const sx = width > 0 ? BOX_SLOP / width : 0;
      const sy = height > 0 ? BOX_SLOP / height : 0;
      const rects = live.current.editor.data.rects;
      return [...rects]
        .reverse()
        .find((r) => p.x >= r.x - sx && p.x <= r.x + r.width + sx && p.y >= r.y - sy && p.y <= r.y + r.height + sy);
    };
    const hitCorner = (rect: OcclusionRect, x: number, y: number): Corner | null => {
      const { width, height } = sizeRef.current;
      for (const corner of CORNERS) {
        const c = cornerPoint(boxOf(rect), corner);
        if (Math.hypot(c.x * width - x, c.y * height - y) <= CORNER_SLOP) return corner;
      }
      return null;
    };
    const set = (next: Drag | null) => {
      live.current.drag = next;
      setDrag(next);
    };

    return PanResponder.create({
      onStartShouldSetPanResponder: () => !live.current.disabled && !live.current.detecting,
      onMoveShouldSetPanResponder: () => !live.current.disabled && !live.current.detecting,
      onPanResponderGrant: (event) => {
        const { locationX, locationY } = event.nativeEvent;
        const p = toNorm(locationX, locationY);
        const { editor: current, tool: currentTool } = live.current;
        const selected = current.selected;
        const corner = selected ? hitCorner(selected, locationX, locationY) : null;
        if (selected && corner) {
          set({ kind: "resize", id: selected.id, corner, origin: boxOf(selected), box: boxOf(selected) });
          return;
        }
        const hit = hitRect(p);
        if (currentTool === "select" || (hit && hit.id === selected?.id)) {
          if (hit) {
            if (hit.id !== selected?.id) haptics.selection();
            current.select(hit.id);
            set({ kind: "move", id: hit.id, start: p, origin: boxOf(hit), box: boxOf(hit), moved: false });
          } else {
            set({ kind: "tap", start: p });
          }
          return;
        }
        set({ kind: "draw", start: p, box: { ...p, width: 0, height: 0 }, moved: false });
      },
      onPanResponderMove: (event) => {
        const current = live.current.drag;
        if (!current) return;
        const p = toNorm(event.nativeEvent.locationX, event.nativeEvent.locationY);
        if (current.kind === "draw") {
          const box = boxFromPoints(current.start, p);
          set({ ...current, box, moved: current.moved || box.width + box.height > 0.01 });
        } else if (current.kind === "move") {
          const dx = p.x - current.start.x;
          const dy = p.y - current.start.y;
          const x = Math.min(Math.max(current.origin.x + dx, 0), 1 - current.origin.width);
          const y = Math.min(Math.max(current.origin.y + dy, 0), 1 - current.origin.height);
          set({ ...current, box: { ...current.origin, x, y }, moved: current.moved || Math.abs(dx) + Math.abs(dy) > 0.006 });
        } else if (current.kind === "resize") {
          set({ ...current, box: resizeBox(current.origin, current.corner, p) });
        }
      },
      onPanResponderRelease: () => {
        const finished = live.current.drag;
        set(null);
        if (!finished) return;
        const { editor: current } = live.current;
        if (finished.kind === "draw") {
          if (finished.box.width >= MIN_SIZE && finished.box.height >= MIN_SIZE) {
            current.addRect(finished.box);
            haptics.light();
          } else {
            // A tap in Box mode: pick the mask under it, if any.
            const hit = hitRect(finished.start);
            current.select(hit?.id ?? null);
          }
        } else if (finished.kind === "move") {
          if (finished.moved) current.patchRect(finished.id, finished.box);
        } else if (finished.kind === "resize") {
          current.patchRect(finished.id, finished.box);
        } else {
          current.select(null);
        }
      },
      // A sheet or scroll view must not take the drag over midway.
      onPanResponderTerminationRequest: () => false,
      onPanResponderTerminate: () => set(null),
    });
  }, []);

  return (
    <OcclusionImageFrame uri={uri} maxHeight={maxHeight} frameStyle={styles.frame}>
      {(size) => {
        sizeRef.current = size;
        return (
          <>
            <View
              style={StyleSheet.absoluteFill}
              accessibilityLabel={
                tool === "box" ? "Picture. Drag to draw a mask." : "Picture. Tap a mask to choose it, drag it to move it."
              }
              {...responder.panHandlers}
            >
              <Svg pointerEvents="none" width={size.width} height={size.height}>
                {editor.data.rects.map((rect) => {
                  const box = drag && drag.kind !== "draw" && drag.kind !== "tap" && drag.id === rect.id ? drag.box : boxOf(rect);
                  const isSelected = rect.id === editor.selectedId;
                  const x = box.x * size.width;
                  const y = box.y * size.height;
                  const w = box.width * size.width;
                  const h = box.height * size.height;
                  return (
                    <Fragment key={rect.id}>
                      <Rect
                        x={x}
                        y={y}
                        width={w}
                        height={h}
                        rx={3}
                        fill={colors.accent}
                        fillOpacity={isSelected ? 0.3 : 0.18}
                        stroke={colors.accent}
                        strokeWidth={isSelected ? 2 : 1.5}
                      />
                      <Circle cx={x} cy={y} r={7.5} fill={isSelected ? colors.accentInk : colors.accent} />
                      <SvgText x={x} y={y + 3.2} fontSize={9} fontWeight="600" textAnchor="middle" fill={colors.fgOnBrand}>
                        {String(occlusionRectOrd(rect))}
                      </SvgText>
                      {isSelected && !disabled
                        ? CORNERS.filter((corner) => corner !== "nw").map((corner) => {
                            const c = cornerPoint(box, corner);
                            return (
                              <Circle
                                key={corner}
                                cx={c.x * size.width}
                                cy={c.y * size.height}
                                r={5.5}
                                fill={colors.bgSurface}
                                stroke={colors.accent}
                                strokeWidth={2}
                              />
                            );
                          })
                        : null}
                    </Fragment>
                  );
                })}
                {drag?.kind === "draw" && drag.moved ? (
                  <Rect
                    x={drag.box.x * size.width}
                    y={drag.box.y * size.height}
                    width={drag.box.width * size.width}
                    height={drag.box.height * size.height}
                    rx={3}
                    fill={colors.accent}
                    fillOpacity={0.3}
                    stroke={colors.accentInk}
                    strokeWidth={2}
                    strokeDasharray="5 4"
                  />
                ) : null}
              </Svg>
            </View>
            {detecting ? (
              <View style={styles.detecting} pointerEvents="none" accessibilityLiveRegion="polite">
                <View style={styles.detectingPill}>
                  <ActivityIndicator size="small" color={colors.accentInk} />
                  <Text style={styles.detectingText}>Finding labels…</Text>
                </View>
              </View>
            ) : null}
          </>
        );
      }}
    </OcclusionImageFrame>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    frame: { backgroundColor: colors.bgSurface },
    detecting: {
      ...StyleSheet.absoluteFill,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.bgOverlay,
    },
    detectingPill: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: radius.pill,
      backgroundColor: colors.bgSurface,
    },
    detectingText: { fontSize: 15, fontWeight: "500", color: colors.fgPrimary },
  });
}
