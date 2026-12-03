import { router, useFocusEffect, useLocalSearchParams, useNavigation } from "expo-router";
import { DrawerActions } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Keyboard, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { BackgroundTasksBanner } from "@/components/background-tasks-banner";
import { ComposerDock, KeyboardContainer, useComposerLift } from "@/components/create/composer-dock";
import { CreateComposer } from "@/components/create/create-composer";
import { CreateRunView, type CreateThreadItem } from "@/components/create/create-run-view";
import { MENU_DECK_NAME_CHARS, useCreateComposer } from "@/components/create/use-create-composer";
import { OfflineNotice } from "@/components/offline-notice";
import { BrandMark } from "@/components/ui/brand-mark";
import { Icon, type IconName } from "@/components/ui/icon";
import { ScreenHeader, type ScreenHeaderAction } from "@/components/ui/screen-header";
import { useBackgroundTasks } from "@/lib/background-tasks-context";
import { truncateTitle } from "@/lib/create-input";
import {
  findRunByTask,
  removeCreateRun,
  takeCreateHandoff,
  updateCreateRun,
  useCreateHandoffPending,
  useCreateRuns,
  useStartCreateRun,
  type CreateHandoff,
} from "@/lib/create-runs";
import { serifFont } from "@/lib/fonts";
import { friendlyError } from "@/lib/friendly-error";
import { haptics } from "@/lib/haptics";
import { openDeck } from "@/lib/sections";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/** A message that's been sent but whose run hasn't started yet. */
type Pending = Pick<CreateHandoff, "text" | "file">;

function sourceCaption(label: string, finishedAt: number): string {
  const made = new Date(finishedAt);
  const when =
    made.toDateString() === new Date().toDateString()
      ? made.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : made.toLocaleDateString([], { month: "short", day: "numeric" });
  return label ? `${label} · ${when}` : `Earlier · ${when}`;
}

/**
 * Create, its own area as on the web: a page per deck where you send a topic,
 * notes, a link or a file and watch the cards arrive, like a chat with
 * Claude. Home's composer hands its message here on send; the composer sits
 * in the same place on both pages, so only the page above it changes.
 */
