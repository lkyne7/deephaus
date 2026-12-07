import {
  cardMediaDisplayUrlSized,
  OCCLUSION_ORD_MAX,
  occlusionMode,
  occlusionRectOrd,
  type ImageOcclusionData,
  type OcclusionMode,
  type OcclusionRect,
} from "@deephaus/shared";
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import {
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { OcclusionCanvas, type OcclusionTool } from "@/components/image-occlusion/occlusion-canvas";
import { useOcclusionEditor, type OcclusionEditorState } from "@/components/image-occlusion/use-occlusion-editor";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "@/components/ui/icon";
import { NativeMenu } from "@/components/ui/native-menu";
import type { NativeMenuItem } from "@/components/ui/menu-sheet";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SheetHeader } from "@/components/ui/sheet-header";
import { haptics } from "@/lib/haptics";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

export type OcclusionDetectResult = { occlusion_data: ImageOcclusionData; added: number; engine?: "model" | "ocr" };

type Props = {
  visible: boolean;
  data: ImageOcclusionData;
  /** Card number to select when the editor opens. */
  initialOrd?: number | null;
  /** Run Detect labels as soon as the editor opens. */
  detectOnOpen?: boolean;
  /** Detects labels on the draft. The server saves the result to the card. */
  onDetect?: (draft: ImageOcclusionData) => Promise<OcclusionDetectResult>;
  /**
   * The server saves a detection to the card straight away; the caller keeps
   * its copy in step so a later Cancel is saved as a change.
   */
  onDetected?: (data: ImageOcclusionData) => void;
  /** Done: the edited masks. */
  onDone: (data: ImageOcclusionData) => void;
  /**
   * Cancel after a detection: the server already saved the detected masks, so
   * the caller writes the original back.
   */
  onRevert?: (data: ImageOcclusionData) => void;
  onClose: () => void;
};

const MODES: Array<{ value: OcclusionMode; label: string }> = [
  { value: "hide-all", label: "Hide all" },
  { value: "hide-one", label: "Hide one" },
];

const MODE_HELP: Record<OcclusionMode, string> = {
  "hide-all": "Every label stays covered and one is asked at a time.",
  "hide-one": "Only the asked label is covered; the rest stay readable.",
};

/**
 * The phone's full-screen mask editor: the picture on top, the cards it makes
 * below, and tools along the bottom. Edits stay in a draft until Done.
 */
export function OcclusionEditorModal(props: Props) {
  if (!props.visible) return null;
  return <EditorContent {...props} />;
}

