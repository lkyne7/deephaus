import type { GenerationSettings } from "@deephaus/shared";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { DrawerActions } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { BackgroundTasksBanner } from "@/components/background-tasks-banner";
import { ChatTasks } from "@/components/create/chat/chat-tasks";
import { ChatThread } from "@/components/create/chat/chat-thread";
import { FeedbackSheet } from "@/components/create/chat/feedback-sheet";
import { ComposerDock, KeyboardContainer, useComposerLift } from "@/components/create/composer-dock";
import { CreateComposer } from "@/components/create/create-composer";
import { useCreateChat } from "@/components/create/use-create-chat";
import { MENU_DECK_NAME_CHARS, useCreateComposer } from "@/components/create/use-create-composer";
import { OfflineNotice } from "@/components/offline-notice";
import { BrandMark } from "@/components/ui/brand-mark";
import { Icon, type IconName } from "@/components/ui/icon";
import { ScreenHeader, type ScreenHeaderAction } from "@/components/ui/screen-header";
import { api } from "@/lib/api";
import { useBackgroundTasks } from "@/lib/background-tasks-context";
import { classifyChatInput, pickResumeDeck, type ChatTask } from "@/lib/create-chat";
import { deckTitleFromInput, truncateTitle } from "@/lib/create-input";
import { readLastCreateDeck, rememberCreateDeck, setOpenCreateDeck } from "@/lib/create-last-deck";
import {
  findRunByTask,
  removeCreateRun,
  takeCreateHandoff,
  useCreateHandoffPending,
  useStartCreateRun,
  type CreateHandoff,
} from "@/lib/create-runs";
import { generationSettings } from "@/lib/create-options";
import { deckDisplayName } from "@/lib/deck-name";
import { serifFont } from "@/lib/fonts";
import { friendlyError } from "@/lib/friendly-error";
import { haptics } from "@/lib/haptics";
import { offlineData } from "@/lib/offline-data";
import { openDeck } from "@/lib/sections";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/** How close to the bottom still counts as following the newest message. */
const FOLLOW_SLACK = 80;
/** Pasted notes show this much in your message; the whole text is the source. */
const NOTES_PREVIEW_CHARS = 280;

function notesPreview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > NOTES_PREVIEW_CHARS ? `${flat.slice(0, NOTES_PREVIEW_CHARS - 1)}…` : flat;
}

