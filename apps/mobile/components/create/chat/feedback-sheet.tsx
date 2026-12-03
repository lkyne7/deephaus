import { MAX_FEEDBACK_COMMENT_CHARS, REPLY_FEEDBACK_REASONS } from "@deephaus/shared";
import { useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Button } from "@/components/ui/button";
import { NativeSheet } from "@/components/ui/native-sheet";
import { haptics } from "@/lib/haptics";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/**
 * After a thumbs down: what was wrong, as on the web. Optional; closing the
 * sheet keeps the plain thumbs down.
 */
export function FeedbackSheet({
  visible,
  onClose,
  onSubmit,
}: {
  visible: boolean;
  onClose: () => void;
  onSubmit: (reasons: string[], comment: string) => Promise<void>;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [reasons, setReasons] = useState<Set<string>>(new Set());
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setReasons(new Set());
    setComment("");
    setError(null);
  }, [visible]);

  const canSend = (reasons.size > 0 || comment.trim().length > 0) && !sending;

  const submit = async () => {
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      await onSubmit([...reasons], comment);
      haptics.success();
      onClose();
    } catch {
      setError("Couldn't send that. Please try again.");
    } finally {
      setSending(false);
    }
  };

  return (
    <NativeSheet visible={visible} onClose={onClose} title="What went wrong?" detents={["medium", "large"]}>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <View style={styles.chips}>
          {REPLY_FEEDBACK_REASONS.map((reason) => {
            const on = reasons.has(reason.value);
            return (
              <Pressable
                key={reason.value}
                onPress={() => {
                  haptics.selection();
                  setReasons((prev) => {
                    const next = new Set(prev);
                    if (next.has(reason.value)) next.delete(reason.value);
                    else next.add(reason.value);
                    return next;
                  });
                }}
                style={({ pressed }) => [styles.chip, on ? styles.chipOn : null, pressed ? styles.pressed : null]}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
              >
                <Text style={[styles.chipText, on ? styles.chipTextOn : null]}>{reason.label}</Text>
              </Pressable>
            );
          })}
        </View>
        <TextInput
          value={comment}
          onChangeText={setComment}
          placeholder="Anything else? (optional)"
          placeholderTextColor={colors.fgPlaceholder}
          multiline
          maxLength={MAX_FEEDBACK_COMMENT_CHARS}
          style={styles.input}
        />
        <Text style={styles.note}>Dekki uses this to write better cards for you.</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Button label="Send" pill loading={sending} disabled={!canSend} onPress={() => void submit()} />
      </ScrollView>
    </NativeSheet>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    body: { paddingHorizontal: 20, paddingTop: 6, paddingBottom: 28, gap: 14 },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    chip: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 17,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.lineStrong,
    },
    chipOn: { backgroundColor: colors.fgPrimary, borderColor: colors.fgPrimary },
    chipText: { fontSize: 15, lineHeight: 20, color: colors.fgPrimary },
    chipTextOn: { color: colors.bgCanvas },
    pressed: { opacity: 0.7 },
    input: {
      minHeight: 88,
      maxHeight: 160,
      paddingHorizontal: 14,
      paddingTop: 12,
      paddingBottom: 12,
      borderRadius: 14,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.lineStrong,
      backgroundColor: colors.bgSurface,
      fontSize: 16,
      lineHeight: 22,
      color: colors.fgPrimary,
      textAlignVertical: "top",
    },
    note: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    error: { fontSize: 13, lineHeight: 18, color: colors.fgError },
  });
}