function EditorContent({ data, initialOrd, detectOnOpen, onDetect, onDetected, onDone, onRevert, onClose }: Props) {
  // The masks as they were when the editor opened, for Cancel.
  const [initial] = useState(data);
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const [draft, setDraft] = useState(initial);
  const editor = useOcclusionEditor(draft, setDraft);
  const [tool, setTool] = useState<OcclusionTool>(initial.rects.length === 0 ? "box" : "select");
  const [detecting, setDetecting] = useState(false);
  const [detected, setDetected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const uri = useMemo(() => cardMediaDisplayUrlSized(draft.imageUrl, "preview"), [draft.imageUrl]);
  const dirty = draft !== initial;

  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow", () => setKeyboardOpen(true));
    const hide = Keyboard.addListener(Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide", () => setKeyboardOpen(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  useEffect(() => {
    if (initialOrd == null) return;
    const first = initial.rects.find((rect) => occlusionRectOrd(rect) === initialOrd);
    if (first) editor.select(first.id);
    // Only when the editor opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const detect = useCallback(async () => {
    if (!onDetect || detecting) return;
    Keyboard.dismiss();
    setDetecting(true);
    setError(null);
    try {
      const result = await onDetect(editor.data);
      setDetected(true);
      onDetected?.(result.occlusion_data);
      editor.applyDetection(result.occlusion_data, result.added, result.engine);
      setTool("select");
      haptics.success();
    } catch (cause) {
      haptics.error();
      setError(`${cause instanceof Error ? cause.message : "Could not find labels in this picture."} You can still draw masks with Box.`);
    } finally {
      setDetecting(false);
    }
  }, [detecting, editor, onDetect, onDetected]);

  useEffect(() => {
    if (detectOnOpen) void detect();
    // Only when the editor opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cancel = () => {
    if (detecting) return;
    if (!dirty) {
      // A detection that was undone left the masks as they were here, but it
      // is already saved on the card: put the original back.
      if (detected) onRevert?.(initial);
      onClose();
      return;
    }
    Alert.alert("Discard your changes?", "The masks go back to how they were.", [
      { text: "Keep editing", style: "cancel" },
      {
        text: "Discard",
        style: "destructive",
        onPress: () => {
          if (detected) onRevert?.(initial);
          onClose();
        },
      },
    ]);
  };

  // The answer and hint fields hand over what's typed but not yet committed.
  const pendingFields = useRef<((data: ImageOcclusionData) => ImageOcclusionData) | null>(null);
  const done = () => {
    const final = pendingFields.current ? pendingFields.current(editor.data) : editor.data;
    Keyboard.dismiss();
    onDone(final);
    onClose();
  };

  // The picture gives way to the list while typing an answer.
  const pictureMax = keyboardOpen ? Math.min(170, window.height * 0.22) : Math.min(window.height * 0.4, 360);
  const mode = occlusionMode(draft);

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={cancel}>
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <SheetHeader
          title="Edit masks"
          onClose={cancel}
          leading={<Button variant="tertiary" size="md" label="Cancel" onPress={cancel} disabled={detecting} />}
          trailing={<Button variant="primary" size="md" label="Done" onPress={done} disabled={detecting} />}
        />
        <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
          <View style={styles.picture}>
            <OcclusionCanvas editor={editor} uri={uri} tool={tool} maxHeight={pictureMax} detecting={detecting} />
          </View>

          <View style={styles.panel}>
            <View style={styles.mode}>
              <SegmentedControl
                options={MODES}
                value={mode}
                onChange={(next) => editor.setMode(next)}
                accessibilityLabel="While studying"
              />
              {keyboardOpen ? null : <Text style={styles.help}>{MODE_HELP[mode]}</Text>}
            </View>
            <Notice editor={editor} error={error} styles={styles} onDismissError={() => setError(null)} />
            <CardList
              editor={editor}
              styles={styles}
              colors={colors}
              tool={tool}
              hasDetect={Boolean(onDetect)}
              pendingFields={pendingFields}
            />
          </View>

          {keyboardOpen ? null : (
            <View style={[styles.tools, { paddingBottom: Math.max(insets.bottom, 10) }]}>
              <Tool icon="cursor" label="Select" active={tool === "select"} onPress={() => setTool("select")} styles={styles} colors={colors} />
              <Tool icon="boxDraw" label="Box" active={tool === "box"} onPress={() => setTool("box")} styles={styles} colors={colors} />
              {onDetect ? (
                <Tool icon="sparkles" label="Detect" onPress={() => void detect()} disabled={detecting} styles={styles} colors={colors} />
              ) : null}
              <Tool icon="undo" label="Undo" onPress={editor.undo} disabled={!editor.canUndo || detecting} styles={styles} colors={colors} />
              <Tool icon="redo" label="Redo" onPress={editor.redo} disabled={!editor.canRedo || detecting} styles={styles} colors={colors} />
            </View>
          )}
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

type Styles = ReturnType<typeof createStyles>;
type PendingFields = MutableRefObject<((data: ImageOcclusionData) => ImageOcclusionData) | null>;

function Tool({
  icon,
  label,
  active,
  disabled,
  onPress,
  styles,
  colors,
}: {
  icon: IconName;
  label: string;
  active?: boolean;
  disabled?: boolean;
  onPress: () => void;
  styles: Styles;
  colors: ThemeColors;
}) {
  const tint = disabled ? colors.fgDisabled : active ? colors.accentInk : colors.fgSecondary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      onPress={() => {
        haptics.selection();
        onPress();
      }}
      hitSlop={6}
      style={({ pressed }) => [styles.tool, pressed && styles.pressed]}
    >
      <Icon name={icon} size={22} color={tint} />
      <Text style={[styles.toolLabel, { color: tint }]}>{label}</Text>
    </Pressable>
  );
}

function Notice({
  editor,
  error,
  styles,
  onDismissError,
}: {
  editor: OcclusionEditorState;
  error: string | null;
  styles: Styles;
  onDismissError: () => void;
}) {
  if (error) {
    return (
      <Pressable style={[styles.notice, styles.noticeError]} onPress={onDismissError} accessibilityRole="alert">
        <Text style={styles.noticeErrorText}>{error}</Text>
      </Pressable>
    );
  }
  const notice = editor.detectNotice;
  if (!notice) return null;
  const text =
    notice.added === 0
      ? "No labels found. Draw masks with Box."
      : `Found ${notice.added} label${notice.added === 1 ? "" : "s"}.${notice.engine === "ocr" ? " Basic text detection was used." : " Titles and captions were left out."}`;
  return (
    <View style={styles.notice} accessibilityLiveRegion="polite">
      <Text style={styles.noticeText}>{text}</Text>
      {notice.added > 0 ? (
        <Pressable onPress={editor.undo} hitSlop={10} accessibilityRole="button">
          <Text style={styles.noticeAction}>Undo</Text>
        </Pressable>
      ) : null}
      <Pressable onPress={editor.dismissDetectNotice} hitSlop={10} accessibilityRole="button" accessibilityLabel="Dismiss">
        <Icon name="close" size={14} />
      </Pressable>
    </View>
  );
}

function CardList({
  editor,
  styles,
  colors,
  tool,
  hasDetect,
  pendingFields,
}: {
  editor: OcclusionEditorState;
  styles: Styles;
  colors: ThemeColors;
  tool: OcclusionTool;
  hasDetect: boolean;
  pendingFields: PendingFields;
}) {
  const scrollRef = useRef<ScrollView>(null);
  const rowY = useRef(new Map<number, number>());
  const selectedOrd = editor.selected ? occlusionRectOrd(editor.selected) : null;
  // The latest editor, for MaskFields to save what was typed as it unmounts.
  const editorRef = useRef(editor);
  editorRef.current = editor;

  // Bring the chosen card into view when a mask is tapped on the picture.
  useEffect(() => {
    if (selectedOrd == null) return;
    const y = rowY.current.get(selectedOrd);
    if (y != null) scrollRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });
  }, [selectedOrd, editor.selectedId]);

  if (editor.groups.length === 0) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>
          {tool === "box" ? "Drag across a label on the picture to cover it" : "Choose Box, then drag across a label to cover it"}
          {hasDetect ? ", or tap Detect to find the labels for you." : "."}
        </Text>
      </View>
    );
  }

  return (
    <ScrollView ref={scrollRef} style={styles.flex} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.listContent}>
      {editor.groups.map((group) => {
        const active = group.ord === selectedOrd;
        const hasHint = group.rects.some((rect) => rect.hint?.trim());
        return (
          <View
            key={group.ord}
            onLayout={(event) => rowY.current.set(group.ord, event.nativeEvent.layout.y)}
            style={[styles.rowWrap, active && styles.rowActive]}
          >
            {active && editor.selected ? (
              <MaskFields
                key={editor.selected.id}
                editor={editor}
                editorRef={editorRef}
                rect={editor.selected}
                styles={styles}
                colors={colors}
                pendingFields={pendingFields}
              />
            ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`Card ${group.ord}: ${group.label || "no answer yet"}`}
              onPress={() => {
                haptics.selection();
                editor.select(active ? null : group.rects[0]!.id);
              }}
              style={styles.row}
            >
              <View style={[styles.num, active && styles.numActive]}>
                <Text style={[styles.numText, active && styles.numTextActive]}>{group.ord}</Text>
              </View>
              <Text style={[styles.rowLabel, !group.label && styles.rowLabelEmpty]} numberOfLines={1}>
                {group.label || "No answer yet"}
              </Text>
              {group.rects.length > 1 ? <Text style={styles.tag}>{group.rects.length} masks</Text> : null}
              {hasHint ? <Text style={styles.tag}>Hint</Text> : null}
            </Pressable>
            )}
          </View>
        );
      })}
    </ScrollView>
  );
}