/**
 * Create, its own area as on the web: a chat with Dekki's card assistant for
 * each deck, like Claude on iOS. Ask for cards on a topic, send notes, a link
 * or a file, or ask for changes ("shorten cards 3 to 8"); replies stream in,
 * with Stop, Undo and thumbs. The conversation is the web's, so a chat
 * started on one opens on the other. Home's composer hands its message here.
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
  const startRun = useStartCreateRun();
  const handoffPending = useCreateHandoffPending();
  const { tasks: liveTasks, dismissTask, recheckTask, stopGeneration } = useBackgroundTasks();
  const [sending, setSending] = useState(false);
  const [feedbackFor, setFeedbackFor] = useState<string | null>(null);
  const scroll = useRef<ScrollView>(null);
  const following = useRef(true);
  const deckRef = useRef(deck);
  deckRef.current = deck;

  const onRenamed = useCallback(
    (deckId: string, name: string) => {
      if (deckRef.current?.id === deckId) setDeck({ id: deckId, title: name });
    },
    [setDeck],
  );

  const chat = useCreateChat({
    deckId: deck?.id ?? null,
    deckTitle: deck?.title ?? "New deck",
    options: composer.options,
    onRenamed,
  });
  const chatRef = useRef(chat);
  chatRef.current = chat;

  // The open deck is the one to come back to.
  useEffect(() => {
    if (deck) rememberCreateDeck(deck);
    setOpenCreateDeck(deck?.id ?? null);
  }, [deck]);
  useEffect(() => () => setOpenCreateDeck(null), []);

  // Opening Create picks up the deck last open here, as on the web, unless a
  // link or Home's composer said where to go.
  const resumeChecked = useRef(false);
  const [resuming, setResuming] = useState(
    () => !params.fresh && !params.deck && !params.retry && !handoffPending,
  );
  useEffect(() => {
    if (resumeChecked.current) return;
    resumeChecked.current = true;
    if (params.fresh || params.deck || params.retry || handoffPending) return;
    void (async () => {
      const [last, projects] = await Promise.all([
        readLastCreateDeck(),
        offlineData.listProjects().catch(() => []),
      ]);
      const ids = new Set(projects.map((project) => project.id));
      const recentIds =
        last && ids.has(last.id)
          ? []
          : await api
              .getCreateRecents()
              .then(({ decks }) => decks.map((item) => item.id))
              .catch(() => []);
      const pick = pickResumeDeck(last?.id ?? null, ids, recentIds);
      setResuming(false);
      // Something was picked meanwhile; that wins.
      if (!pick || deckRef.current) return;
      const project = projects.find((item) => item.id === pick);
      setDeck({
        id: pick,
        title: project ? deckDisplayName(project.deck_name || project.name) : (last?.title ?? "Deck"),
      });
    })().catch(() => setResuming(false));
    // Once, as the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Send a message, routed as on the web: a file, link or long notes become
   * a source and a run; anything else goes to the assistant. With no deck
   * yet, one is made first and the assistant names it.
   */
  const send = useCallback(
    async (message: CreateHandoff) => {
      const text = message.text.trim();
      const route = message.file ? null : classifyChatInput(text);
      if (!message.file && !route) return;
      setSending(true);
      try {
        if (message.file || route !== "message") {
          const run = await startRun({ ...message, text });
          if (!run) return;
          setDeck({ id: run.deckId, title: run.deckTitle });
          const user = message.file
            ? { text, sources: [{ icon: "ri-file-text-line", label: message.file.name }] }
            : route === "notes"
              ? { text: notesPreview(text), sources: [{ icon: "ri-sticky-note-line", label: "Pasted notes" }] }
              : { text: "", sources: [{ icon: route === "youtube" ? "ri-youtube-line" : "ri-global-line", label: text }] };
          chatRef.current.whenLoaded(run.deckId, () => chatRef.current.addRun(user, run.taskId));
          return;
        }
        let deckId = message.deck?.id;
        let newDeck = false;
        if (!deckId) {
          const name = deckTitleFromInput("topic", text);
          // The deck keeps the composer's card options, as on the web: cards the
          // assistant writes itself follow the deck's, not the message's.
          const settings = generationSettings(message.options) as GenerationSettings;
          const project = await api.createProject({ name, deck_name: name, settings });
          deckId = project.id;
          newDeck = true;
          setDeck({ id: deckId, title: name });
        } else if (deckRef.current?.id !== deckId && message.deck) {
          setDeck(message.deck);
        }
        const target = deckId;
        following.current = true;
        chatRef.current.whenLoaded(target, () => {
          // Sent from Home while this deck's last reply is still going: it waits in the composer.
          if (chatRef.current.replying) {
            setDraft(message.text);
            return;
          }
          void chatRef.current.send(text, target, newDeck ? { newDeck: true } : {});
        });
      } catch (error) {
        // Put it back, so nothing typed is lost.
        setDraft(message.text);
        setFile(message.file);
        Alert.alert("Could not send", friendlyError(error));
      } finally {
        setSending(false);
      }
    },
    [setDeck, setDraft, setFile, startRun],
  );

  // Home sent a message: carry it on here, aimed where Home's composer was.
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
      const task = liveTasks.find((item) => item.id === taskId);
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
    [composerRef, dismissTask, recheckTask, setDeck, setDraft, setFile, liveTasks],
  );

  // The sidebar, Home and deck pages link here: start fresh, open a deck's
  // chat, or retry a run. Each link is handled once, then cleared.
  useEffect(() => {
    if (!params.fresh && !params.deck && !params.retry) return;
    navigation.dispatch(DrawerActions.closeDrawer());
    if (params.retry) {
      void retry(params.retry);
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

  // Runs for this deck started elsewhere (its deck page, the share sheet)
  // show live under the chat, so nothing running here is hidden.
  const elsewhere = useMemo(() => {
    if (!deck) return [] as ChatTask[];
    return liveTasks
      .filter(
        (task) =>
          task.kind === "generation" &&
          task.status === "running" &&
          task.projectId === deck.id &&
          !chat.tasks.has(task.id),
      )
      .map(
        (task): ChatTask => ({
          id: task.id,
          kind: task.kind,
          title: task.title,
          status: "running",
          cardsAdded: task.cardsAdded,
          progress: task.progress,
          phase: task.phase,
          jobId: task.jobId,
          createdAt: task.createdAt,
          projectId: task.projectId,
        }),
      );
  }, [chat.tasks, deck, liveTasks]);

  // A conversation opens at its newest message, as Claude's do.
  useEffect(() => {
    if (chat.loading) return;
    following.current = true;
    const id = requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }));
    return () => cancelAnimationFrame(id);
  }, [chat.loading, deck?.id]);

  const working = chat.working || elsewhere.length > 0;
  const stop = chat.stop ?? (elsewhere.length > 0 ? () => elsewhere.forEach((task) => void stopGeneration(task.id)) : undefined);

  function sendFromComposer() {
    if (!composer.canSend || sending || chat.replying) return;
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

  function sendSuggestion(text: string) {
    if (sending || chat.working) return;
    void send({ text, file: null, deck, options: composer.options });
  }

  function startOver() {
    haptics.light();
    setDeck(null);
    clear();
    setTimeout(() => composerRef.current?.focus(), 250);
  }

  async function undo(replyId: string) {
    const failed = await chat.undo(replyId);
    if (failed) Alert.alert("Couldn't undo everything", `${failed} ${failed === 1 ? "change" : "changes"} couldn't be put back.`);
  }

  function rate(replyId: string, rating: "up" | "down") {
    const next = chat.rate(replyId, rating);
    if (next === "down") setFeedbackFor(replyId);
  }

  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    following.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - FOLLOW_SLACK;
  }

  const empty = chat.messages.length === 0 && elsewhere.length === 0;
  const placeholder = composer.file
    ? "Anything to focus on? (optional)"
    : deck
      ? `Reply to Dekki about ${truncateTitle(deck.title, MENU_DECK_NAME_CHARS)}`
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
            onScroll={onScroll}
            scrollEventThrottle={64}
            onContentSizeChange={() => {
              if (following.current) scroll.current?.scrollToEnd({ animated: true });
            }}
          >
            {(chat.loading || (resuming && !deck)) && empty ? (
              <View style={styles.loading}>
                <ActivityIndicator color={colors.fgTertiary} />
              </View>
            ) : empty ? (
              <Animated.View entering={FadeIn.duration(240)} style={styles.empty}>
                <View style={styles.greeting}>
                  {deck ? null : <BrandMark size={34} />}
                  <Text style={styles.hero}>{deck ? `Add to ${deck.title}` : "What are we studying today?"}</Text>
                  <Text style={styles.intro}>
                    {deck
                      ? "Ask for cards on a topic, send notes, a link or a file, or ask Dekki to change the cards already here."
                      : "Tell Dekki what you're studying, or give it notes, a link or a file, and it makes the flashcards."}
                  </Text>
                </View>
                <View>
                  {startRow("pencil", "Write a card by hand", composer.startHandwritten)}
                  {deck
                    ? startRow("layers", "Open the deck", () => openDeck(deck.id))
                    : startRow("download", "Bring decks from Anki or Quizlet", () => router.push("/create/import"))}
                  {deck
                    ? null
                    : startRow("community", "Browse decks from the community", () => router.navigate("/community"))}
                </View>
              </Animated.View>
            ) : (
              <View style={styles.thread}>
                <ChatThread
                  key={deck?.id ?? "none"}
                  messages={chat.messages}
                  tasks={chat.tasks}
                  deckId={deck?.id ?? ""}
                  deckTitle={deck?.title ?? ""}
                  busy={working || sending}
                  undoing={chat.undoing}
                  onUndo={(id) => void undo(id)}
                  onRate={rate}
                  onSuggestion={sendSuggestion}
                  onGenerateOutline={chat.generateFromOutline}
                  onStopTask={chat.stopTask}
                  onContinueTask={chat.continueTask}
                  onOpenUsage={() => router.push("/profile")}
                />
                {elsewhere.length > 0 && deck ? (
                  <ChatTasks
                    taskIds={elsewhere.map((task) => task.id)}
                    tasks={new Map(elsewhere.map((task) => [task.id, task]))}
                    deckId={deck.id}
                    deckTitle={deck.title}
                    onStop={(id) => void stopGeneration(id)}
                  />
                ) : null}
              </View>
            )}
          </ScrollView>
        </Animated.View>

        <ComposerDock bottomRoom={bottomRoom} liftStyle={liftStyle}>
          {!composer.online ? <OfflineNotice feature="the card assistant" /> : null}
          {/* Cards being made show in the chat, so the banner leaves them out. */}
          <BackgroundTasksBanner hideKinds={["generation"]} />
          <CreateComposer
            ref={composerRef}
            {...composer.composerProps}
            placeholder={placeholder}
            onSend={sendFromComposer}
            sending={sending}
            onStop={working ? stop : undefined}
            stopLabel={chat.replying ? "Stop the reply" : "Stop making cards and keep the ones so far"}
          />
        </ComposerDock>
      </KeyboardContainer>
      {composer.sheets}
      <FeedbackSheet
        visible={feedbackFor != null}
        onClose={() => setFeedbackFor(null)}
        onSubmit={(reasons, comment) =>
          feedbackFor ? chat.explainRating(feedbackFor, reasons, comment) : Promise.resolve()
        }
      />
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
    loading: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 40 },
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
    thread: { gap: 22 },
    pressed: { opacity: 0.6 },
  });
}