export default function CreateScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const navigation = useNavigation();
  const params = useLocalSearchParams<{
    deck?: string;
    deckName?: string;
    fresh?: string;
    retry?: string;
  }>();
  const composer = useCreateComposer({ base: "/create" });
  const { composerRef, deck, setDeck, setDraft, setFile, clear } = composer;
  const { liftStyle, roomStyle, bottomRoom } = useComposerLift();
  const runs = useCreateRuns();
  const startRun = useStartCreateRun();
  const handoffPending = useCreateHandoffPending();
  const { tasks, recentRuns, dismissTask, recheckTask } = useBackgroundTasks();
  const [pending, setPending] = useState<Pending | null>(null);
  const [sending, setSending] = useState(false);
  const focused = useRef(false);
  // Messages already on the page when it opened don't animate in again.
  const seenRuns = useRef(new Set(runs.map((run) => run.id)));
  const scroll = useRef<ScrollView>(null);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      return () => {
        focused.current = false;
      };
    }, []),
  );

  const send = useCallback(
    async (message: CreateHandoff) => {
      setPending({ text: message.text.trim(), file: message.file });
      setSending(true);
      try {
        const run = await startRun(message);
        if (run) setDeck({ id: run.deckId, title: run.deckTitle });
      } catch (error) {
        // Put it back, so nothing typed is lost.
        setDraft(message.text);
        setFile(message.file);
        Alert.alert("Could not start", friendlyError(error));
      } finally {
        setPending(null);
        setSending(false);
      }
    },
    [setDeck, setDraft, setFile, startRun],
  );

  // Home sent a message: start it here, aimed where Home's composer was. The
  // composer starts empty, as Home's is now, rather than showing a draft left
  // here from before.
  useEffect(() => {
    if (!handoffPending) return;
    const handoff = takeCreateHandoff();
    if (!handoff) return;
    clear();
    setDeck(handoff.deck);
    void send(handoff);
  }, [handoffPending, send, setDeck, clear]);

  // Puts a failed run's message back in the composer, aimed at the same deck.
  // The phone may have given up on a run the server is still working on, or
  // has since finished: sending it again would make the cards twice.
  const retry = useCallback(
    async (taskId: string) => {
      if (await recheckTask(taskId).catch(() => false)) return;
      const run = findRunByTask(taskId);
      const task = tasks.find((item) => item.id === taskId);
      dismissTask(taskId);
      if (run) {
        removeCreateRun(run.id);
        setDeck({ id: run.deckId, title: run.deckTitle });
        setDraft(run.text);
        setFile(run.file);
      } else if (task?.projectId) {
        setDeck({ id: task.projectId, title: task.deckName ?? "Deck" });
      }
      setTimeout(() => composerRef.current?.focus(), 250);
    },
    [composerRef, dismissTask, recheckTask, setDeck, setDraft, setFile, tasks],
  );

  // The sidebar, Home and deck pages link here: start fresh, open a deck's
  // page, or retry a run. Each link is handled once, then cleared.
  useEffect(() => {
    if (!params.fresh && !params.deck && !params.retry) return;
    navigation.dispatch(DrawerActions.closeDrawer());
    if (params.retry) {
      retry(params.retry);
    } else if (params.fresh) {
      setDeck(null);
      clear();
      setTimeout(() => composerRef.current?.focus(), 350);
    } else if (params.deck) {
      setDeck({ id: params.deck, title: params.deckName ?? "Deck" });
    }
    router.setParams({ fresh: undefined, deck: undefined, deckName: undefined, retry: undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.fresh, params.deck, params.retry]);

  // Keep each run's outcome once its task finishes, since Home clears
  // finished tasks from the list once it has shown them.
  useEffect(() => {
    for (const run of runs) {
      if (run.result) continue;
      const task = tasks.find((item) => item.id === run.taskId);
      if (task && (task.status === "ready" || task.status === "failed")) {
        if (task.status === "ready" && (task.cardsAdded ?? 0) > 0 && focused.current) haptics.success();
        updateCreateRun(run.id, {
          result: {
            status: task.status,
            cardsAdded: task.cardsAdded ?? 0,
            jobId: task.jobId,
            error: task.error,
          },
        });
      } else if (!task) {
        const recent = recentRuns[run.deckId];
        if (recent?.taskId === run.taskId) {
          updateCreateRun(run.id, {
            result: { status: "ready", cardsAdded: recent.cardsAdded, jobId: recent.jobId },
          });
        }
      }
    }
  }, [recentRuns, runs, tasks]);

  // The open deck's page: its last run made elsewhere, runs still going that
  // were started elsewhere (a deck page, before a restart), then what was
  // sent here, oldest first.
  const thread = useMemo<CreateThreadItem[]>(() => {
    if (!deck) return [];
    const own = runs.filter((run) => run.deckId === deck.id);
    const known = new Set(own.map((run) => run.taskId));
    const elsewhere: CreateThreadItem[] = tasks
      .filter((task) => task.kind === "generation" && task.projectId === deck.id && !known.has(task.id))
      .map((task) => ({
        id: task.id,
        taskId: task.id,
        deckId: deck.id,
        deckTitle: task.deckName ?? deck.title,
        text: "",
        file: null,
        sentAt: task.createdAt,
        caption: task.title,
      }));
    for (const item of elsewhere) known.add(item.taskId);
    const recent = recentRuns[deck.id];
    const earlier: CreateThreadItem[] =
      recent && !known.has(recent.taskId)
        ? [
            {
              id: recent.taskId,
              taskId: recent.taskId,
              deckId: deck.id,
              deckTitle: deck.title,
              text: "",
              file: null,
              sentAt: recent.finishedAt,
              caption: sourceCaption(recent.sourceLabel, recent.finishedAt),
              result: { status: "ready", cardsAdded: recent.cardsAdded, jobId: recent.jobId },
            },
          ]
        : [];
    return [...earlier, ...elsewhere, ...own].sort((a, b) => a.sentAt - b.sentAt);
  }, [deck, recentRuns, runs, tasks]);

  useEffect(() => {
    // Mark after the frame that drew them, so new ones animate once.
    const id = requestAnimationFrame(() => {
      for (const item of thread) seenRuns.current.add(item.id);
    });
    return () => cancelAnimationFrame(id);
  }, [thread]);

  function dismiss(item: CreateThreadItem) {
    dismissTask(item.taskId);
    removeCreateRun(item.id);
  }

  function sendFromComposer() {
    if (!composer.canSend || sending) return;
    if (!composer.ready) {
      haptics.light();
      return;
    }
    haptics.medium();
    const message: CreateHandoff = {
      text: composer.draft,
      file: composer.file,
      deck,
      options: composer.options,
    };
    Keyboard.dismiss();
    clear();
    void send(message);
  }

  function startOver() {
    haptics.light();
    setDeck(null);
    clear();
    setTimeout(() => composerRef.current?.focus(), 250);
  }

  const empty = thread.length === 0 && !pending;
  const placeholder = composer.file
    ? "Anything to focus on? (optional)"
    : deck
      ? `Add more to ${truncateTitle(deck.title, MENU_DECK_NAME_CHARS)}`
      : "Make cards from a topic, notes or a link";

  const actions: ScreenHeaderAction[] = [];
  if (deck) {
    actions.push({
      id: "deck",
      icon: "layers",
      sfIcon: "rectangle.stack",
      label: "Open deck",
      onPress: () => openDeck(deck.id),
    });
  }
  if (deck || !empty) {
    actions.push({
      id: "new",
      icon: "pencil",
      sfIcon: "square.and.pencil",
      label: "Start a new deck",
      onPress: startOver,
    });
  }

  const startRow = (icon: IconName, label: string, onPress: () => void) => (
    <Pressable
      key={label}
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [styles.startRow, pressed && styles.pressed]}
    >
      <Icon name={icon} size={20} color={colors.fgTertiary} />
      <Text style={styles.startRowLabel} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );

  return (
    <View style={styles.root}>
      <ScreenHeader sidebar title={deck ? truncateTitle(deck.title, 28) : "Create"} actions={actions} />
      <KeyboardContainer>
        {/* The page shrinks above the keyboard rather than sliding under the
            title, so the newest message stays just over the composer. */}
        <Animated.View style={[styles.scroll, roomStyle]}>
          <ScrollView
            ref={scroll}
            style={styles.scroll}
            onLayout={() => {
              if (!empty) scroll.current?.scrollToEnd({ animated: false });
            }}
            contentContainerStyle={styles.content}
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}
          >
            {empty ? (
              <Animated.View entering={FadeIn.duration(240)} style={styles.empty}>
                <View style={styles.greeting}>
                  {deck ? null : <BrandMark size={34} />}
                  <Text style={styles.hero}>
                    {deck ? `Add to ${deck.title}` : "What are we studying today?"}
                  </Text>
                  <Text style={styles.intro}>
                    {deck
                      ? "Send a topic, your notes, a link or a file, and Dekki adds the cards to this deck."
                      : "Give Dekki a topic, your notes, a link or a file, and it makes the flashcards."}
                  </Text>
                </View>
                <View>
                  {startRow("pencil", "Write a card by hand", composer.startHandwritten)}
                  {deck
                    ? startRow("layers", "Open the deck", () => openDeck(deck.id))
                    : startRow("download", "Bring decks from Anki or Quizlet", () =>
                        router.push("/create/import"),
                      )}
                  {deck
                    ? null
                    : startRow("community", "Browse decks from the community", () =>
                        router.navigate("/community"),
                      )}
                </View>
              </Animated.View>
            ) : (
              <View style={styles.thread}>
                {thread.map((item) => (
                  <CreateRunView
                    key={item.id}
                    item={item}
                    task={tasks.find((task) => task.id === item.taskId)}
                    animate={!seenRuns.current.has(item.id)}
                    onRetry={() => retry(item.taskId)}
                    onDismiss={() => dismiss(item)}
                  />
                ))}
                {pending ? (
                  <CreateRunView
                    key="pending"
                    item={{
                      id: "pending",
                      taskId: "",
                      deckId: deck?.id ?? "",
                      deckTitle: deck?.title ?? "",
                      text: pending.text,
                      file: pending.file,
                      sentAt: Date.now(),
                    }}
                    task={undefined}
                    animate
                    onRetry={() => undefined}
                    onDismiss={() => undefined}
                  />
                ) : null}
              </View>
            )}
          </ScrollView>
        </Animated.View>

        <ComposerDock bottomRoom={bottomRoom} liftStyle={liftStyle}>
          {!composer.online ? <OfflineNotice feature="AI card generation" /> : null}
          {/* Cards being made show on the page, so the banner leaves them out. */}
          <BackgroundTasksBanner hideKinds={["generation"]} />
          <CreateComposer
            ref={composerRef}
            {...composer.composerProps}
            placeholder={placeholder}
            onSend={sendFromComposer}
            sending={sending}
          />
        </ComposerDock>
      </KeyboardContainer>
      {composer.sheets}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bgCanvas },
    scroll: { flex: 1 },
    content: {
      flexGrow: 1,
      justifyContent: "flex-end",
      paddingHorizontal: 20,
      paddingTop: 12,
      paddingBottom: 16,
    },
    empty: { gap: 16 },
    greeting: { gap: 14 },
    hero: {
      ...serifFont(),
      fontSize: 30,
      lineHeight: 36,
      letterSpacing: -0.45,
      color: colors.fgPrimary,
    },
    intro: { fontSize: 15, lineHeight: 20, color: colors.fgSecondary },
    startRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      minHeight: 52,
      borderBottomColor: colors.line,
      borderBottomWidth: StyleSheet.hairlineWidth,
    },
    startRowLabel: { flex: 1, minWidth: 0, fontSize: 15, lineHeight: 20, color: colors.fgPrimary },
    thread: { gap: 28 },
    pressed: { opacity: 0.6 },
  });
}
