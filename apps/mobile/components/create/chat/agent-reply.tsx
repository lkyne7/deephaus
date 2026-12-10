import { agentChangesText, cutShortStep, endedMidStep, pastTenseStep, summarizeSteps, type ReplyRating } from "@deephaus/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Animated, Easing, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ChatText } from "@/components/create/chat/chat-text";
import { ReplySources } from "@/components/create/chat/reply-sources";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "@/components/ui/icon";
import { copyText } from "@/lib/clipboard";
import { replyChips, webOnlyNote, type AgentMessage } from "@/lib/create-chat";
import { haptics } from "@/lib/haptics";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/** A gentle pulse, for whatever is happening right now. */
function usePulse() {
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 800, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 800, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  return pulse;
}

/** A pulsing spark while the reply is being thought about, like Claude's. */
function Thinking({ styles, colors }: { styles: Styles; colors: ThemeColors }) {
  const pulse = usePulse();
  return (
    <View style={styles.thinking} accessibilityRole="progressbar" accessibilityLabel="Thinking">
      <Animated.View
        style={{
          opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] }),
          transform: [
            { scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1.05] }) },
            { rotate: pulse.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "20deg"] }) },
          ],
        }}
      >
        <Icon name="sparkles" size={16} color={colors.accent} />
      </Animated.View>
      <Text style={styles.muted}>Thinking…</Text>
    </View>
  );
}

/**
 * The steps a reply took, as one line like Claude's: what it's doing now
 * while it works, then a summary that opens into the full list.
 */
