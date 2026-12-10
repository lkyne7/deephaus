import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  View,
} from "react-native";
import { useDeckActions, type DeckActionsDeck } from "@/components/deck-actions";
import { LoadError } from "@/components/load-error";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FeaturedIcon } from "@/components/ui/featured-icon";
import { Field } from "@/components/ui/input";
import { FilterMenuPill, FilterPills } from "@/components/ui/filter-pills";
import { Icon } from "@/components/ui/icon";
import { NativeContextMenu } from "@/components/ui/native-menu";
import { ProgressBar } from "@/components/ui/progress-bar";
import { SurfaceRowsSkeleton } from "@/components/ui/skeleton-patterns";
import {
  ScreenHeader,
  searchListKeyboardDismiss,
} from "@/components/ui/screen-header";
import { UIText } from "@/components/ui/text";
import { useRefreshOnResume } from "@/hooks/use-refresh-on-resume";
import { formatDeckName } from "@/lib/deck-name";
import {
  deckMetaLine,
  keepDeckFlags,
  seenLabel,
  toDeckRows,
  visibleDeckRows,
  type DeckFilter,
  type DeckRow,
  type DeckSort,
} from "@/lib/deck-rows";
import { haptics } from "@/lib/haptics";
import { offlineData } from "@/lib/offline-data";
import { useAuth } from "@/lib/auth-context";
import { peekScreen, readScreen, saveScreen, SCREEN_KEYS } from "@/lib/screen-cache";
import { openDeck, openSection } from "@/lib/sections";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import type { DashboardStats, StudyDeckOption } from "@deephaus/api-client";

const FILTERS: Array<{ value: DeckFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "study", label: "To study" },
  { value: "paused", label: "Paused" },
];

const SORTS: Array<{ value: DeckSort; label: string }> = [
  { value: "due", label: "Most to study" },
  { value: "recent", label: "Recently reviewed" },
  { value: "name", label: "Name" },
];