/** Answer, hint and card for the chosen mask. */
function MaskFields({
  editor,
  editorRef,
  rect,
  styles,
  colors,
  pendingFields,
}: {
  editor: OcclusionEditorState;
  editorRef: MutableRefObject<OcclusionEditorState>;
  rect: OcclusionRect;
  styles: Styles;
  colors: ThemeColors;
  pendingFields: PendingFields;
}) {
  const [answer, setAnswer] = useState(rect.label ?? "");
  const [hint, setHint] = useState(rect.hint ?? "");

  // Done reads these before the fields blur.
  useEffect(() => {
    pendingFields.current = (data) => ({
      ...data,
      rects: data.rects.map((r) =>
        r.id === rect.id ? { ...r, label: answer.trim() || undefined, hint: hint.trim() || undefined } : r,
      ),
    });
    return () => {
      pendingFields.current = null;
    };
  }, [answer, hint, pendingFields, rect.id]);

  // Picking another mask (its row, or on the picture) unmounts these fields
  // without blurring them first, so what was typed is saved on the way out.
  const typed = useRef({ answer, hint });
  typed.current = { answer, hint };
  useEffect(
    () => () => {
      const live = editorRef.current;
      const current = live.data.rects.find((r) => r.id === rect.id);
      // Deleted or undone away: there is no mask left to save it to.
      if (!current) return;
      const label = typed.current.answer.trim();
      const nextHint = typed.current.hint.trim();
      if (label === (current.label ?? "") && nextHint === (current.hint ?? "")) return;
      live.patchRect(rect.id, { label: label || undefined, hint: nextHint || undefined });
    },
    [editorRef, rect.id],
  );
  const ord = occlusionRectOrd(rect);
  const group = editor.groups.find((g) => g.ord === ord);
  const shared = (group?.rects.length ?? 1) > 1;

  const commitAnswer = () => {
    const next = answer.trim();
    if (next !== (rect.label ?? "")) editor.patchRect(rect.id, { label: next || undefined });
  };
  const commitHint = () => {
    const next = hint.trim();
    if (next !== (rect.hint ?? "")) editor.patchRect(rect.id, { hint: next || undefined });
  };

  const cardEntries: NativeMenuItem[] = [
    ...(shared
      ? [
          {
            label: "Own card",
            sfIcon: "square.on.square.dashed" as const,
            onPress: () => {
              if (!editor.separate(rect.id)) Alert.alert(`All ${OCCLUSION_ORD_MAX} cards are in use`, "Join this mask to another card instead.");
            },
          },
        ]
      : []),
    ...editor.groups
      .filter((g) => g.ord !== ord)
      .map((g) => ({
        label: `Join card ${g.ord}${g.label ? ` · ${g.label}` : ""}`,
        onPress: () => editor.patchRect(rect.id, { ord: g.ord }),
      })),
  ];

  return (
    <View style={styles.fields}>
      <View style={styles.answerRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Card ${ord}, close`}
          hitSlop={8}
          onPress={() => {
            commitAnswer();
            commitHint();
            editor.select(null);
          }}
          style={[styles.num, styles.numActive]}
        >
          <Text style={[styles.numText, styles.numTextActive]}>{ord}</Text>
        </Pressable>
      <TextInput
        style={styles.answerInput}
        value={answer}
        onChangeText={setAnswer}
        onBlur={commitAnswer}
        onSubmitEditing={commitAnswer}
        placeholder="Answer under this mask"
        placeholderTextColor={colors.fgPlaceholder}
        selectionColor={colors.accent}
        accessibilityLabel="Answer"
        returnKeyType="done"
        autoCorrect={false}
      />
      </View>
      <TextInput
        style={styles.hintInput}
        value={hint}
        onChangeText={setHint}
        onBlur={commitHint}
        onSubmitEditing={commitHint}
        placeholder="Hint shown on the mask (optional)"
        placeholderTextColor={colors.fgPlaceholder}
        selectionColor={colors.accent}
        accessibilityLabel="Hint"
        returnKeyType="done"
      />
      <View style={styles.fieldActions}>
        {cardEntries.length > 0 ? (
          <NativeMenu label="Card" entries={cardEntries}>
            <View style={styles.fieldAction}>
              <Text style={styles.fieldActionText}>{shared ? `Card ${ord} · ${group!.rects.length} masks` : `Card ${ord}`}</Text>
              <Icon name="arrowDown" size={12} color={colors.accentInk} />
            </View>
          </NativeMenu>
        ) : (
          <View />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Delete mask"
          hitSlop={10}
          onPress={() => {
            haptics.light();
            editor.removeRect(rect.id);
          }}
          style={styles.fieldAction}
        >
          <Icon name="trash" size={15} color={colors.danger} />
          <Text style={[styles.fieldActionText, { color: colors.danger }]}>Delete</Text>
        </Pressable>
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bgCanvas },
    flex: { flex: 1 },
    picture: { paddingHorizontal: 0, paddingTop: 4, paddingBottom: 12 },
    panel: {
      flex: 1,
      minHeight: 0,
      backgroundColor: colors.bgSurface,
      borderTopLeftRadius: radius.xl4,
      borderTopRightRadius: radius.xl4,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
      overflow: "hidden",
    },
    mode: { gap: 6, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8 },
    help: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    notice: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      marginHorizontal: 16,
      marginBottom: 6,
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderRadius: radius.xl2,
      backgroundColor: colors.accentSoft,
    },
    noticeText: { flex: 1, fontSize: 14, lineHeight: 19, color: colors.fgPrimary },
    noticeAction: { fontSize: 15, fontWeight: "600", color: colors.accentInk },
    noticeError: { backgroundColor: colors.dangerSoft },
    noticeErrorText: { flex: 1, fontSize: 14, lineHeight: 19, color: colors.danger },
    listContent: { paddingBottom: 16 },
    empty: { flex: 1, paddingHorizontal: 32, paddingTop: 24 },
    emptyText: { fontSize: 15, lineHeight: 21, textAlign: "center", color: colors.fgTertiary },
    rowWrap: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
    rowActive: { backgroundColor: colors.accentSoft },
    row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingHorizontal: 16 },
    num: {
      width: 24,
      height: 24,
      borderRadius: 12,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.accentSoft,
    },
    numActive: { backgroundColor: colors.accent },
    numText: { fontSize: 12, fontWeight: "600", color: colors.accentInk },
    numTextActive: { color: colors.fgOnBrand },
    rowLabel: { flex: 1, fontSize: 16, lineHeight: 21, color: colors.fgPrimary },
    rowLabelEmpty: { color: colors.fgTertiary },
    tag: { fontSize: 13, color: colors.fgTertiary },
    fields: { gap: 8, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 12 },
    answerRow: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 0 },
    answerInput: {
      flex: 1,
      height: 40,
      borderRadius: radius.xl,
      paddingHorizontal: 12,
      fontSize: 16,
      color: colors.fgPrimary,
      backgroundColor: colors.bgSurface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.lineStrong,
    },
    hintInput: {
      marginLeft: 36,
      height: 38,
      borderRadius: radius.xl,
      paddingHorizontal: 12,
      fontSize: 15,
      color: colors.fgPrimary,
      backgroundColor: colors.bgSunken,
    },
    fieldActions: { marginLeft: 36, flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 30 },
    fieldAction: { flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 4 },
    fieldActionText: { fontSize: 14, fontWeight: "500", color: colors.accentInk },
    tools: {
      flexDirection: "row",
      justifyContent: "space-around",
      paddingTop: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.line,
      backgroundColor: colors.bgSurface,
    },
    tool: { width: 62, alignItems: "center", gap: 3, paddingVertical: 2 },
    toolLabel: { fontSize: 11, fontWeight: "500" },
    pressed: { opacity: 0.55 },
  });
}
