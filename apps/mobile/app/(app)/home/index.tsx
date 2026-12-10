import { router, useFocusEffect } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { BackgroundTasksBanner } from "@/components/background-tasks-banner";
import { ComposerDock, KeyboardContainer, useComposerLift } from "@/components/create/composer-dock";
import { CreateComposer } from "@/components/create/create-composer";
import { MENU_DECK_NAME_CHARS, useCreateComposer } from "@/components/create/use-create-composer";
import {
  HOME_MOTION,
  HomeOverview,
  isCaughtUp,
  useHomeStats,
} from "@/components/home/home-overview";
import { preloadPreview } from "@/components/home/up-next";
import { OfflineNotice } from "@/components/offline-notice";
import { skipNextSectionFade } from "@/components/sidebar/section-scene";
import { BrandMark } from "@/components/ui/brand-mark";
import { Icon, type IconName } from "@/components/ui/icon";
import { ScreenHeader } from "@/components/ui/screen-header";
import { useBackgroundTasks, type BackgroundTask } from "@/lib/background-tasks-context";
import { truncateTitle } from "@/lib/create-input";
import { findRunByTask, handOffToCreate, removeCreateRun } from "@/lib/create-runs";
import { serifFont } from "@/lib/fonts";
import { haptics } from "@/lib/haptics";
import { openSection } from "@/lib/sections";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { badgeLabel, useUnreadCount } from "@/lib/shared-decks";

/**
 * Space between Home's suggestions and the composer. iOS insets the scroll
 * content a little more than the header's height, so this is more than the
 * content's own bottom padding.
 */
const HOME_BOTTOM_GAP = 26;

/**
 * Home, like Claude's new chat: Up next above a docked composer. Sending hands
 * the message to Create, the way a new chat becomes its conversation: the
 * composer stays where it is and the page above it changes to the run, while
 * Home keeps a quiet row for it under Up next. That row becomes the card
 * ("Learn your 15 new cards") once the cards are ready.
 */
