import {
  FEEDBACK_KINDS,
  MAX_FEEDBACK_CHARS,
  MAX_FEEDBACK_SCREENSHOTS,
  type FeedbackKind,
} from "@deephaus/shared";
import * as Crypto from "expo-crypto";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { NativeSheet } from "@/components/ui/native-sheet";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { addShots, readShot, sendFeedback, type FeedbackShot } from "@/lib/feedback";
import { serverError } from "@/lib/friendly-error";
import { haptics } from "@/lib/haptics";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { PICK_IMAGES } from "@/lib/upload-media";

const KIND_OPTIONS = FEEDBACK_KINDS.map((kind) => ({ value: kind.value, label: kind.short }));

/**
 * Report a bug, request a feature or share feedback. What was written lives
 * here rather than in the sheet, so closing it by accident loses nothing.
 */
export function SendFeedbackSheet({
  visible,
  onClose,
  onSent,
}: {
  visible: boolean;
  onClose: () => void;
  onSent: () => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  // One id per report, kept across retries so it is never filed twice.
  const idRef = useRef<string | null>(null);
  const [kind, setKind] = useState<FeedbackKind>("bug");
  const [message, setMessage] = useState("");
  const [shots, setShots] = useState<FeedbackShot[]>([]);
  const [adding, setAdding] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const option = FEEDBACK_KINDS.find((entry) => entry.value === kind)!;
  const room = MAX_FEEDBACK_SCREENSHOTS - shots.length;

  async function pick() {
    setError(null);
    setAdding(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        ...PICK_IMAGES,
        quality: 0.6,
        allowsMultipleSelection: room > 1,
        selectionLimit: room,
      });
      if (result.canceled) return;
      // Android can return more than the limit.
      const picked = await Promise.all(result.assets.slice(0, room).map(readShot));
      const next = addShots(shots, picked);
      setShots(next.shots);
      if (next.tooLarge) setError("Those pictures are too large to send together. Try fewer.");
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Couldn't open that picture.");
    } finally {
      setAdding(false);
    }
  }

  async function submit() {
    if (sending || adding || !message.trim()) return;
    setSending(true);
    setError(null);
    idRef.current ??= Crypto.randomUUID();
    try {
      await sendFeedback({ id: idRef.current, kind, message: message.trim(), shots });
      idRef.current = null;
      setMessage("");
      setShots([]);
      haptics.success();
      onSent();
    } catch (err) {
      setError(serverError(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <NativeSheet visible={visible} onClose={onClose} title="Send feedback" detents={["large"]} dismissDisabled={sending}>
      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
      >
        <SegmentedControl
          options={KIND_OPTIONS}
          value={kind}
          onChange={setKind}
          accessibilityLabel="What is this about?"
        />
        <View>
          <TextInput
            value={message}
            onChangeText={setMessage}
            accessibilityLabel={option.prompt}
            multiline
            maxLength={MAX_FEEDBACK_CHARS}
            editable={!sending}
            style={styles.input}
          />
          {/* iOS centres its own placeholder in a box this tall. */}
          {message ? null : (
            <Text style={styles.prompt} pointerEvents="none" accessible={false}>
              {option.prompt}
            </Text>
          )}
        </View>
        {shots.length > 0 ? (
          <View style={styles.shots}>
            {shots.map((shot, index) => (
              <View key={shot.uri}>
                <Image source={{ uri: shot.uri }} style={styles.shot} contentFit="cover" />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove screenshot ${index + 1}`}
                  hitSlop={10}
                  disabled={sending}
                  onPress={() => setShots((current) => current.filter((entry) => entry.uri !== shot.uri))}
                  style={styles.remove}
                >
                  <Icon name="close" size={12} color={colors.bgCanvas} />
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}
        {room > 0 ? (
          <Button
            variant="secondary"
            leadingIcon="image"
            label="Add screenshots"
            pill
            fullWidth
            loading={adding}
            disabled={adding || sending}
            onPress={() => void pick()}
          />
        ) : null}
        {error ? (
          <Text style={styles.error} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
        <Button
          label="Send"
          pill
          fullWidth
          loading={sending}
          disabled={sending || adding || !message.trim()}
          onPress={() => void submit()}
        />
        <Text style={styles.note}>
          We also receive your account email, app version and device model. We may email you about this.
        </Text>
      </ScrollView>
    </NativeSheet>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    body: { paddingHorizontal: 20, paddingTop: 6, paddingBottom: 28, gap: 14 },
    input: {
      minHeight: 140,
      maxHeight: 260,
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
    prompt: {
      position: "absolute",
      top: 12,
      left: 14,
      right: 14,
      fontSize: 16,
      lineHeight: 22,
      color: colors.fgPlaceholder,
    },
    shots: { flexDirection: "row", gap: 12 },
    shot: {
      width: 72,
      height: 96,
      borderRadius: 10,
      // Pictures of this app would otherwise blend into the sheet.
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.lineStrong,
      backgroundColor: colors.bgActive,
    },
    remove: {
      position: "absolute",
      top: -6,
      right: -6,
      width: 22,
      height: 22,
      borderRadius: 11,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.fgPrimary,
    },
    note: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary, textAlign: "center" },
    error: { fontSize: 14, lineHeight: 19, color: colors.fgError },
  });
}
