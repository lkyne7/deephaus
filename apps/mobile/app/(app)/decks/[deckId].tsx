import type {
  BrowseCardRow,
  DashboardStats,
  DeckForecast,
  DeckSummary,
} from "@deephaus/api-client";
import { useRefreshOnResume } from "@/hooks/use-refresh-on-resume";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useDeckActions } from "@/components/deck-actions";
import { CardListItem } from "@/components/card-list-item";
import { Button } from "@/components/ui/button";
import { FeaturedIcon } from "@/components/ui/featured-icon";
import { Icon, type IconName } from "@/components/ui/icon";
import { ProgressBar } from "@/components/ui/progress-bar";
import { ScreenHeader } from "@/components/ui/screen-header";
import { DeckPageSkeleton, ForecastBarsSkeleton } from "@/components/ui/skeleton-patterns";
import { useFollowSync } from "@/components/shared-deck/follow-sync";
import { LoadError } from "@/components/load-error";
import { api } from "@/lib/api";
import { formatDeckName } from "@/lib/deck-name";
import { reviewedLabel } from "@/lib/deck-rows";
import { useBackgroundTasks, taskPhaseLabel } from "@/lib/background-tasks-context";
import { haptics } from "@/lib/haptics";
import { useAuth } from "@/lib/auth-context";
import { offlineData, type DeckLookup } from "@/lib/offline-data";
import { peekScreen, SCREEN_KEYS } from "@/lib/screen-cache";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { openDeckCards, openSection } from "@/lib/sections";

/** How many cards the page shows; the rest are a tap away on Cards. */
const SAMPLE_SIZE = 3;
const FORECAST_DAYS = 30;

type DeckStat = DashboardStats["per_deck"][number];

function plural(count: number, noun: string) {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}

/** Studied and fine, due now, not started, suspended: the web panel's split. */
function progressOf(stat: DeckStat) {
  const unseen = Math.min(stat.total, Math.max(0, stat.new_card_count ?? 0));
  const suspended = Math.min(stat.total - unseen, Math.max(0, stat.suspended_card_count ?? 0));
  const started = stat.total - unseen - suspended;
  // Due in cards when known; `due` counts a cloze card once per gap.
  const dueCards = Math.min(started, stat.due_card_count ?? stat.due);
  return { onTrack: Math.max(0, started - dueCards), due: dueCards, unseen, suspended };
}