function AgentSteps({
  steps,
  running,
  cutShort,
  styles,
  colors,
}: {
  steps: string[];
  running: boolean;
  /** The reply ended before its last step did. */
  cutShort: boolean;
  styles: Styles;
  colors: ThemeColors;
}) {
  const [open, setOpen] = useState(false);
  const pulse = usePulse();
  if (steps.length === 0) return null;
  if (running) {
    return (
      <View style={styles.stepsLine} accessibilityLiveRegion="polite">
        <ActivityIndicator size="small" color={colors.fgTertiary} />
        <Animated.Text
          style={[styles.stepsText, { opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] }) }]}
          numberOfLines={1}
        >
          {steps[steps.length - 1]}
        </Animated.Text>
      </View>
    );
  }
  return (
    <View style={styles.steps}>
      <Pressable
        style={({ pressed }) => [styles.stepsLine, pressed ? styles.pressedText : null]}
        onPress={() => {
          haptics.selection();
          setOpen((value) => !value);
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        hitSlop={6}
      >
        <Text style={styles.stepsText} numberOfLines={open ? undefined : 1}>
          {summarizeSteps(steps, { cutShort })}
        </Text>
        <Icon
          name="arrowDown"
          size={12}
          color={colors.fgTertiary}
          style={open ? { transform: [{ rotate: "180deg" }] } : undefined}
        />
      </Pressable>
      {open ? (
        <View style={styles.stepsList}>
          {steps.map((step, i) => (
            <View key={i} style={styles.stepRow}>
              <View style={styles.stepDot} />
              <Text style={styles.stepText}>
                {cutShort && i === steps.length - 1 ? cutShortStep(step) : pastTenseStep(step)}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** A source's sections to tick and send to generation, as on the web. */
function OutlineChecklist({
  message,
  busy,
  onGenerate,
  styles,
  colors,
}: {
  message: AgentMessage;
  busy: boolean;
  onGenerate: (picked: number[]) => void;
  styles: Styles;
  colors: ThemeColors;
}) {
  const outline = message.outline!;
  const sent = useMemo(() => new Set(message.outlineGenerated ?? []), [message.outlineGenerated]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const open = outline.sections.map((_, i) => i).filter((i) => !sent.has(i));
  const allPicked = open.length > 0 && open.every((i) => picked.has(i));
  const cards = [...picked].reduce((sum, i) => sum + (outline.sections[i]?.cards ?? 0), 0);

  const toggle = (index: number) => {
    haptics.selection();
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  return (
    <View style={styles.outline}>
      <View style={styles.outlineHead}>
        <Text style={styles.outlineTitle} numberOfLines={1}>
          {outline.sourceTitle}
        </Text>
        {open.length > 1 ? (
          <Pressable
            onPress={() => {
              haptics.selection();
              setPicked(allPicked ? new Set() : new Set(open));
            }}
            hitSlop={8}
            accessibilityRole="button"
          >
            <Text style={styles.link}>{allPicked ? "Clear" : "Select all"}</Text>
          </Pressable>
        ) : null}
      </View>
      <ScrollView style={styles.outlineList} nestedScrollEnabled>
        {outline.sections.map((section, i) => {
          const done = sent.has(i);
          const on = done || picked.has(i);
          return (
            <Pressable
              key={i}
              disabled={done}
              onPress={() => toggle(i)}
              style={({ pressed }) => [styles.section, i > 0 ? styles.divider : null, pressed ? styles.pressed : null]}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on, disabled: done }}
            >
              <View style={[styles.box, on ? styles.boxOn : null, done ? styles.boxDone : null]}>
                {on ? <Icon name="check" size={13} color={colors.white} /> : null}
              </View>
              <View style={styles.sectionText}>
                <Text style={[styles.sectionTitle, done ? styles.sectionDone : null]} numberOfLines={2}>
                  {section.title}
                </Text>
                <Text style={styles.sectionMeta} numberOfLines={1}>
                  {[section.where, done ? "Sent" : `~${section.cards} cards`].filter(Boolean).join(" · ")}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
      {open.length > 0 ? (
        <Button
          size="sm"
          pill
          label={
            picked.size === 0
              ? "Pick sections to make cards"
              : `Make ~${cards} cards from ${picked.size} ${picked.size === 1 ? "section" : "sections"}`
          }
          disabled={picked.size === 0 || busy}
          onPress={() => {
            onGenerate([...picked].sort((a, b) => a - b));
            setPicked(new Set());
          }}
        />
      ) : null}
    </View>
  );
}

function ActionButton({
  icon,
  label,
  onPress,
  styles,
  color,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  styles: Styles;
  color: string;
}) {
  return (
    <Pressable
      style={({ pressed }) => [styles.action, pressed ? styles.pressed : null]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={4}
    >
      <Icon name={icon} size={16} color={color} />
    </Pressable>
  );
}

/** Copy and thumbs under a finished reply, as in Claude's app. */
function ReplyActions({
  message,
  onRate,
  styles,
  colors,
}: {
  message: AgentMessage;
  onRate: (rating: ReplyRating) => void;
  styles: Styles;
  colors: ThemeColors;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  const rating = message.feedback?.rating;
  return (
    <View style={styles.actions}>
      {message.text.trim() ? (
        <ActionButton
          icon={copied ? "check" : "copy"}
          label={copied ? "Copied" : "Copy"}
          styles={styles}
          color={colors.fgTertiary}
          onPress={() => {
            void copyText(message.text.trim()).then((result) => {
              if (result !== "copied") return;
              haptics.selection();
              setCopied(true);
            });
          }}
        />
      ) : null}
      <ActionButton
        icon={rating === "up" ? "thumbsUpFill" : "thumbsUp"}
        label={rating === "up" ? "Remove good response" : "Good response"}
        styles={styles}
        color={rating === "up" ? colors.fgPrimary : colors.fgTertiary}
        onPress={() => onRate("up")}
      />
      <ActionButton
        icon={rating === "down" ? "thumbsDownFill" : "thumbsDown"}
        label={rating === "down" ? "Remove bad response" : "Bad response"}
        styles={styles}
        color={rating === "down" ? colors.fgPrimary : colors.fgTertiary}
        onPress={() => onRate("down")}
      />
    </View>
  );
}

/**
 * One reply from the card assistant, like a turn in Claude's iOS app: the
 * steps line, the answer in plain sans-serif, its sources, what changed with
 * Undo, an outline to pick from, then copy, thumbs and suggested replies.
 */
export function AgentReply({
  message,
  latest,
  busy,
  undoing,
  onUndo,
  onRate,
  onSuggestion,
  onGenerateOutline,
}: {
  message: AgentMessage;
  /** The newest reply: only it offers suggested replies. */
  latest: boolean;
  /** Something is running, so new requests wait. */
  busy: boolean;
  undoing: boolean;
  onUndo: () => void;
  onRate: (rating: ReplyRating) => void;
  onSuggestion: (text: string) => void;
  onGenerateOutline: (picked: number[]) => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const running = message.status === "running";
  const changes = agentChangesText(message.changes);
  const text = message.text.trim();
  const suggestions = latest && !busy && message.status === "done" ? replyChips(message) : [];
  const elsewhere = running ? null : webOnlyNote(message);

  return (
    <View style={styles.reply}>
      <AgentSteps
        steps={message.steps}
        running={running && !text}
        cutShort={endedMidStep(message)}
        styles={styles}
        colors={colors}
      />
      {running && !text && message.steps.length === 0 ? <Thinking styles={styles} colors={colors} /> : null}
      {text ? <ChatText text={message.text} /> : null}
      {!running ? <ReplySources sources={message.sources} /> : null}
      {message.status === "error" && message.error ? (
        <View style={styles.error}>
          <Icon name="warning" size={15} color={colors.fgError} />
          <Text style={styles.errorText}>{message.error}</Text>
        </View>
      ) : null}
      {message.stopped ? <Text style={styles.muted}>You stopped this reply.</Text> : null}
      {changes && !running ? (
        <View style={styles.changes}>
          <Icon name={message.undone ? "undo" : "checkCircle"} size={15} color={message.undone ? colors.fgTertiary : colors.accent} />
          <Text style={[styles.changesText, message.undone ? styles.undone : null]}>
            {message.undone ? `Undone: ${changes.charAt(0).toLowerCase()}${changes.slice(1)}` : changes}
          </Text>
          {message.canUndo && !message.undone ? (
            <Pressable
              onPress={onUndo}
              disabled={undoing}
              hitSlop={8}
              accessibilityRole="button"
              style={({ pressed }) => [styles.undo, pressed ? styles.pressed : null]}
            >
              {undoing ? <ActivityIndicator size="small" color={colors.fgSecondary} /> : <Text style={styles.undoText}>Undo</Text>}
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {elsewhere ? <Text style={styles.muted}>{elsewhere}</Text> : null}
      {message.outline && !running ? (
        <OutlineChecklist message={message} busy={busy} onGenerate={onGenerateOutline} styles={styles} colors={colors} />
      ) : null}
      {!running && message.status !== "error" ? (
        <ReplyActions message={message} onRate={onRate} styles={styles} colors={colors} />
      ) : null}
      {suggestions.length > 0 ? (
        <View style={styles.chips}>
          {suggestions.map((suggestion) => (
            <Pressable
              key={suggestion}
              onPress={() => {
                haptics.light();
                onSuggestion(suggestion);
              }}
              style={({ pressed }) => [styles.chip, pressed ? styles.pressed : null]}
              accessibilityRole="button"
            >
              <Text style={styles.chipText}>{suggestion}</Text>
              <Icon name="arrowUp" size={13} color={colors.fgTertiary} />
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

type Styles = ReturnType<typeof createStyles>;

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    reply: { gap: 10 },
    muted: { fontSize: 14, lineHeight: 20, color: colors.fgTertiary },
    thinking: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2 },
    steps: { gap: 8 },
    stepsLine: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", maxWidth: "100%" },
    stepsText: { flexShrink: 1, fontSize: 14, lineHeight: 20, color: colors.fgTertiary },
    stepsList: { gap: 6, paddingLeft: 2, borderLeftWidth: 1, borderLeftColor: colors.line, marginLeft: 3 },
    stepRow: { flexDirection: "row", alignItems: "flex-start", gap: 8, paddingLeft: 10 },
    stepDot: { width: 4, height: 4, borderRadius: 2, marginTop: 8, backgroundColor: colors.fgQuaternary },
    stepText: { flex: 1, fontSize: 14, lineHeight: 20, color: colors.fgSecondary },
    pressedText: { opacity: 0.6 },
    error: { flexDirection: "row", gap: 8, alignItems: "flex-start" },
    errorText: { flex: 1, fontSize: 14, lineHeight: 20, color: colors.fgError },
    changes: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingVertical: 8,
      paddingLeft: 12,
      paddingRight: 6,
      borderRadius: 12,
      backgroundColor: colors.bgSunken,
    },
    changesText: { flex: 1, fontSize: 14, lineHeight: 19, color: colors.fgPrimary },
    undone: { color: colors.fgTertiary },
    undo: { minWidth: 52, height: 30, paddingHorizontal: 10, borderRadius: 15, alignItems: "center", justifyContent: "center" },
    undoText: { fontSize: 14, fontWeight: "600", color: colors.fgPrimary },
    outline: {
      gap: 10,
      padding: 12,
      borderRadius: 16,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.lineStrong,
      backgroundColor: colors.bgSurface,
    },
    outlineHead: { flexDirection: "row", alignItems: "center", gap: 10 },
    outlineTitle: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: "600", color: colors.fgPrimary },
    outlineList: { maxHeight: 320 },
    link: { fontSize: 14, fontWeight: "500", color: colors.accentInk },
    section: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 },
    divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
    box: {
      width: 22,
      height: 22,
      borderRadius: 6,
      borderWidth: 1.5,
      borderColor: colors.lineStrong,
      alignItems: "center",
      justifyContent: "center",
    },
    boxOn: { backgroundColor: colors.accent, borderColor: colors.accent },
    boxDone: { opacity: 0.45 },
    sectionText: { flex: 1, minWidth: 0, gap: 1 },
    sectionTitle: { fontSize: 15, lineHeight: 20, color: colors.fgPrimary },
    sectionDone: { color: colors.fgTertiary },
    sectionMeta: { fontSize: 13, lineHeight: 17, color: colors.fgTertiary },
    actions: { flexDirection: "row", marginLeft: -7 },
    action: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
    pressed: { backgroundColor: colors.bgSunken },
    chips: { gap: 8, alignItems: "flex-start" },
    chip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      maxWidth: "100%",
      paddingHorizontal: 14,
      paddingVertical: 9,
      borderRadius: 18,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.lineStrong,
    },
    chipText: { flexShrink: 1, fontSize: 15, lineHeight: 20, color: colors.fgPrimary },
  });
}
