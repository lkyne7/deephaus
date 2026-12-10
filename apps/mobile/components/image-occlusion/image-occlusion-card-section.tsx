import { FormGroup, FormRow, FormSection } from "@/components/card-editor/card-form";
import {
  buildOcclusionCardFront,
  cardMediaDisplayUrlSized,
  imageUrlFromCardFields,
  occlusionCardGroups,
  occlusionHeaderFromFront,
  occlusionMode,
  occlusionRectOrd,
  parseImageOcclusionData,
  type ImageOcclusionData,
} from "@deephaus/shared";
import * as ImagePicker from "expo-image-picker";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import Svg, { Circle, Rect, Text as SvgText } from "react-native-svg";
import { OcclusionEditorModal, type OcclusionDetectResult } from "@/components/image-occlusion/occlusion-editor-modal";
import { OcclusionImageFrame } from "@/components/image-occlusion/occlusion-image-frame";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useMediaUri } from "@/lib/media-storage";
import { cardFontStyle, useCardFont } from "@/lib/study/card-font";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { PICK_IMAGES, typedImageUpload } from "@/lib/upload-media";

type Props = {
  cardId: string;
  front: string;
  back: string;
  occlusionData: unknown;
  disabled?: boolean;
  onChange: (patch: {
    type: "image-occlusion";
    front: string;
    back: string | null;
    occlusion_data: ImageOcclusionData;
  }) => void;
};

type EditorOpen = { initialOrd: number | null; detect: boolean };

/**
 * An image occlusion card in the card editor: title, the picture with its
 * numbered masks and the cards they make, and Back extra. Masks are edited in
 * the full-screen editor, opened from the picture, a card row or Detect labels.
 */