export default function StudyHubScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const userId = useAuth().session?.user?.id;
  // Both start from what the list showed last, so it opens filled in.
  const [decks, setDecks] = useState<StudyDeckOption[]>(
    () => peekScreen<StudyDeckOption[]>(userId, SCREEN_KEYS.studyDecks) ?? [],
  );
  const [stats, setStats] = useState<DashboardStats | null>(
    () => peekScreen<DashboardStats>(userId, SCREEN_KEYS.dashboardStats) ?? null,
  );
  const [loading, setLoading] = useState(
    () => peekScreen(userId, SCREEN_KEYS.studyDecks) === undefined,
  );
  const [loadFailed, setLoadFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<DeckFilter>("all");
  const [sort, setSort] = useState<DeckSort>("due");

  const load = useCallback(async () => {
    try {
      const [{ decks: items }, nextStats] = await Promise.all([
        offlineData.listDecks(),
        offlineData.getDashboardStats().catch(() => null),
      ]);
      setDecks((current) => keepDeckFlags(current, items));
      void saveScreen(SCREEN_KEYS.studyDecks, items);
      // Keep the last numbers if this refresh could not get them.
      setStats((current) => nextStats ?? current);
      if (nextStats) void saveScreen(SCREEN_KEYS.dashboardStats, nextStats);
      setLoadFailed(false);
    } catch {
      // Keep any decks already shown; with none, say it failed rather than
      // "No decks yet".
      setLoadFailed(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  // After a restart the saved list is on disk; a fresh one that got here first wins.
  useEffect(() => {
    if (!userId) return;
    let current = true;
    void readScreen<StudyDeckOption[]>(SCREEN_KEYS.studyDecks).then((saved) => {
      if (!current || !saved) return;
      setDecks((shown) => (shown.length > 0 ? shown : saved));
      setLoading(false);
    });
    void readScreen<DashboardStats>(SCREEN_KEYS.dashboardStats).then((saved) => {
      if (current && saved) setStats((shown) => shown ?? saved);
    });
    return () => {
      current = false;
    };
  }, [userId]);

  // Refetch on focus so counts are fresh after a session and a first load that
  // raced the initial sync doesn't leave the list empty.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );
  // Also after a night in the background, at the day's rollover and when
  // another device's changes sync in.
  useRefreshOnResume(load);

  const rows = useMemo(() => toDeckRows(decks, stats), [decks, stats]);
  const visible = useMemo(
    () => visibleDeckRows(rows, { query: search, filter, sort }),
    [rows, search, filter, sort],
  );
  // Paused decks are set aside, so they don't count as work waiting.
  const hasWork = rows.some((row) => row.status === "study");
  const sortLabel = SORTS.find((option) => option.value === sort)?.label ?? "Sort";
  const filtering = filter !== "all" || search.trim().length > 0;

  const deckActions = useDeckActions({
    omit: ["study"],
    onRenamed: (deck, name) =>
      setDecks((prev) => prev.map((d) => (d.id === deck.id ? { ...d, title: name } : d))),
    onDuplicated: () => void load(),
    onDeleted: (deckId) => setDecks((prev) => prev.filter((d) => d.id !== deckId)),
    onPublishedChange: (deck, published) =>
      setDecks((prev) => prev.map((d) => (d.id === deck.id ? { ...d, is_published: published } : d))),
    // No reload here: with uploads still queued the list is read from this
    // device, which hasn't heard of the pause yet, and the row would snap
    // back. The reload after the next sync brings the new totals.
    onPausedChange: (deck, paused) =>
      setDecks((prev) => prev.map((d) => (d.id === deck.id ? { ...d, paused } : d))),
    // New limits change what is left to study today.
    onSettingsSaved: () => void load(),
  });

  return (
    <>
      <ScreenHeader
        sidebar
        title="Decks"
        search={{
          placeholder: "Search decks",
          onChangeText: setSearch,
          onCancel: () => setSearch(""),
        }}
      />
      {loading ? (
        <SurfaceRowsSkeleton
          rows={7}
          trailing="study"
          label="Loading your decks"
          style={styles.skeleton}
        />
      ) : (
        // Virtualised: an imported Anki library can hold hundreds of decks,
        // each row with its own native menu.
        <FlatList
          data={rows.length === 0 ? [] : visible}
          keyExtractor={(row) => row.id}
          renderItem={({ item }) => (
            <DeckListRow row={item} menu={deckActions.entriesFor(toActionsDeck(item))} />
          )}
          ItemSeparatorComponent={() => <View style={styles.separator} />}
          contentContainerStyle={styles.content}
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={searchListKeyboardDismiss}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void load();
              }}
              tintColor={colors.accent}
            />
          }
          ListHeaderComponent={
            <View style={styles.listHeader}>
              {Platform.OS !== "ios" ? (
                <Field
                  leadingIcon="search"
                  placeholder="Search decks"
                  value={search}
                  onChangeText={setSearch}
                  returnKeyType="search"
                />
              ) : null}
              {rows.length > 0 ? (
                <FilterPills
                  style={styles.pills}
                  options={FILTERS.map((option) => ({
                    ...option,
                    count: option.value === "all" ? rows.length : undefined,
                  }))}
                  value={filter}
                  onChange={setFilter}
                  accessibilityLabel="Filter decks"
                  trailing={
                    <FilterMenuPill
                      icon="sort"
                      label={sortLabel}
                      accessibilityLabel={`Sort: ${sortLabel}`}
                      active={false}
                      entries={SORTS.map((option) => ({
                        label: option.label,
                        selected: sort === option.value,
                        onPress: () => {
                          haptics.selection();
                          setSort(option.value);
                        },
                      }))}
                    />
                  }
                />
              ) : null}
              {rows.length > 0 && !hasWork && !filtering ? (
                <View style={styles.caughtUp}>
                  <UIText variant="subtitle">You're all caught up</UIText>
                  <UIText variant="muted">
                    No cards are due right now. Open a deck below to study more.
                  </UIText>
                </View>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            rows.length === 0 && loadFailed ? (
              <LoadError
                title="Couldn't load your decks"
                onRetry={() => {
                  setLoading(true);
                  void load();
                }}
              />
            ) : rows.length === 0 ? (
              <Card padding={20} style={styles.empty}>
                <FeaturedIcon icon="folder" variant="gray" size="lg" />
                <UIText variant="subtitle" style={styles.emptyTitle}>
                  No decks yet
                </UIText>
                <UIText variant="muted" style={styles.emptyBody}>
                  Make cards from a topic, notes or a link, or add a deck from Community.
                </UIText>
                <Button
                  variant="primary"
                  size="md"
                  label="Make cards"
                  onPress={() => openSection("create", { fresh: String(Date.now()) })}
                  style={{ marginTop: 12 }}
                />
              </Card>
            ) : (
              <Card padding={20} style={styles.empty}>
                <FeaturedIcon icon="search" variant="gray" size="lg" />
                <UIText variant="subtitle" style={styles.emptyTitle}>
                  No matching decks
                </UIText>
                <UIText variant="muted" style={styles.emptyBody}>
                  {filter === "paused"
                    ? "No decks are paused."
                    : filter === "study"
                      ? "Nothing is waiting to be studied."
                      : "Try a different deck name."}
                </UIText>
                {filter !== "all" ? (
                  <Button
                    variant="secondary"
                    size="md"
                    label="Show all decks"
                    onPress={() => setFilter("all")}
                    style={{ marginTop: 12 }}
                  />
                ) : null}
              </Card>
            )
          }
        />
      )}
      {deckActions.sheets}
    </>
  );
}

function toActionsDeck(row: DeckRow): DeckActionsDeck {
  return {
    id: row.id,
    title: row.title,
    cardCount: row.total,
    isPublished: row.isPublished,
    isCommunity: row.isCommunity,
    paused: row.paused,
  };
}

function DeckListRow({
  row,
  menu,
}: {
  row: DeckRow;
  menu: ReturnType<ReturnType<typeof useDeckActions>["entriesFor"]>;
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const deckName = formatDeckName(row.title);
  const seen = seenLabel(row);
  const today =
    row.status === "paused"
      ? "Paused"
      : row.status === "empty"
        ? null
        : row.status === "caught-up"
          ? "Caught up"
          : [row.due > 0 ? `${row.due} due` : null, row.fresh > 0 ? `${row.fresh} new` : null]
              .filter(Boolean)
              .join(", ");

  return (
    <NativeContextMenu label={row.title} entries={menu}>
      {({ onLongPress }) => (
        <View style={[styles.row, row.paused && styles.rowPaused]}>
          <Pressable
            onPress={() => openDeck(row.id)}
            onLongPress={onLongPress}
            accessibilityRole="button"
            accessibilityLabel={[row.title, deckMetaLine(row), today, seen].filter(Boolean).join(", ")}
            accessibilityHint="Opens the deck. Touch and hold for more actions."
            style={({ pressed }) => [styles.rowMain, pressed && { opacity: 0.6 }]}
          >
            {deckName.path != null && (
              <UIText variant="label" style={styles.deckPath} numberOfLines={1}>
                {deckName.path}
              </UIText>
            )}
            <UIText style={styles.deckTitle} numberOfLines={2}>
              {deckName.title}
            </UIText>
            <UIText variant="muted" numberOfLines={1}>
              {deckMetaLine(row)}
            </UIText>
            {row.status === "study" ? (
              <View style={styles.counts}>
                {row.due > 0 ? <CountTag color={colors.dueDot} label={`${row.due} due`} /> : null}
                {row.fresh > 0 ? <CountTag color={colors.accent} label={`${row.fresh} new`} /> : null}
              </View>
            ) : today ? (
              <UIText variant="muted">{today}</UIText>
            ) : null}
            {row.seenShare != null ? (
              <ProgressBar value={row.seenShare} height={3} style={styles.progress} />
            ) : null}
          </Pressable>
          {row.status === "empty" ? (
            <Button
              variant="secondary"
              size="sm"
              label="Add cards"
              onPress={() => openSection("create", { deck: row.id, deckName: row.title })}
            />
          ) : row.paused ? null : (
            <Pressable
              onPress={() => {
                haptics.selection();
                router.push(`/study/${row.id}`);
              }}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`Study ${row.title}`}
              style={({ pressed }) => [
                styles.study,
                row.status === "study" && styles.studyReady,
                pressed && { opacity: 0.6 },
              ]}
            >
              <Icon
                name="play"
                size={16}
                color={row.status === "study" ? colors.actionBrandFg : colors.fgTertiary}
              />
            </Pressable>
          )}
        </View>
      )}
    </NativeContextMenu>
  );
}

function CountTag({ color, label }: { color: string; label: string }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.countTag}>
      <View style={[styles.countDot, { backgroundColor: color }]} />
      <UIText variant="muted" style={styles.countLabel}>
        {label}
      </UIText>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    // Under the large title, where the first row will be.
    skeleton: { paddingTop: 8, paddingHorizontal: 20 },
    content: { paddingTop: 8, paddingBottom: 32, paddingHorizontal: 20 },
    listHeader: { gap: 12, paddingBottom: 12 },
    // Full width, so the pills scroll to the screen edges like Cards'.
    pills: { marginHorizontal: -20 },
    separator: { height: 10 },
    empty: { alignItems: "center", gap: 4 },
    emptyTitle: { marginTop: 12 },
    emptyBody: { textAlign: "center" },
    caughtUp: { gap: 2, paddingBottom: 4 },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      paddingLeft: 16,
      paddingRight: 14,
      backgroundColor: colors.bgSurface,
      borderRadius: radius.xl3,
      borderColor: colors.line,
      borderWidth: StyleSheet.hairlineWidth,
    },
    rowPaused: { opacity: 0.72 },
    rowMain: {
      flex: 1,
      minWidth: 0,
      gap: 3,
      paddingVertical: 13,
    },
    deckTitle: {
      fontSize: 16,
      lineHeight: 22,
      fontWeight: "500",
      color: colors.fgPrimary,
    },
    deckPath: { fontSize: 11 },
    counts: {
      flexDirection: "row",
      flexWrap: "wrap",
      columnGap: 12,
      rowGap: 2,
    },
    countTag: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
    },
    countDot: {
      width: 6,
      height: 6,
      borderRadius: radius.pill,
    },
    countLabel: { color: colors.fgSecondary, fontVariant: ["tabular-nums"] },
    progress: { marginTop: 6 },
    study: {
      width: 38,
      height: 38,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: radius.pill,
      backgroundColor: colors.bgHover,
    },
    studyReady: { backgroundColor: colors.actionBrandBg },
  });
}