export default function HomeScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const home = useHomeStats();
  const { unread } = useUnreadCount();
  const headerHeight = useHeaderHeight();
  const { tasks, dismissTask, recheckTask } = useBackgroundTasks();
  const composer = useCreateComposer({ base: "/home" });
  const { liftStyle, pageShift, bottomRoom } = useComposerLift();
  const [focused, setFocused] = useState(true);
  // Runs that have just finished, held as a done row while Home reloads its
  // numbers, then handed over to the Up next card.
  const [finishing, setFinishing] = useState<ReadonlySet<string>>(new Set());
  // Decks made from Create, by id, for while the deck list and stats catch up.
  const [madeDecks, setMadeDecks] = useState<ReadonlyMap<string, string>>(new Map());
  const [decksKnown, setDecksKnown] = useState<boolean | null>(null);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );

  // A run sent from Create that finishes while Home is on screen (or before
  // it's back) taps once, reloads the numbers that make it the Up next card,
  // then leaves the task list. Create keeps its own record of the result.
  const { reload } = home;
  useEffect(() => {
    if (!focused) return;
    for (const task of tasks) {
      if (task.kind !== "generation" || task.status !== "ready") continue;
      if (!findRunByTask(task.id) || finishing.has(task.id)) continue;
      if ((task.cardsAdded ?? 0) > 0) haptics.success();
      setFinishing((current) => new Set(current).add(task.id));
      if (task.projectId && task.jobId) preloadPreview(task.projectId, task.jobId);
      if (task.projectId) {
        const projectId = task.projectId;
        setMadeDecks((current) => new Map(current).set(projectId, task.deckName ?? "Deck"));
      }
      void reload().finally(() => {
        dismissTask(task.id);
        setFinishing((current) => {
          const next = new Set(current);
          next.delete(task.id);
          return next;
        });
      });
    }
  }, [focused, tasks, finishing, dismissTask, reload]);

  // A failed load is not "no decks": leave it unknown (or as it was), or an
  // account full of decks gets the first-run page. The error clears as the next
  // load starts, so no numbers at all is unknown too.
  const deckCount = Math.max(home.projects.length, home.stats?.per_deck?.length ?? 0);
  const hasStats = home.stats != null;
  useEffect(() => {
    if (hasStats && !home.loading && !home.loadError) setDecksKnown(deckCount > 0);
  }, [hasStats, home.loading, home.loadError, deckCount]);

  // A failed run goes back into Create's composer, where it was sent. The
  // phone may have given up on a run the server is still working on, or has
  // since finished: sending it again would make the cards twice.
  async function retryTask(task: BackgroundTask) {
    if (await recheckTask(task.id).catch(() => false)) return;
    openSection("create", { retry: task.id });
  }

  function dismissFailed(task: BackgroundTask) {
    const run = findRunByTask(task.id);
    if (run) removeCreateRun(run.id);
    dismissTask(task.id);
  }

  // Like sending a new chat in Claude: the message moves to its own page, and
  // the composer, in the same place there, doesn't move.
  function send() {
    if (!composer.canSend) return;
    if (!composer.ready) {
      haptics.light();
      return;
    }
    haptics.medium();
    handOffToCreate({
      text: composer.draft,
      file: composer.file,
      deck: composer.deck,
      options: composer.options,
    });
    Keyboard.dismiss();
    composer.clear();
    skipNextSectionFade();
    openSection("create");
  }

  const placeholder = composer.file
    ? "Anything to focus on? (optional)"
    : composer.deck
      ? `Add more to ${truncateTitle(composer.deck.title, MENU_DECK_NAME_CHARS)}`
      : isCaughtUp(home.stats, home.exams)
        ? "Anything new to learn?"
        : "Make cards from a topic, notes or a link";

  const firstRun = decksKnown === false;

  // Home fills what the floating header leaves of the scroll view, which the
  // keyboard no longer resizes; the composer gaining lines does.
  const fillHeight = useSharedValue(0);
  const fillTarget = useRef(0);
  const onScrollLayout = useCallback(
    (height: number) => {
      const fill = Math.max(0, height - (Platform.OS === "ios" ? headerHeight : 0) - HOME_BOTTOM_GAP);
      if (fill <= 0 || Math.abs(fill - fillTarget.current) < 1) return;
      const first = fillTarget.current === 0;
      fillTarget.current = fill;
      fillHeight.value = first ? fill : withTiming(fill, HOME_MOTION);
    },
    [fillHeight, headerHeight],
  );

  const homeFillStyle = useAnimatedStyle(() => ({ minHeight: fillHeight.value }));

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
      <ScreenHeader
        sidebar
        // The greeting is the title on iOS, where the bar floats over it.
        title={Platform.OS === "ios" ? "" : "Home"}
        // Search lives here only; the sidebar keeps just New cards.
        actions={[
          {
            id: "inbox",
            icon: "bell",
            sfIcon: "bell",
            label: "Inbox",
            badge: badgeLabel(unread),
            onPress: () => router.push("/home/inbox"),
          },
          {
            icon: "search",
            sfIcon: "magnifyingglass",
            label: "Search",
            onPress: () => router.push("/search"),
          },
        ]}
      />
      <KeyboardContainer>
        <Animated.View style={[styles.scroll, liftStyle]}>
          <ScrollView
            style={styles.scroll}
            onLayout={(event) => onScrollLayout(event.nativeEvent.layout.height)}
            contentContainerStyle={[
              styles.content,
              firstRun ? styles.contentStart : styles.contentHome,
            ]}
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            refreshControl={
              !firstRun ? (
                <RefreshControl
                  refreshing={home.refreshing}
                  onRefresh={home.refresh}
                  tintColor={colors.accent}
                />
              ) : undefined
            }
          >
            {!firstRun ? (
              <Animated.View style={[styles.homeFill, homeFillStyle]}>
                <HomeOverview
                  home={home}
                  shift={pageShift}
                  writing={composer.writing}
                  finishing={finishing}
                  madeDecks={madeDecks}
                  onRetryTask={retryTask}
                  onDismissTask={dismissFailed}
                />
              </Animated.View>
            ) : (
              <>
                <View style={styles.greeting}>
                  <BrandMark size={34} />
                  <Text style={styles.hero}>What are we studying today?</Text>
                  <Text style={styles.intro}>
                    Give Dekki a topic, your notes, a link or a file, and it makes the
                    flashcards.
                  </Text>
                </View>
                <View>
                  {startRow("download", "Bring decks from Anki or Quizlet", () =>
                    router.push("/home/import"),
                  )}
                  {startRow("community", "Browse decks from the community", () =>
                    router.navigate("/community"),
                  )}
                </View>
              </>
            )}
          </ScrollView>
        </Animated.View>

        <ComposerDock bottomRoom={bottomRoom} liftStyle={liftStyle}>
          {!composer.online ? <OfflineNotice feature="AI card generation" /> : null}
          {/* Cards being made show under Up next, so the banner leaves them out. */}
          <BackgroundTasksBanner hideKinds={["generation"]} />
          <CreateComposer
            ref={composer.composerRef}
            {...composer.composerProps}
            placeholder={placeholder}
            onSend={send}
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
    content: { flexGrow: 1, gap: 16, paddingHorizontal: 20, paddingTop: 12, paddingBottom: 16 },
    contentStart: { justifyContent: "flex-end" },
    contentHome: { flexGrow: 0, paddingHorizontal: 12, paddingTop: 0, paddingBottom: 8 },
    homeFill: { flexGrow: 1 },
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
    pressed: { opacity: 0.6 },
  });
}
