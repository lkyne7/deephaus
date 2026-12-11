import {
  foldedRecentState,
  markWorkSeen,
  parseSeenWork,
  recentRows,
  RECENTS_POLL_MS,
  type CreateRecentDeck,
  type RecentRow,
  type SeenWork,
} from "@deephaus/shared";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { router, type Href } from "expo-router";
import {
  useDrawerProgress,
  useDrawerStatus,
  type DrawerContentComponentProps,
} from "expo-router/drawer";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type PressableProps,
} from "react-native";
import Animated, { interpolate, useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { openBackgroundTask } from "@/components/background-tasks-banner";
import { BrandName } from "@/components/ui/brand-mark";
import { Button } from "@/components/ui/button";
import { Icon, type IconName } from "@/components/ui/icon";
import { NativeLinkMenu } from "@/components/ui/native-menu";
import { useAuth } from "@/lib/auth-context";
import {
  taskPhaseLabel,
  useBackgroundTasks,
  type BackgroundTask,
} from "@/lib/background-tasks-context";
import { api } from "@/lib/api";
import { useOpenCreateDeck } from "@/lib/create-last-deck";
import { onDeckWorkedOn } from "@/lib/deck-activity";
import { deckDisplayName } from "@/lib/deck-name";
import { haptics } from "@/lib/haptics";
import { offlineData } from "@/lib/offline-data";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { openDeck, openSection, registerSectionDrawer } from "@/lib/sections";
import { RecentDot } from "./recent-dot";
import {
  SIDEBAR_START_SCALE,
  SIDEBAR_VEIL_INPUT,
  SIDEBAR_VEIL_OUTPUT,
  sidebarWidth,
} from "./sidebar-motion";

/** Rows drawn at first, and added each time the list is scrolled to its end. */
const RECENTS_PAGE = 20;
const RECENTS_CLOSED_KEY = "dekki.sidebar.recents-closed";
const PINNED_CLOSED_KEY = "dekki.sidebar.pinned-closed";
const RECENTS_SEEN_KEY = "dekki.sidebar.recents-seen";
const FOLDED_LABELS = { running: "working", failed: "something didn't finish", ready: "something finished" };

/** What a Recents row's dot says, for VoiceOver. */
function recentLabel({ name, state, cards }: RecentRow) {
  if (state === "running") return `${name}, working${cards ? `, ${cards} cards so far` : ""}`;
  if (state === "ready") return `${name}, ${cards ? `${cards} new cards` : "finished"}`;
  if (state === "failed") return `${name}, didn't finish`;
  return name;
}

/** Drawer screens, in sidebar order. `name` is the folder under app/(app). */
export const SIDEBAR_SECTIONS: { name: string; label: string; icon: IconName; href: Href }[] = [
  { name: "home", label: "Home", icon: "home", href: "/home" },
  { name: "create", label: "Create", icon: "plusCircle", href: "/create" },
  { name: "decks", label: "Decks", icon: "folder", href: "/decks" },
  { name: "cards", label: "Cards", icon: "layers", href: "/cards" },
  { name: "exams", label: "Exams", icon: "calendar", href: "/exams" },
  { name: "community", label: "Community", icon: "community", href: "/community" },
  { name: "insights", label: "Insights", icon: "barChart", href: "/insights" },
];

/** Claude-style sidebar: search, the app's areas, running jobs, recent decks, account. */
export function AppSidebar({ state, navigation }: DrawerContentComponentProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const drawerStatus = useDrawerStatus();
  const drawer = useDrawerProgress();
  const { width: screenWidth } = useWindowDimensions();
  // Waits underneath the page, growing and brightening into place as the
  // page slides off it, as Claude's and ChatGPT's sidebars do (sidebar-motion).
  const behind = useAnimatedStyle(() => ({
    transform: [{ scale: interpolate(drawer.value, [0, 1], [SIDEBAR_START_SCALE, 1]) }],
  }));
  const behindDim = useAnimatedStyle(() => ({
    opacity: interpolate(drawer.value, SIDEBAR_VEIL_INPUT, SIDEBAR_VEIL_OUTPUT, "clamp"),
  }));
  // Grow about the screen's centre, not the sidebar's own.
  const growOrigin = `${((screenWidth / 2 / sidebarWidth(screenWidth)) * 100).toFixed(1)}%`;
  const { user } = useAuth();
  const { tasks } = useBackgroundTasks();
  // Decks worked on in Create, the last one asked for something or edited
  // first, like Claude's recent chats. Opening one moves nothing.
  const [recents, setRecents] = useState<CreateRecentDeck[] | null>(null);
  // Finished work already looked at on this phone, so its dot is gone.
  const [seen, setSeen] = useState<SeenWork>({});
  // Folded or not, remembered on this phone.
  const [recentsClosed, setRecentsClosed] = useState(false);
  const [pinnedClosed, setPinnedClosed] = useState(false);
  useEffect(() => {
    void AsyncStorage.getItem(RECENTS_CLOSED_KEY)
      .then((stored) => setRecentsClosed(stored === "1"))
      .catch(() => undefined);
    void AsyncStorage.getItem(PINNED_CLOSED_KEY)
      .then((stored) => setPinnedClosed(stored === "1"))
      .catch(() => undefined);
    void AsyncStorage.getItem(RECENTS_SEEN_KEY)
      .then((stored) => setSeen((marked) => ({ ...parseSeenWork(stored), ...marked })))
      .catch(() => undefined);
  }, []);

  const activeSection = state.routes[state.index]?.name;

  // Lets any screen switch areas the way the sidebar does (lib/sections).
  const latestState = useRef(state);
  latestState.current = state;
  useEffect(() => {
    registerSectionDrawer({
      navigate: (name, params) => navigation.navigate(name, params),
      dispatch: (action) => navigation.dispatch(action),
      getState: () => latestState.current,
    });
    return () => registerSectionDrawer(null);
  }, [navigation]);

  // Counts changes made here, so a list read before one can't undo it on screen.
  const changes = useRef(0);
  // Refresh as the sidebar opens, so a deck made or studied a moment ago is
  // already listed, and while it stays open, so the dots keep up.
  const loadDecks = useCallback(() => {
    const asOf = changes.current;
    void Promise.all([offlineData.listProjects().catch(() => []), api.getCreateRecents()])
      .then(([projects, { decks }]) => {
        if (changes.current !== asOf) return;
        const names = new Map(projects.map((project) => [project.id, deckDisplayName(project.deck_name || project.name)]));
        // A deck deleted since drops out; names follow renames made on this phone.
        setRecents(
          decks
            .filter((deck) => projects.length === 0 || names.has(deck.id))
            .map((deck) => ({ ...deck, name: names.get(deck.id) ?? deck.name })),
        );
      })
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (drawerStatus !== "open") return;
    loadDecks();
    const timer = setInterval(loadDecks, RECENTS_POLL_MS);
    return () => clearInterval(timer);
  }, [drawerStatus, loadDecks]);

  const changeDeck = useCallback((id: string, change: Partial<CreateRecentDeck>) => {
    changes.current += 1;
    setRecents((prev) => prev?.map((deck) => (deck.id === id ? { ...deck, ...change } : deck)) ?? prev);
  }, []);
  /** The server has a change made here: read the list again. */
  const changeSaved = useCallback(() => {
    changes.current += 1;
    loadDecks();
  }, [loadDecks]);
  // A request or an edit in Create moves its deck up before the sidebar is opened.
  useEffect(
    () =>
      onDeckWorkedOn((id, saved) => {
        if (saved) changeSaved();
        else changeDeck(id, { activeAt: new Date().toISOString() });
      }),
    [changeDeck, changeSaved],
  );

  async function setPinned(deck: RecentRow, pinned: boolean) {
    haptics.light();
    changeDeck(deck.id, { pinnedAt: pinned ? new Date().toISOString() : null });
    try {
      await api.updateDeckRecent(deck.id, { pinned });
    } catch {
      // Back to where it was.
      changeDeck(deck.id, { pinnedAt: recents?.find((item) => item.id === deck.id)?.pinnedAt ?? null });
      Alert.alert(pinned ? "Couldn't pin the deck" : "Couldn't unpin the deck", "Check your connection and try again.");
    }
    changeSaved();
  }

  // The deck open on Create shows its own results, so they count as seen.
  const createDeckId = useOpenCreateDeck();
  const openDeckId = activeSection === "create" ? createDeckId : null;
  useEffect(() => {
    const open = recents?.find((deck) => deck.id === openDeckId);
    if (open) setSeen((marked) => markWorkSeen(marked, open));
  }, [openDeckId, recents]);
  useEffect(() => {
    if (Object.keys(seen).length === 0) return;
    void AsyncStorage.setItem(RECENTS_SEEN_KEY, JSON.stringify(seen)).catch(() => undefined);
  }, [seen]);

  // A firm tap as the sidebar commits to opening or closing (menu button,
  // swipe, or a tap on the page), as in Claude's app. Status flips once each
  // way, so a held swipe fires once. Choosing an item already tapped in go(),
  // so the close that follows stays quiet.
  const wasOpen = useRef(false);
  const choseItem = useRef(false);
  useEffect(() => {
    const open = drawerStatus === "open";
    if (open !== wasOpen.current) {
      if (open || !choseItem.current) haptics.medium();
      choseItem.current = false;
    }
    wasOpen.current = open;
  }, [drawerStatus]);
  useEffect(loadDecks, [loadDecks]);

  // Card-making shows on its deck's Recents row instead.
  const visibleTasks = tasks.filter(
    (task) =>
      (task.status === "running" || task.status === "failed") &&
      !(task.kind === "generation" && task.projectId),
  );
  const rows = useMemo(
    () =>
      recentRows({
        decks: recents ?? [],
        tasks: tasks.filter((task) => task.kind === "generation"),
        openDeckId,
        seen,
      }),
    [openDeckId, recents, seen, tasks],
  );
  const pinned = rows.filter((deck) => deck.pinned);
  const unpinned = rows.filter((deck) => !deck.pinned);
  // Folded, the heading carries one dot for the whole list.
  const foldedState = recentsClosed ? foldedRecentState(unpinned) : null;
  const pinnedFoldedState = pinnedClosed ? foldedRecentState(pinned) : null;
  const [shown, setShown] = useState(RECENTS_PAGE);
  const showMore = ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
    if (recentsClosed || shown >= unpinned.length) return;
    if (contentOffset.y + layoutMeasurement.height > contentSize.height - 300) setShown(shown + RECENTS_PAGE);
  };

  const name =
    (user?.user_metadata?.full_name as string | undefined)?.trim() ||
    (user?.user_metadata?.name as string | undefined)?.trim() ||
    "";
  const email = user?.email ?? "";

  function go(action: () => void) {
    haptics.medium();
    choseItem.current = true;
    navigation.closeDrawer();
    action();
  }

  function toggleRecents() {
    const next = !recentsClosed;
    haptics.light();
    setRecentsClosed(next);
    void AsyncStorage.setItem(RECENTS_CLOSED_KEY, next ? "1" : "0").catch(() => undefined);
  }

  function togglePinned() {
    const next = !pinnedClosed;
    haptics.light();
    setPinnedClosed(next);
    void AsyncStorage.setItem(PINNED_CLOSED_KEY, next ? "1" : "0").catch(() => undefined);
  }

  function startNewDeck() {
    go(() => openSection("create", { fresh: String(Date.now()) }));
  }

  function openTask(task: BackgroundTask) {
    go(() => {
      // A card-making run reopens on Create, on its deck's page.
      if (task.kind === "generation") {
        openSection(
          "create",
          task.projectId ? { deck: task.projectId, deckName: task.deckName ?? "Deck" } : undefined,
        );
        return;
      }
      openBackgroundTask(task);
    });
  }

  const recentRow = (deck: RecentRow) => (
    <NativeLinkMenu
      key={deck.id}
      href={`/create?deck=${deck.id}` as Href}
      label={deck.name}
      entries={[
        {
          label: deck.pinned ? "Unpin" : "Pin",
          sfIcon: deck.pinned ? "pin.slash" : "pin",
          onPress: () => void setPinned(deck, !deck.pinned),
        },
      ]}
      // Opened the way the sidebar opens everything else, not as a link.
      onPress={(event) => {
        event.preventDefault();
        go(() => openSection("create", { deck: deck.id, deckName: deck.name }));
      }}
    >
      <RecentDeckRow deck={deck} animate={drawerStatus === "open"} styles={styles} />
    </NativeLinkMenu>
  );

  return (
    // The top row starts at the safe area and is as tall as a navigation bar, so
    // its buttons line up with the page's menu button beside the open sidebar.
    // The rail colour stays put behind; only the contents grow into place, so
    // no edge of it shows while they're smaller.
    <View style={styles.root}>
      <Animated.View
        style={[
          styles.grow,
          { paddingTop: insets.top, transformOrigin: [growOrigin, "50%", 0] },
          behind,
        ]}
      >
        <View style={styles.topRow}>
          {/* The wordmark takes you Home, like a site logo. */}
          <Pressable
            onPress={() => go(() => openSection("home"))}
            accessibilityRole="button"
            accessibilityLabel="Dekki, go to Home"
            hitSlop={8}
            style={({ pressed }) => pressed && styles.wordmarkPressed}
          >
            {/* Same size as the old 22 px DeepHaus text wordmark. */}
            <BrandName height={17.7} />
          </Pressable>
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          onScroll={showMore}
          scrollEventThrottle={100}
        >
          {SIDEBAR_SECTIONS.map((section) => {
            const active = section.name === activeSection;
            return (
              <Pressable
                key={section.name}
                onPress={() => go(() => openSection(section.name))}
                accessibilityRole="button"
                accessibilityLabel={section.label}
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.navRow,
                  active && styles.navRowActive,
                  pressed && !active && styles.navRowPressed,
                ]}
              >
                <Icon
                  name={section.icon}
                  size={20}
                  color={active ? colors.fgPrimary : colors.fgSecondary}
                />
                <Text style={[styles.navLabel, active && styles.navLabelActive]}>
                  {section.label}
                </Text>
              </Pressable>
            );
          })}

          {/* Sets work in progress, pins and Recents apart from the menu. */}
          <View style={styles.divider} />

          {visibleTasks.length > 0 ? (
            <>
              <Text style={styles.caption} accessibilityRole="header">
                In progress
              </Text>
              {visibleTasks.map((task) => (
                <Pressable
                  key={task.id}
                  onPress={() => openTask(task)}
                  accessibilityRole="button"
                  accessibilityLabel={`${task.deckName ?? task.title}, ${taskPhaseLabel(task)}`}
                  style={({ pressed }) => [styles.listRow, pressed && styles.navRowPressed]}
                >
                  {task.status === "running" ? (
                    <ActivityIndicator size="small" color={colors.accent} style={styles.taskIcon} />
                  ) : (
                    <Icon name="warning" size={18} color={colors.fgError} style={styles.taskIcon} />
                  )}
                  <View style={styles.taskText}>
                    <Text style={styles.listLabel} numberOfLines={1}>
                      {task.deckName ?? task.title}
                    </Text>
                    <Text style={styles.taskPhase} numberOfLines={1}>
                      {task.status === "failed" ? "Didn't finish" : taskPhaseLabel(task)}
                    </Text>
                  </View>
                </Pressable>
              ))}
            </>
          ) : null}

          {pinned.length > 0 ? (
            <>
              <View style={styles.recentsHead}>
                <Pressable
                  onPress={togglePinned}
                  accessibilityRole="button"
                  accessibilityLabel={
                    pinnedFoldedState ? `Pinned, ${FOLDED_LABELS[pinnedFoldedState]}` : "Pinned"
                  }
                  accessibilityState={{ expanded: !pinnedClosed }}
                  style={({ pressed }) => [styles.recentsToggle, pressed && styles.pressed]}
                >
                  <Text style={styles.recentsTitle}>Pinned</Text>
                  <Icon
                    name={pinnedClosed ? "arrowRightSmall" : "arrowDown"}
                    size={12}
                    color={colors.fgTertiary}
                  />
                  {pinnedFoldedState ? (
                    <RecentDot state={pinnedFoldedState} animate={drawerStatus === "open"} />
                  ) : null}
                </Pressable>
              </View>
              {pinnedClosed ? null : pinned.map(recentRow)}
            </>
          ) : null}

          <View style={styles.recentsHead}>
            <Pressable
              onPress={toggleRecents}
              accessibilityRole="button"
              accessibilityLabel={
                foldedState ? `Recents, ${FOLDED_LABELS[foldedState]}` : "Recents"
              }
              accessibilityState={{ expanded: !recentsClosed }}
              style={({ pressed }) => [styles.recentsToggle, pressed && styles.pressed]}
            >
              <Text style={styles.recentsTitle}>Recents</Text>
              <Icon
                name={recentsClosed ? "arrowRightSmall" : "arrowDown"}
                size={12}
                color={colors.fgTertiary}
              />
              {foldedState ? (
                <RecentDot state={foldedState} animate={drawerStatus === "open"} />
              ) : null}
            </Pressable>
            <Pressable
              onPress={startNewDeck}
              accessibilityRole="button"
              accessibilityLabel="New deck"
              accessibilityHint="Opens Create, ready to type"
              style={({ pressed }) => [styles.recentsAdd, pressed && styles.navRowPressed]}
            >
              <Icon name="add" size={18} color={colors.fgSecondary} />
            </Pressable>
          </View>
          {recentsClosed || (recents == null && rows.length === 0) ? null : rows.length === 0 ? (
            <Text style={styles.recentsEmpty}>Decks you make in Create show up here.</Text>
          ) : (
            unpinned.slice(0, shown).map(recentRow)
          )}
        </ScrollView>

        {/* Like Claude's app: your picture bottom-left, the main action bottom-right. */}
        {/* The same space above and below the buttons, so they sit centred under the line. */}
        <View style={[styles.footer, { paddingVertical: Math.max(insets.bottom - 10, 12) }]}>
          {/* System buttons with SF Symbols: glass on iOS 26, standard elsewhere. */}
          <Button
            iconOnly
            leadingIcon="user"
            variant="secondary"
            size="lg"
            accessibilityLabel={`${name || email || "Account"}, settings`}
            // Settings rises as a sheet over the open sidebar, as in Claude's
            // app, and closing it comes back to the sidebar.
            onPress={() => {
              haptics.medium();
              router.push("/profile");
            }}
          />
          <Button
            label="New cards"
            leadingIcon="add"
            variant="primary"
            size="lg"
            accessibilityHint="Opens Create, ready to type"
            onPress={startNewDeck}
          />
        </View>
      </Animated.View>
      <Animated.View pointerEvents="none" style={[styles.behindDim, behindDim]} />
    </View>
  );
}