export function ImageOcclusionCardSection({ cardId, front, back, occlusionData, disabled, onChange }: Props) {
  const { colors } = useTheme();
  const cardFont = useCardFont();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const imageUrl = useMemo(
    () => parseImageOcclusionData(occlusionData)?.imageUrl ?? imageUrlFromCardFields(front, back),
    [occlusionData, front, back],
  );

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [data, setData] = useState<ImageOcclusionData | null>(() => {
    const parsed = parseImageOcclusionData(occlusionData);
    if (parsed) return parsed;
    return imageUrl ? { imageUrl, rects: [] } : null;
  });
  const [header, setHeader] = useState(() => occlusionHeaderFromFront(front));
  const [backExtra, setBackExtra] = useState(back);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorOpen | null>(null);

  const cardIdRef = useRef(cardId);
  // The props this section's state already reflects. Props that differ from
  // them came from outside (a draft restored after mount), so state follows.
  const syncedRef = useRef<{ occlusionData: unknown; front: string; back: string }>({ occlusionData, front, back });
  useEffect(() => {
    const synced = syncedRef.current;
    const sameCard = cardIdRef.current === cardId;
    if (sameCard && synced.occlusionData === occlusionData && synced.front === front && synced.back === back) return;
    cardIdRef.current = cardId;
    syncedRef.current = { occlusionData, front, back };
    const parsed = parseImageOcclusionData(occlusionData);
    setData(parsed ?? (imageUrl ? { imageUrl, rects: [] } : null));
    setHeader(occlusionHeaderFromFront(front));
    setBackExtra(back);
    if (sameCard) return;
    setUploadError(null);
    setEditor(null);
  }, [cardId, occlusionData, imageUrl, front, back]);

  const emit = useCallback(
    (next: ImageOcclusionData, nextHeader: string, nextBack: string) => {
      const patch = {
        type: "image-occlusion" as const,
        front: buildOcclusionCardFront(next.imageUrl, nextHeader),
        back: nextBack.trim() ? nextBack : null,
        occlusion_data: next,
      };
      // The parent hands this patch straight back as props; that is not an outside change.
      syncedRef.current = { occlusionData: next, front: patch.front, back: patch.back ?? "" };
      onChangeRef.current(patch);
    },
    [],
  );

  const saveMasks = useCallback(
    (next: ImageOcclusionData) => {
      setData(next);
      emit(next, header, backExtra);
    },
    [emit, header, backExtra],
  );

  const detect = useCallback(
    async (draft: ImageOcclusionData): Promise<OcclusionDetectResult> => {
      const result = await api.autoDetectOcclusion(cardId, { occlusion_data: draft });
      return {
        occlusion_data: result.occlusion_data,
        added: result.added ?? result.occlusion_data.rects.length,
        engine: result.engine,
      };
    },
    [cardId],
  );

  async function pickAndUploadImage() {
    if (disabled || uploading) return;
    setUploadError(null);
    const result = await ImagePicker.launchImageLibraryAsync({ ...PICK_IMAGES, quality: 0.9 });
    if (result.canceled || !result.assets[0]) return;
    setUploading(true);
    try {
      const asset = result.assets[0];
      const raw = await (await fetch(asset.uri)).blob();
      const { blob, filename } = typedImageUpload(raw, asset);
      const { url } = await api.uploadCardMedia(cardId, blob, filename);
      const next: ImageOcclusionData = { imageUrl: url, rects: [], ...(data?.mode ? { mode: data.mode } : {}) };
      saveMasks(next);
      // A new picture starts with its labels found for the person to check.
      setEditor({ initialOrd: null, detect: true });
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  if (!imageUrl || !data) {
    return (
      <View style={styles.emptyRoot}>
        <Button
          variant="secondary"
          size="lg"
          fullWidth
          label="Choose a picture"
          leadingIcon="image"
          loading={uploading}
          disabled={disabled}
          onPress={() => void pickAndUploadImage()}
        />
        <Text style={styles.uploadHint}>A diagram or slide with labels to cover</Text>
        {uploadError ? <Text style={styles.error}>{uploadError}</Text> : null}
      </View>
    );
  }

  const groups = occlusionCardGroups(data);
  const busy = disabled || uploading;
  const open = (initialOrd: number | null = null, detectNow = false) => {
    if (!busy) setEditor({ initialOrd, detect: detectNow });
  };

  return (
    <View>
      <FormSection title="Title">
        <FormGroup>
          <TextInput
            style={[styles.title, cardFontStyle(cardFont)]}
            value={header}
            editable={!busy}
            placeholder="Title above the picture (optional)"
            placeholderTextColor={colors.fgPlaceholder}
            selectionColor={colors.accent}
            accessibilityLabel="Card title"
            returnKeyType="done"
            onChangeText={(value) => {
              setHeader(value);
              emit(data, value, backExtra);
            }}
          />
        </FormGroup>
      </FormSection>

      <FormSection title="Picture" footer="Exports to Anki as an Image Occlusion note.">
        <FormGroup>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Edit masks"
            accessibilityHint="Opens the picture full screen"
            disabled={busy}
            onPress={() => open()}
            style={({ pressed }) => [styles.preview, pressed && styles.pressed]}
          >
            <MaskPreview data={data} colors={colors} />
          </Pressable>
          {groups.map((group) => (
            <FormRow
              key={group.ord}
              number={group.ord}
              label={group.label || "No answer yet"}
              ghost={!group.label}
              value={group.rects.length > 1 ? `${group.rects.length} masks` : group.rects[0]?.hint?.trim() ? "Hint" : undefined}
              onPress={() => open(group.ord)}
              disabled={busy}
              accessibilityLabel={`Card ${group.ord}: ${group.label || "no answer yet"}. Edit`}
            />
          ))}
          <FormRow
            label="While studying"
            value={occlusionMode(data) === "hide-one" ? "Hide one" : "Hide all"}
            onPress={() => open()}
            disabled={busy}
          />
          <FormRow
            label={uploading ? "Uploading…" : "Change picture"}
            value={uploading ? undefined : "Removes the masks"}
            onPress={() => void pickAndUploadImage()}
            disabled={busy}
          />
        </FormGroup>
        <View style={styles.actions}>
          <Button variant="secondary" size="md" label="Edit masks" leadingIcon="pencil" onPress={() => open()} disabled={busy} />
          <Button
            variant="secondary"
            size="md"
            label="Detect labels"
            leadingIcon="sparkles"
            onPress={() => open(null, true)}
            disabled={busy}
          />
        </View>
        {uploadError ? <Text style={styles.error}>{uploadError}</Text> : null}
      </FormSection>

      <FormSection title="Back extra" footer="Shown under the picture after the answer.">
        <FormGroup>
          <TextInput
            style={styles.backExtra}
            value={backExtra}
            editable={!busy}
            multiline
            placeholder="Notes for the answer side (optional)"
            placeholderTextColor={colors.fgPlaceholder}
            selectionColor={colors.accent}
            accessibilityLabel="Back extra"
            onChangeText={(value) => {
              setBackExtra(value);
              emit(data, header, value);
            }}
          />
        </FormGroup>
      </FormSection>

      <OcclusionEditorModal
        visible={editor != null}
        data={data}
        initialOrd={editor?.initialOrd}
        detectOnOpen={editor?.detect}
        onDetect={detect}
        onDetected={saveMasks}
        onDone={saveMasks}
        onRevert={saveMasks}
        onClose={() => setEditor(null)}
      />
    </View>
  );
}

/** The picture with numbered masks, as the editor draws them. */
function MaskPreview({ data, colors }: { data: ImageOcclusionData; colors: ThemeColors }) {
  const uri = useMediaUri(data.imageUrl, cardMediaDisplayUrlSized(data.imageUrl, "preview"));
  return (
    <OcclusionImageFrame uri={uri} maxHeight={240} accessibilityLabel="Occlusion picture">
      {(size) => (
        <Svg pointerEvents="none" style={StyleSheet.absoluteFill} width={size.width} height={size.height}>
          {data.rects.map((rect) => {
            const x = rect.x * size.width;
            const y = rect.y * size.height;
            return (
              <Fragment key={rect.id}>
                <Rect
                  x={x}
                  y={y}
                  width={rect.width * size.width}
                  height={rect.height * size.height}
                  rx={3}
                  fill={colors.accent}
                  fillOpacity={0.18}
                  stroke={colors.accent}
                  strokeWidth={1.5}
                />
                <Circle cx={x} cy={y} r={7.5} fill={colors.accent} />
                <SvgText x={x} y={y + 3.2} fontSize={9} fontWeight="600" textAnchor="middle" fill={colors.fgOnBrand}>
                  {String(occlusionRectOrd(rect))}
                </SvgText>
              </Fragment>
            );
          })}
        </Svg>
      )}
    </OcclusionImageFrame>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    emptyRoot: { gap: 10, paddingTop: 16 },
    uploadHint: { fontSize: 13, color: colors.fgTertiary, textAlign: "center" },
    title: {
      minHeight: 48,
      paddingHorizontal: 14,
      paddingVertical: 10,
      fontSize: 19,
      lineHeight: 25,
      color: colors.fgPrimary,
    },
    preview: { padding: 10, borderRadius: radius.xl2 },
    pressed: { opacity: 0.7 },
    actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingTop: 10 },
    backExtra: {
      minHeight: 72,
      paddingHorizontal: 14,
      paddingTop: 12,
      paddingBottom: 12,
      fontSize: 16,
      lineHeight: 22,
      color: colors.fgPrimary,
      textAlignVertical: "top",
    },
    error: { fontSize: 13, color: colors.danger, lineHeight: 18, paddingTop: 8 },
  });
}