function forecastDate(iso: string) {
  return new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

const SOURCE_ICONS: Record<string, IconName> = {
  youtube: "youtube",
  website: "earth",
  pdf: "document",
  docx: "document",
  pptx: "document",
  xlsx: "document",
  notion: "document",
  image: "image",
  video: "playOutline",
  audio: "mic",
};

/**
 * A deck, as the web's deck panel shows it: study it, add to it, how far along
 * it is, what's coming up, a few of its cards (the rest open in Cards), where
 * they came from and its settings.
 */
export default function DeckScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const insets = useSafeAreaInsets();
  const { deckId: id, tab: tabParam } = useLocalSearchParams<{ deckId: string; tab?: string }>();
  const userId = useAuth().session?.user?.id;
  const { tasks, dismissTask, getTaskForProject, recentRuns, markRunSeen, dismissRunNotice } =
    useBackgroundTasks();
  const task = id ? getTaskForProject(id) : undefined;
  const run = id ? recentRuns[id] : undefined;
  const [published, setPublished] = useState(false);
  // Added from Community, as the server's stats say it.
  const [communityStat, setCommunityStat] = useState(false);
  // Responses for a deck this screen has since moved off are dropped.
  const currentIdRef = useRef(id);
  currentIdRef.current = id;
  const [deckName, setDeckName] = useState<string | null>(null);
  // Where the deck is, "unknown" until first asked. "ahead": the server has it
  // and this device's copy doesn't yet (made or duplicated a moment ago), so
  // the page reads from the server. "gone": deleted on another device.
  const [presence, setPresence] = useState<DeckLookup["state"] | "unknown">("unknown");
  const aheadRef = useRef(false);
  // Set once this page has sent the user back to Decks.
  const leftRef = useRef(false);
  // undefined until the first stats load, so the header can wait for it.
  const [stat, setStat] = useState<DeckStat | null | undefined>(undefined);
  const [paused, setPaused] = useState(false);
  // Online extras: sources, settings, Community state and the forecast.
  const [summary, setSummary] = useState<DeckSummary | null>(null);
  // Added from Community: someone else's deck, which can't be published. The
  // replica's stats leave the flag out, so the deck's subscription counts too.
  const isCommunity = communityStat || summary?.subscription != null;
  // A followed copy the server missed is caught up when its deck is opened; the
  // server answers synced: false for a deck that follows nothing.
  useFollowSync(id, isCommunity);
  // undefined while loading, so the section holds its place; null when unavailable (offline).
  const [forecast, setForecast] = useState<DeckForecast | null | undefined>(undefined);
  const [ratingBusy, setRatingBusy] = useState(false);

  const [cards, setCards] = useState<BrowseCardRow[]>([]);
  const [cardTotal, setCardTotal] = useState(0);
  const [cardsLoading, setCardsLoading] = useState(true);
  const [cardsFailed, setCardsFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [newCardIds, setNewCardIds] = useState<Set<string>>(new Set());
  const [creatingCard, setCreatingCard] = useState(false);
  const [focused, setFocused] = useState(true);
  const cardsRequestRef = useRef(0);
  const statsRequestRef = useRef(0);
  const loadedOnceRef = useRef(false);

  const loadExtras = useCallback(() => {
    if (!id) return;
    void api
      .getDeckSummary(id)
      .then((next) => {
        if (currentIdRef.current === id) setSummary(next);
      })
      .catch(() => undefined);
    // The simulator defaults to the deck's own retention and new cards a day.
    void api
      .getDeckForecast(id, { days: FORECAST_DAYS })
      .then((next) => {
        if (currentIdRef.current === id) setForecast(next);
      })
      // Offline: the section goes, unless an earlier load showed it.
      .catch(() => {
        if (currentIdRef.current === id) setForecast((prev) => prev ?? null);
      });
  }, [id]);

  const deckActions = useDeckActions({
    omit: ["open", "create"],
    onRenamed: (_deck, name) => setDeckName(name),
    onDuplicated: (copy) => router.replace(`/decks/${copy.id}`),
    // Back to the top of Decks, wherever this page was opened from.
    onDeleted: () => {
      leftRef.current = true;
      openSection("decks");
    },
    onPublishedChange: (_deck, next) => {
      setPublished(next);
      loadExtras();
    },
    onPausedChange: (_deck, next) => setPaused(next),
    // New cards a day and retention change what is due: the counts and the
    // Study button follow, not only the settings row.
    onSettingsSaved: () => {
      loadExtras();
      void loadStatsRef.current();
    },
  });

  // Live Activities from older builds still ask for the old Cards tab; the
  // cards are on this page now, so just drop the param.
  useEffect(() => {
    if (tabParam) router.setParams({ tab: undefined });
  }, [tabParam]);

  // The same screen can be handed another deck (the sidebar's Recent decks);
  // start it clean rather than showing the last deck's cards under this title.
  useEffect(() => {
    loadedOnceRef.current = false;
    setCards([]);
    setCardTotal(0);
    // The numbers Home or Decks showed for this deck a moment ago stand in
    // until its own load answers, so the header is not held back for it.
    const known = peekScreen<DashboardStats>(userId, SCREEN_KEYS.dashboardStats)?.per_deck.find(
      (item) => item.deck_id === id,
    );
    setStat(known);
    setPaused(known?.paused ?? false);
    setSummary(null);
    setForecast(undefined);
    setDeckName(null);
    setPublished(false);
    setCommunityStat(known?.is_community ?? false);
    setCardsLoading(true);
    setPresence("unknown");
    aheadRef.current = false;
    leftRef.current = false;
    // Only when the deck changes: a sign-in change is not a new deck.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const loadStats = useCallback(() => {
    if (!id) return Promise.resolve();
    // A later load answers for an earlier one still on its way.
    const requestId = ++statsRequestRef.current;
    // A deck the replica doesn't have yet is read from the server.
    return (aheadRef.current ? api : offlineData)
      .getDashboardStats()
      .then((stats) => {
        if (currentIdRef.current !== id || requestId !== statsRequestRef.current) return;
        const deck = stats.per_deck.find((item) => item.deck_id === id) ?? null;
        setStat(deck);
        if (deck?.paused !== undefined) setPaused(deck.paused);
        // The replica's numbers leave this flag out; keep what the server said.
        if (deck?.is_community !== undefined) setCommunityStat(deck.is_community);
      })
      .catch(() => {
        if (currentIdRef.current === id && requestId === statsRequestRef.current) {
          setStat((prev) => prev ?? null);
        }
      });
  }, [id]);
  const loadStatsRef = useRef(loadStats);
  loadStatsRef.current = loadStats;

  // The newest few cards, so a batch just made is on screen wherever it joined the deck.
  const loadCards = useCallback(
    async (silent = false) => {
      if (!id) return;
      const requestId = ++cardsRequestRef.current;
      if (!silent) setCardsLoading(true);
      try {
        const result = await (aheadRef.current ? api : offlineData).browseCards({
          deck_id: id,
          limit: SAMPLE_SIZE,
          offset: 0,
          sort: "newest",
        });
        if (requestId !== cardsRequestRef.current) return;
        setCards(result.cards);
        setCardTotal(result.total);
        setCardsFailed(false);
      } catch {
        if (requestId === cardsRequestRef.current && !silent) {
          setCards([]);
          setCardsFailed(true);
        }
      } finally {
        if (requestId === cardsRequestRef.current) setCardsLoading(false);
      }
    },
    [id],
  );

  const loadDeckInfo = useCallback(() => {
    if (!id) return;
    void api
      .getPublication(id)
      .then((pub) => {
        if (currentIdRef.current === id) setPublished(Boolean(pub));
      })
      .catch(() => undefined);
    void offlineData
      .findDeck(id)
      .then((found) => {
        if (currentIdRef.current !== id) return;
        const project = found.project;
        setDeckName(project ? formatDeckName(project.deck_name || project.name).title : null);
        const ahead = found.state === "ahead";
        if (ahead !== aheadRef.current) {
          // What loaded so far came from the other copy. An empty deck read
          // from the replica is not shown while the server's is fetched.
          aheadRef.current = ahead;
          if (ahead) setStat(undefined);
          void loadCards(!ahead);
          void loadStats();
        }
        setPresence(found.state);
      })
      .catch(() => {
        // Neither copy could say: show what loaded.
        if (currentIdRef.current === id) {
          setPresence((prev) => (prev === "unknown" ? "here" : prev));
        }
      });
  }, [id, loadCards, loadStats]);

  // A deck deleted on another device: say so and go back to the list, rather
  // than show an empty deck that cards could be added to.
  useEffect(() => {
    if (presence !== "gone" || !focused || leftRef.current) return;
    leftRef.current = true;
    Alert.alert(
      "This deck is no longer available",
      "It may have been deleted on another device.",
    );
    openSection("decks");
  }, [presence, focused]);

  // Reload on every return so edits, deletes and studying show.
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      void loadCards(loadedOnceRef.current);
      loadedOnceRef.current = true;
      // A rename made in a session or the Decks list shows on return.
      loadDeckInfo();
      void loadStats();
      loadExtras();
      return () => setFocused(false);
    }, [loadCards, loadDeckInfo, loadStats, loadExtras]),
  );

  // Cards made, edited or studied on another device show without leaving the page.
  useRefreshOnResume(
    useCallback(async () => {
      if (!loadedOnceRef.current) return;
      loadDeckInfo();
      await Promise.all([loadCards(true), loadStats()]);
    }, [loadCards, loadDeckInfo, loadStats]),
  );

  // "New" badges for the latest run's cards, until this screen is left.
  const badgeJobId = run && !run.badgesSeen ? run.jobId : null;
  useEffect(() => {
    if (!badgeJobId) {
      setNewCardIds(new Set());
      return;
    }
    let current = true;
    void offlineData
      .listJobCardIds(badgeJobId)
      .then((ids) => {
        if (current) setNewCardIds(new Set(ids));
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [badgeJobId]);

  useEffect(() => {
    if (!id) return;
    return () => markRunSeen(id);
  }, [id, markRunSeen]);

  // A run that finishes while this screen is open shows its cards.
  const mountedAtRef = useRef(Date.now());
  const lastRunTaskRef = useRef(run?.taskId);
  useEffect(() => {
    if (!run || run.taskId === lastRunTaskRef.current) return;
    lastRunTaskRef.current = run.taskId;
    if (run.finishedAt < mountedAtRef.current) return;
    void loadCards(true);
    void loadStats();
    loadExtras();
  }, [run, loadCards, loadStats, loadExtras]);

  // The notice here replaces the banner while this deck is on screen.
  useEffect(() => {
    if (!focused || !id || !run) return;
    for (const item of tasks) {
      if (item.id === run.taskId && item.status === "ready") dismissTask(item.id);
    }
  }, [focused, id, run, tasks, dismissTask]);

  async function addCard(type: "basic" | "cloze") {
    if (!id || creatingCard) return;
    setCreatingCard(true);
    try {
      const card = await offlineData.createCard({
        project_id: id,
        type,
      });
      router.push(`/decks/card/${card.id}?blank=1`);
    } catch (e) {
      Alert.alert("Could not create card", e instanceof Error ? e.message : "Unknown error");
    } finally {
      setCreatingCard(false);
    }
  }

  async function rate(stars: number) {
    const subscription = summary?.subscription;
    if (!subscription || ratingBusy) return;
    const next = stars === subscription.my_rating ? null : stars;
    setRatingBusy(true);
    haptics.selection();
    try {
      if (next === null) await api.clearCommunityDeckRating(subscription.publication_id);
      else await api.rateCommunityDeck(subscription.publication_id, next);
      setSummary((current) =>
        current?.subscription
          ? { ...current, subscription: { ...current.subscription, my_rating: next } }
          : current,
      );
    } catch (e) {
      Alert.alert("Could not save your rating", e instanceof Error ? e.message : "Unknown error");
    } finally {
      setRatingBusy(false);
    }
  }

  const counts = stat ? { due: stat.due, fresh: stat.new } : null;
  const ready = (counts?.due ?? 0) + (counts?.fresh ?? 0);
  const title = deckName ?? "Deck";
  const deck = {
    id: id ?? "",
    title,
    cardCount: cardTotal,
    isPublished: published,
    isCommunity,
    paused,
  };
  // Wait for the first load, so the name, counts and Study button arrive
  // together instead of popping in and pushing the rest down.
  const waiting =
    (cardsLoading && cards.length === 0) || stat === undefined || presence === "unknown";
  const gone = presence === "gone";
  const failed = cardsFailed && cards.length === 0;
  const progress = stat && stat.total > 0 ? progressOf(stat) : null;
  const sourceCount = summary?.sources.length ?? 0;

  function addCards() {
    if (!id) return;
    openSection("create", { deck: id, deckName: title });
  }

  function seeAllCards() {
    if (!id) return;
    openDeckCards(id);
  }

  const sharingLabel = isCommunity
    ? summary?.subscription?.sync_mode === "fork"
      ? "Personal copy"
      : summary?.subscription?.sync_mode === "follow"
        ? "Following updates"
        : "From Community"
    : published
      ? summary?.publication
        ? `Published · ${plural(summary.publication.subscriber_count, "learner")}`
        : "Published"
      : "Private";

  const runNotice =
    id && run && !run.noticeDismissed ? (
      <View style={styles.notice}>
        <Text style={styles.noticeText}>
          <Text style={styles.noticeStrong}>
            {run.cardsAdded > 0 ? `${plural(run.cardsAdded, "card")} added` : "No new cards"}
          </Text>
          {` from ${run.sourceLabel}`}
        </Text>
        <Pressable
          onPress={() => dismissRunNotice(id)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
        >
          <Icon name="close" size={16} color={colors.fgQuaternary} />
        </Pressable>
      </View>
    ) : null;

  return (
    <View style={styles.root}>
      <ScreenHeader
        // The page's own title sits below the bar on iOS.
        title={Platform.OS === "ios" ? "" : title}
        backFallback="/decks"
        actions={
          id && !gone
            ? [
                {
                  type: "menu",
                  // A compose icon, not "+": elsewhere "+" makes cards with AI.
                  icon: "pen",
                  sfIcon: "square.and.pencil",
                  label: "Write a card by hand",
                  disabled: creatingCard,
                  items: [
                    {
                      label: "Front / Back",
                      sfIcon: "rectangle.on.rectangle",
                      onPress: () => void addCard("basic"),
                    },
                    {
                      label: "Fill-in (cloze)",
                      sfIcon: "text.badge.plus",
                      onPress: () => void addCard("cloze"),
                    },
                  ],
                },
                {
                  type: "menu",
                  icon: "more",
                  sfIcon: "ellipsis",
                  label: "Deck actions",
                  items: deckActions.entriesFor(deck),
                },
              ]
            : undefined
        }
      />
      <ScrollView
        contentContainerStyle={styles.content}
        contentInsetAdjustmentBehavior="automatic"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              loadDeckInfo();
              loadExtras();
              void Promise.all([loadCards(true), loadStats()]).finally(() => setRefreshing(false));
            }}
            tintColor={colors.accent}
          />
        }
      >
        {gone ? (
          <View style={styles.empty}>
            <FeaturedIcon icon="layers" variant="gray" size="lg" />
            <Text style={styles.emptyTitle}>This deck is no longer available</Text>
            <Text style={styles.emptyBody}>It may have been deleted on another device.</Text>
          </View>
        ) : waiting ? (
          <DeckPageSkeleton />
        ) : failed ? (
          <LoadError title="Couldn't load this deck" onRetry={() => void loadCards()} />
        ) : (
          <>
            <View style={styles.intro}>
              <Text style={styles.title} accessibilityRole="header">
                {title}
              </Text>
              <Text style={styles.meta}>
                {[
                  plural(cardTotal, "card"),
                  sourceCount > 0 ? plural(sourceCount, "source") : null,
                  cardTotal > 0 ? reviewedLabel(stat?.last_reviewed ?? null) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              {paused ? (
                <Text style={styles.pausedNote}>
                  Paused: left out of today’s totals until you resume it.
                </Text>
              ) : null}
            </View>

            {task ? (
              <Pressable
                onPress={() => openSection("create", { deck: task.projectId ?? id, deckName: title })}
                accessibilityRole="button"
                style={({ pressed }) => [styles.message, pressed && styles.pressed]}
              >
                <Text style={styles.messageText}>{taskPhaseLabel(task)}</Text>
                <ProgressBar value={task.progress / 100} />
              </Pressable>
            ) : null}
            {runNotice}

            {cardTotal === 0 ? (
              <View style={styles.empty}>
                <FeaturedIcon icon="layers" variant="gray" size="lg" />
                <Text style={styles.emptyTitle}>No cards yet</Text>
                <Text style={styles.emptyBody}>
                  {summary?.job?.status === "failed"
                    ? `The last run failed. ${summary.job.error ?? "Try again with different settings."}`
                    : "Make cards from a topic, notes or a link, or add one by hand."}
                </Text>
              </View>
            ) : (
              <>
                {progress ? <DeckProgress {...progress} /> : null}

                {forecast !== null ? (
                  <View style={styles.section}>
                    <Text accessibilityRole="header" style={styles.sectionTitle}>
                      Next 30 days
                    </Text>
                    <View style={[styles.group, styles.groupPadded]}>
                      {forecast ? <ForecastBars days={forecast.days} /> : <ForecastBarsSkeleton />}
                      <Text style={styles.groupNote}>
                        {!forecast
                          ? "Working out what’s due…"
                          : forecast.summary.peak.count > 0
                          ? `About ${Math.round(forecast.summary.averagePerDay).toLocaleString()} a day · busiest ${forecastDate(
                              forecast.summary.peak.date,
                            )} with ${forecast.summary.peak.count.toLocaleString()}`
                          : "Nothing due in the next 30 days"}
                      </Text>
                    </View>
                  </View>
                ) : null}

                <View style={styles.section}>
                  <View style={styles.sectionHead}>
                    <Text accessibilityRole="header" style={styles.sectionTitle}>
                      Cards
                    </Text>
                    <Pressable
                      onPress={seeAllCards}
                      hitSlop={8}
                      accessibilityRole="link"
                      accessibilityLabel={`See all ${plural(cardTotal, "card")} in Cards`}
                      style={({ pressed }) => pressed && styles.pressed}
                    >
                      <Text style={styles.sectionLink}>
                        {cardTotal > cards.length ? `See all ${cardTotal.toLocaleString()}` : "Open in Cards"}
                      </Text>
                    </Pressable>
                  </View>
                  <View style={styles.cardList}>
                    {cards.map((card) => (
                      <CardListItem
                        key={card.id}
                        card={card}
                        isNew={newCardIds.has(card.id)}
                        onPress={() => router.push(`/decks/card/${card.id}`)}
                      />
                    ))}
                  </View>
                </View>
              </>
            )}

            {summary && summary.sources.length > 0 ? (
              <View style={styles.section}>
                <Text accessibilityRole="header" style={styles.sectionTitle}>
                  Sources
                </Text>
                <View style={styles.group}>
                  {summary.sources.map((source, index) => (
                    <Pressable
                      key={source.id}
                      onPress={() =>
                        router.push({
                          pathname: "/decks/source/[sourceId]",
                          params: { sourceId: source.id, title: source.title, type: source.type },
                        })
                      }
                      accessibilityRole="button"
                      accessibilityLabel={`${source.title}, ${plural(source.cardCount, "card")}`}
                      accessibilityHint="Opens the source."
                      style={({ pressed }) => [
                        styles.row,
                        index > 0 && styles.rowLine,
                        pressed && styles.rowPressed,
                      ]}
                    >
                      <Icon
                        name={SOURCE_ICONS[source.type] ?? "text"}
                        size={18}
                        color={colors.fgTertiary}
                      />
                      <Text style={[styles.rowLabel, styles.flex]} numberOfLines={1}>
                        {source.title}
                      </Text>
                      <Text style={styles.rowValue}>{plural(source.cardCount, "card")}</Text>
                      <Icon name="arrowRightSmall" size={16} color={colors.fgQuaternary} />
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : null}

            {summary?.subscription ? (
              <View style={styles.section}>
                <Text accessibilityRole="header" style={styles.sectionTitle}>
                  Your rating
                </Text>
                <View style={styles.group}>
                  <View style={styles.row}>
                    <Text style={[styles.rowLabel, styles.flex]} numberOfLines={1}>
                      {summary.subscription.sync_mode === "follow"
                        ? "Follows the author’s updates"
                        : "Your own copy"}
                    </Text>
                    <View
                      style={styles.stars}
                      accessibilityRole="radiogroup"
                      accessibilityLabel={
                        summary.subscription.my_rating
                          ? `Rated ${summary.subscription.my_rating} of 5 stars`
                          : "Not rated"
                      }
                    >
                      {[1, 2, 3, 4, 5].map((star) => (
                        <Pressable
                          key={star}
                          onPress={() => void rate(star)}
                          disabled={ratingBusy}
                          hitSlop={4}
                          accessibilityRole="radio"
                          accessibilityState={{
                            checked: summary.subscription?.my_rating === star,
                            disabled: ratingBusy,
                          }}
                          accessibilityLabel={`${star} star${star === 1 ? "" : "s"}`}
                        >
                          <Icon
                            name={star <= (summary.subscription?.my_rating ?? 0) ? "star" : "starOutline"}
                            size={22}
                            color={
                              star <= (summary.subscription?.my_rating ?? 0)
                                ? colors.accent
                                : colors.fgQuaternary
                            }
                          />
                        </Pressable>
                      ))}
                    </View>
                  </View>
                </View>
              </View>
            ) : null}

            {id ? (
              <View style={styles.section}>
                <Text accessibilityRole="header" style={styles.sectionTitle}>
                  Settings
                </Text>
                <View style={styles.group}>
                  <Pressable
                    onPress={() => deckActions.openSettings(deck)}
                    disabled={deckActions.busy != null}
                    accessibilityRole="button"
                    accessibilityHint="Opens this deck's study settings."
                    style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                  >
                    <Text style={[styles.rowLabel, styles.flex]}>Study settings</Text>
                    {summary ? (
                      <Text style={styles.rowValue} numberOfLines={1}>
                        {`${Math.round(summary.settings.desiredRetention * 100)}% · ${
                          summary.settings.newCardsPerDay
                        } new a day`}
                      </Text>
                    ) : null}
                    <Icon name="arrowRightSmall" size={16} color={colors.fgQuaternary} />
                  </Pressable>
                  <View style={[styles.row, styles.rowLine]}>
                    <View style={styles.flex}>
                      <Text style={styles.rowLabel}>Active</Text>
                      <Text style={styles.rowDetail}>
                        {paused ? "Paused: not in today’s totals" : "Counted in today’s totals"}
                      </Text>
                    </View>
                    <Switch
                      value={!paused}
                      disabled={deckActions.busy != null}
                      onValueChange={() => void deckActions.togglePaused(deck)}
                      trackColor={{ true: colors.accent }}
                      accessibilityLabel={paused ? "Paused, turn on to resume" : "Active, turn off to pause"}
                    />
                  </View>
                  <View style={[styles.row, styles.rowLine]}>
                    <Text style={[styles.rowLabel, styles.flex]}>Sharing</Text>
                    <Text style={styles.rowValue} numberOfLines={1}>
                      {sharingLabel}
                    </Text>
                  </View>
                </View>
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
      {/* Study and Add cards sit in the thumb's reach, whatever is scrolled. */}
      {!waiting && !failed && !gone ? (
        <View style={[styles.dock, { paddingBottom: Math.max(insets.bottom, 12) }]}>
          {cardTotal > 0 ? (
            <Button
              size="md"
              label={ready > 0 ? `Study ${plural(ready, "card")}` : "Study more"}
              style={styles.flex}
              onPress={() => router.push(`/study/${id}`)}
            />
          ) : null}
          <Button
            variant={cardTotal > 0 ? "secondary" : "primary"}
            size="md"
            label="Add cards"
            leadingIcon="add"
            style={cardTotal > 0 ? undefined : styles.flex}
            onPress={addCards}
          />
        </View>
      ) : null}
      {deckActions.sheets}
    </View>
  );
}

/** How far through the deck the user is, as one split bar with its legend. */
function DeckProgress({
  onTrack,
  due,
  unseen,
  suspended,
}: {
  onTrack: number;
  due: number;
  unseen: number;
  suspended: number;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const parts = [
    { key: "track", count: onTrack, label: "on track", color: colors.accent },
    { key: "due", count: due, label: "due", color: colors.dueDot },
    { key: "unseen", count: unseen, label: "not started", color: colors.bgActive },
    ...(suspended > 0
      ? [{ key: "suspended", count: suspended, label: "suspended", color: colors.fgQuaternary }]
      : []),
  ];
  const label = parts.map((part) => `${part.count} ${part.label}`).join(", ");
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionTitle}>
        Progress
      </Text>
      <View style={[styles.group, styles.groupPadded]}>
        <View style={styles.bar} accessible accessibilityRole="image" accessibilityLabel={label}>
          {parts.map((part) =>
            part.count > 0 ? (
              <View
                key={part.key}
                style={{
                  flexGrow: part.count,
                  backgroundColor: part.color,
                  opacity: part.key === "suspended" ? 0.45 : 1,
                }}
              />
            ) : null,
          )}
        </View>
        <View style={styles.legend} importantForAccessibility="no-hide-descendants">
          {parts.map((part) => (
            <View key={part.key} style={styles.legendItem}>
              <View
                style={[
                  styles.legendDot,
                  { backgroundColor: part.color },
                  part.key === "unseen" && styles.legendDotEmpty,
                ]}
              />
              <Text style={styles.legendText}>
                <Text style={styles.legendCount}>{part.count.toLocaleString()}</Text> {part.label}
              </Text>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

/** Cards due each day, as small bars: the web panel's 30-day preview. */
function ForecastBars({ days }: { days: DeckForecast["days"] }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const height = 56;
  const max = days.reduce((m, day) => Math.max(m, day.total), 0);
  const scale = max > 0 ? height / max : 0;
  return (
    <View>
      <View
        style={[styles.chart, { height }]}
        accessible
        accessibilityRole="image"
        accessibilityLabel={
          days.length > 0
            ? `Cards due each day for the next ${days.length} days, up to ${max} a day`
            : "Loading the forecast"
        }
      >
        {days.map((day) => (
          <View key={day.date} style={styles.chartCol}>
            {day.total > 0 ? (
              <View style={[styles.chartBar, { height: Math.max(2, day.total * scale) }]} />
            ) : null}
          </View>
        ))}
      </View>
      <View style={styles.chartAxis} importantForAccessibility="no-hide-descendants">
        <Text style={styles.axisText}>Today</Text>
        <Text style={styles.axisText}>
          {days.length > 0 ? forecastDate(days[days.length - 1].date) : `In ${FORECAST_DAYS} days`}
        </Text>
      </View>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bgCanvas },
    content: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 24, gap: 12 },
    pressed: { opacity: 0.6 },
    flex: { flex: 1, minWidth: 0 },
    intro: { gap: 2 },
    title: {
      fontSize: 28,
      lineHeight: 34,
      fontWeight: "700",
      letterSpacing: -0.4,
      color: colors.fgPrimary,
    },
    meta: { fontSize: 15, lineHeight: 20, color: colors.fgTertiary },
    pausedNote: { marginTop: 4, fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    dock: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: 20,
      paddingTop: 10,
      backgroundColor: colors.bgCanvas,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.line,
    },
    message: { gap: 10 },
    messageText: { fontSize: 15, lineHeight: 20, color: colors.fgPrimary },
    notice: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
    noticeText: { flex: 1, fontSize: 15, lineHeight: 21, color: colors.fgPrimary },
    noticeStrong: { fontWeight: "600" },
    section: { gap: 8, marginTop: 12 },
    // Card text lines up with the section title above it.
    cardList: { paddingHorizontal: 4 },
    sectionHead: {
      flexDirection: "row",
      alignItems: "baseline",
      justifyContent: "space-between",
      gap: 12,
    },
    sectionTitle: {
      paddingHorizontal: 4,
      fontSize: 17,
      lineHeight: 22,
      fontWeight: "600",
      color: colors.fgPrimary,
    },
    sectionLink: {
      paddingHorizontal: 4,
      fontSize: 15,
      lineHeight: 20,
      color: colors.accentInk,
    },
    group: {
      backgroundColor: colors.bgSurface,
      borderRadius: radius.xl3,
      borderColor: colors.line,
      borderWidth: StyleSheet.hairlineWidth,
      overflow: "hidden",
    },
    groupPadded: { padding: 16, gap: 12 },
    groupNote: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      minHeight: 52,
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    rowLine: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.line,
    },
    rowPressed: { backgroundColor: colors.bgHover },
    rowLabel: { fontSize: 16, lineHeight: 21, color: colors.fgPrimary },
    rowDetail: { marginTop: 1, fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    rowValue: { flexShrink: 1, fontSize: 15, lineHeight: 20, color: colors.fgTertiary },
    bar: {
      flexDirection: "row",
      gap: 2,
      height: 8,
      borderRadius: 4,
      overflow: "hidden",
      backgroundColor: colors.bgActive,
    },
    legend: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 6 },
    legendItem: { flexDirection: "row", alignItems: "center", gap: 6 },
    legendDot: { width: 8, height: 8, borderRadius: 4 },
    legendDotEmpty: { borderWidth: 1, borderColor: colors.lineStrong },
    legendText: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    legendCount: { fontWeight: "600", color: colors.fgPrimary },
    chart: { flexDirection: "row", alignItems: "flex-end", gap: 2 },
    chartCol: { flex: 1, minWidth: 0, justifyContent: "flex-end" },
    chartBar: {
      backgroundColor: colors.accent,
      borderTopLeftRadius: 2,
      borderTopRightRadius: 2,
    },
    chartAxis: {
      flexDirection: "row",
      justifyContent: "space-between",
      marginTop: 6,
      paddingTop: 6,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.line,
    },
    axisText: { fontSize: 12, lineHeight: 16, color: colors.fgTertiary },
    stars: { flexDirection: "row", gap: 4 },
    empty: { alignItems: "center", gap: 4, paddingVertical: 24 },
    emptyTitle: {
      fontSize: 17,
      lineHeight: 22,
      fontWeight: "600",
      color: colors.fgPrimary,
      marginTop: 12,
    },
    emptyBody: {
      fontSize: 13,
      lineHeight: 18,
      color: colors.fgTertiary,
      textAlign: "center",
    },
  });
}
