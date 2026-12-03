import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { ReadyBlock } from "@/components/create/create-run-view";
import { MakingRing } from "@/components/home/up-next";
import { Icon } from "@/components/ui/icon";
import { formatElapsed, generationPhaseText, taskLine, type ChatTask } from "@/lib/create-chat";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/** Seconds since a run started, ticking while it runs. */
function useElapsed(startedAt: number | undefined, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return startedAt ? now - startedAt : 0;
}

/**
 * A run making cards, as a card in the chat like the web's: what it's doing,
 * a timer, a bar, the cards so far, and Stop, which keeps what's made.
 */
function GenerationProgress({
  task,
  label,
  onStop,
  styles,
  colors,
}: {
  task: ChatTask;
  label: string;
  onStop?: () => void;
  styles: Styles;
  colors: ThemeColors;
}) {
  const elapsed = useElapsed(task.createdAt, true);
  const [stopping, setStopping] = useState(false);
  const progress = Math.max(4, Math.min(task.progress ?? 0, 100));
  const phase = generationPhaseText(task);
  const soFar = task.cardsAdded ?? 0;
  return (
    <View
      style={styles.progress}
      accessible
      accessibilityLabel={`Making cards${label ? ` from ${label}` : ""}. ${phase}. ${soFar} so far.`}
      accessibilityLiveRegion="polite"
    >
      <View style={styles.progressHead}>
        <MakingRing progress={task.progress ?? 0} />
        <View style={styles.progressText}>
          <Text style={styles.progressTitle} numberOfLines={1}>
            {label ? `Making cards from ${label}` : "Making cards"}
          </Text>
          <Text style={styles.progressDetail} numberOfLines={1}>
            {phase}
            {task.createdAt ? ` · ${formatElapsed(elapsed)}` : ""}
          </Text>
        </View>
        {onStop ? (
          <Pressable
            onPress={() => {
              setStopping(true);
              onStop();
            }}
            disabled={stopping}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Stop making cards"
            style={({ pressed }) => [styles.stop, pressed ? styles.pressed : null]}
          >
            {stopping ? (
              <ActivityIndicator size="small" color={colors.fgSecondary} />
            ) : (
              <>
                <View style={[styles.stopSquare, { backgroundColor: colors.fgPrimary }]} />
                <Text style={styles.stopText}>Stop</Text>
              </>
            )}
          </Pressable>
        ) : null}
      </View>
      <View style={styles.bar}>
        <View style={[styles.barFill, { width: `${progress}%` }]} />
      </View>
      {soFar > 0 ? (
        <Text style={styles.soFar}>
          {soFar} {soFar === 1 ? "card" : "cards"} so far
        </Text>
      ) : null}
    </View>
  );
}

/**
 * The runs a message started, each as live progress while it works, then
 * what it came to: the cards made (with a preview), a stop, or an error.
 */
export function ChatTasks({
  taskIds,
  tasks,
  labels,
  topic,
  deckId,
  deckTitle,
  onStop,
}: {
  taskIds: string[];
  tasks: ReadonlyMap<string, ChatTask>;
  labels?: Record<string, string>;
  topic?: boolean;
  deckId: string;
  deckTitle: string;
  onStop: (taskId: string) => void;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.list}>
      {taskIds.map((id) => {
        const task = tasks.get(id);
        if (!task) return null;
        const label = (labels?.[id] ?? (topic ? "" : task.title)).trim().replace(/[.…\s]+$/, "");
        if (task.status === "running") {
          return (
            <GenerationProgress
              key={id}
              task={task}
              label={task.kind === "generation" ? label : ""}
              onStop={task.jobId ? () => onStop(id) : undefined}
              styles={styles}
              colors={colors}
            />
          );
        }
        if (task.status === "ready" && task.kind === "generation" && !task.stopped && (task.cardsAdded ?? 0) > 0) {
          return (
            <ReadyBlock
              key={id}
              deckId={task.projectId ?? deckId}
              deckTitle={deckTitle}
              jobId={task.jobId}
              cardsAdded={task.cardsAdded ?? 0}
            />
          );
        }
        const line = taskLine(task, labels?.[id], topic);
        return (
          <View key={id} style={styles.line}>
            <Icon
              name={line.error ? "warning" : task.stopped ? "stop" : "checkCircle"}
              size={15}
              color={line.error ? colors.fgError : task.stopped ? colors.fgTertiary : colors.accent}
            />
            <Text style={[styles.lineText, line.error ? styles.lineError : null]}>{line.text}</Text>
          </View>
        );
      })}
    </View>
  );
}

type Styles = ReturnType<typeof createStyles>;

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    list: { gap: 12 },
    progress: {
      gap: 10,
      padding: 12,
      borderRadius: 16,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.lineStrong,
      backgroundColor: colors.bgSurface,
    },
    progressHead: { flexDirection: "row", alignItems: "center", gap: 12 },
    progressText: { flex: 1, minWidth: 0 },
    progressTitle: { fontSize: 15, lineHeight: 20, fontWeight: "600", color: colors.fgPrimary },
    progressDetail: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary, fontVariant: ["tabular-nums"] },
    stop: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      height: 30,
      minWidth: 64,
      justifyContent: "center",
      paddingHorizontal: 12,
      borderRadius: 15,
      backgroundColor: colors.bgSunken,
    },
    stopSquare: { width: 9, height: 9, borderRadius: 2 },
    stopText: { fontSize: 14, fontWeight: "500", color: colors.fgPrimary },
    pressed: { opacity: 0.6 },
    bar: { height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: colors.bgSunken },
    barFill: { height: 4, borderRadius: 2, backgroundColor: colors.accent },
    soFar: { fontSize: 13, lineHeight: 17, color: colors.fgSecondary },
    line: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
    lineText: { flex: 1, fontSize: 15, lineHeight: 21, color: colors.fgPrimary },
    lineError: { color: colors.fgError },
  });
}