/** A deck's row. The menu around it passes in the press handlers. */
function RecentDeckRow({
  deck,
  animate,
  styles,
  ...trigger
}: PressableProps & { deck: RecentRow; animate: boolean; styles: ReturnType<typeof createStyles> }) {
  return (
    <Pressable
      {...trigger}
      accessibilityRole="button"
      accessibilityLabel={recentLabel(deck)}
      style={({ pressed }) => [styles.listRow, pressed && styles.navRowPressed]}
    >
      <Text
        style={[styles.listLabel, styles.deckLabel, deck.state === "ready" && styles.deckLabelReady]}
        numberOfLines={1}
      >
        {deck.name}
      </Text>
      {deck.state === "running" && deck.cards > 0 ? <Text style={styles.cardCount}>{deck.cards}</Text> : null}
      {deck.state ? <RecentDot state={deck.state} animate={animate} /> : null}
    </Pressable>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bgRail },
    grow: { flex: 1 },
    behindDim: {
      position: "absolute",
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      backgroundColor: "#000",
    },
    topRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      height: 44,
      // The wordmark starts where the section labels' icons do.
      paddingLeft: 20,
      paddingRight: 14,
      marginBottom: 10,
    },
    wordmarkPressed: { opacity: 0.5 },
    scroll: { flex: 1 },
    scrollContent: { paddingHorizontal: 8, paddingBottom: 16 },
    navRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 14,
      minHeight: 44,
      paddingHorizontal: 12,
      borderRadius: 12,
    },
    navRowActive: { backgroundColor: colors.bgActive },
    navRowPressed: { backgroundColor: colors.bgHover },
    navLabel: { fontSize: 17, lineHeight: 22, color: colors.fgPrimary },
    navLabelActive: { fontWeight: "600" },
    caption: {
      marginTop: 18,
      marginBottom: 4,
      paddingHorizontal: 12,
      fontSize: 13,
      lineHeight: 18,
      color: colors.fgTertiary,
    },
    listRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      minHeight: 40,
      paddingHorizontal: 12,
      borderRadius: 12,
    },
    listLabel: { fontSize: 16, lineHeight: 21, color: colors.fgPrimary },
    deckLabel: { flex: 1, minWidth: 0 },
    taskIcon: { width: 20 },
    taskText: { flex: 1, minWidth: 0, paddingVertical: 4 },
    taskPhase: { fontSize: 13, lineHeight: 17, color: colors.fgTertiary },
    recentsHead: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginTop: 10,
    },
    recentsToggle: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      minHeight: 44,
      paddingHorizontal: 12,
    },
    recentsTitle: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    recentsAdd: {
      width: 44,
      height: 44,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 12,
    },
    deckLabelReady: { fontWeight: "600" },
    cardCount: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    recentsEmpty: { paddingHorizontal: 12, paddingVertical: 6, fontSize: 14, lineHeight: 19, color: colors.fgTertiary },
    footer: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.borderSecondary,
      paddingLeft: 16,
      paddingRight: 14,
    },
    pressed: { opacity: 0.6 },
    divider: {
      height: StyleSheet.hairlineWidth,
      marginTop: 12,
      // Edge to edge, past the list's side padding, like the line above the footer.
      marginHorizontal: -8,
      backgroundColor: colors.borderSecondary,
    },
  });
}
