import type { ReplyRating } from "@deephaus/shared";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeInDown } from "react-native-reanimated";
import { AgentReply } from "@/components/create/chat/agent-reply";
import { ChatTasks } from "@/components/create/chat/chat-tasks";
import { Icon, type IconName } from "@/components/ui/icon";
import { latestAgentMessage, type ChatMessage, type ChatTask } from "@/lib/create-chat";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/** The web's Remix icon names for attachments, as the phone's icons. */
function sourceIcon(icon: string): IconName {
  if (/youtube/.test(icon)) return "youtube";
  if (/link|global|earth/.test(icon)) return "earth";
  if (/image/.test(icon)) return "image";
  if (/list/.test(icon)) return "list";
  if (/quote/.test(icon)) return "textSnippet";
  return "document";
}

/**
 * The Create conversation, top to bottom, like Claude's iOS chat: your
 * messages in grey bubbles on the right, replies as plain text on the page.
 */
export function ChatThread({
  messages,
  tasks,
  deckId,
  deckTitle,
  busy,
  undoing,
  onUndo,
  onRate,
  onSuggestion,
  onGenerateOutline,
  onStopTask,
  onContinueTask,
  onOpenUsage,
}: {
  messages: ChatMessage[];
  tasks: ReadonlyMap<string, ChatTask>;
  deckId: string;
  deckTitle: string;
  busy: boolean;
  undoing: boolean;
  onUndo: (replyId: string) => void;
  onRate: (replyId: string, rating: ReplyRating) => void;
  onSuggestion: (text: string) => void;
  onGenerateOutline: (replyId: string, picked: number[]) => void;
  onStopTask: (taskId: string) => void;
  /** Carry on a run that ended with sections unwritten. */
  onContinueTask?: (taskId: string) => void;
  /** Open the plan and usage screen. */
  onOpenUsage?: () => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const latest = latestAgentMessage(messages);
  // Messages on the page when it opened don't animate in again.
  const seen = useRef(new Set(messages.map((message) => message.id)));
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      for (const message of messages) seen.current.add(message.id);
    });
    return () => cancelAnimationFrame(id);
  }, [messages]);

  return (
    <View style={styles.thread}>
      {messages.map((message) => {
        const animate = !seen.current.has(message.id);
        if (message.role === "user") {
          return (
            <Animated.View
              key={message.id}
              entering={animate ? FadeInDown.duration(320).springify().damping(20) : undefined}
              style={styles.sent}
            >
              {message.sources.map((source, i) => (
                <View key={i} style={styles.attachment}>
                  <Icon name={sourceIcon(source.icon)} size={15} color={colors.fgSecondary} />
                  <Text style={styles.attachmentText} numberOfLines={1}>
                    {source.label}
                  </Text>
                </View>
              ))}
              {message.scope ? <Text style={styles.scope}>{message.scope}</Text> : null}
              {message.text ? (
                <Text style={styles.sentText} selectable>
                  {message.text}
                </Text>
              ) : null}
            </Animated.View>
          );
        }
        let body: ReactNode = null;
        if (message.kind === "agent") {
          body = (
            <AgentReply
              message={message}
              latest={latest?.id === message.id}
              busy={busy}
              undoing={undoing}
              onUndo={() => onUndo(message.id)}
              onRate={(rating) => onRate(message.id, rating)}
              onSuggestion={onSuggestion}
              onGenerateOutline={(picked) => onGenerateOutline(message.id, picked)}
            />
          );
        } else if (message.kind === "tasks") {
          body = (
            <ChatTasks
              taskIds={message.taskIds}
              tasks={tasks}
              labels={message.labels}
              topic={message.topic}
              deckId={deckId}
              deckTitle={deckTitle}
              onStop={onStopTask}
              onContinue={onContinueTask}
              onOpenUsage={onOpenUsage}
            />
          );
        } else if (message.kind === "note") {
          body = <Text style={[styles.note, message.tone === "error" ? styles.noteError : null]}>{message.text}</Text>;
        } else if (message.kind === "edit") {
          // Edits made on the web before the assistant took them over.
          body = (
            <Text style={message.status === "error" ? styles.noteError : styles.note}>
              {message.status === "error"
                ? (message.error ?? "The edit failed.")
                : message.status === "running"
                  ? `Editing ${message.scopeLabel}…`
                  : `Updated ${message.updated ?? 0} ${message.updated === 1 ? "card" : "cards"}${message.summary ? `. ${message.summary}` : ""}`}
            </Text>
          );
        }
        return (
          <Animated.View key={message.id} entering={animate ? FadeIn.duration(260).delay(120) : undefined}>
            {body}
          </Animated.View>
        );
      })}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    thread: { gap: 22 },
    sent: {
      alignSelf: "flex-end",
      maxWidth: "84%",
      gap: 6,
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderRadius: 20,
      backgroundColor: colors.bgSunken,
    },
    sentText: { fontSize: 16, lineHeight: 22, color: colors.fgPrimary },
    attachment: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 1 },
    attachmentText: { flexShrink: 1, fontSize: 14, lineHeight: 19, color: colors.fgSecondary },
    scope: { fontSize: 13, lineHeight: 17, color: colors.fgTertiary },
    note: { fontSize: 14, lineHeight: 20, color: colors.fgTertiary },
    noteError: { fontSize: 14, lineHeight: 20, color: colors.fgError },
  });
}
