import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { ReviewHeatmapData } from "@deephaus/api-client";
import {
  AdvancedStatsContent,
  type AdvancedStatsDeckOption,
} from "@/components/dashboard/advanced-stats-sheet";
import { LeaderboardPanel } from "@/components/dashboard/leaderboard-panel";
import { ReviewHeatmap } from "@/components/review-heatmap";
import { Card } from "@/components/ui/card";
import { DeckSelect } from "@/components/ui/deck-select";
import { ScreenHeader } from "@/components/ui/screen-header";
import { useRefreshOnResume } from "@/hooks/use-refresh-on-resume";
import { deckDisplayName } from "@/lib/deck-name";
import { peekInsights, readInsights, saveInsights } from "@/lib/insights-cache";
import { offlineData } from "@/lib/offline-data";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { useOnline } from "@/lib/use-online";

const DECKS_KEY = "decks";

function heatmapKey(year: number): string {
  return `heatmap:${year}`;
}

export default function InsightsScreen() {
  const { deckId } = useLocalSearchParams<{ deckId?: string }>();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  // Everything opens on what was last seen and refreshes behind it. Nothing
  // waits for the deck list: until it comes, the filter offers All decks only.
  const [deckOptions, setDeckOptions] = useState<AdvancedStatsDeckOption[]>(
    () => peekInsights<AdvancedStatsDeckOption[]>(DECKS_KEY) ?? [],
  );
  const [year, setYear] = useState(new Date().getFullYear());
  const [heatmapData, setHeatmapData] = useState<ReviewHeatmapData | null>(
    () => peekInsights<ReviewHeatmapData>(heatmapKey(new Date().getFullYear())) ?? null,
  );
  // The drawer keeps Insights mounted, so reload whenever it's shown again
  // (after a session, say) and on pull to refresh.
  const [refreshKey, setRefreshKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const focusedOnce = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedOnce.current) setRefreshKey((key) => key + 1);
      focusedOnce.current = true;
    }, []),
  );
  const refresh = useCallback(() => {
    setRefreshing(true);
    setRefreshKey((key) => key + 1);
    setTimeout(() => setRefreshing(false), 600);
  }, []);
  // Back from the background, at the day's rollover, or when reviews from
  // another device sync in. The stats and leaderboard come from the server,
  // so offline only what this device holds reloads.
  const online = useOnline();
  const [localKey, setLocalKey] = useState(0);
  useRefreshOnResume(
    useCallback(() => {
      if (online) setRefreshKey((key) => key + 1);
      else setLocalKey((key) => key + 1);
    }, [online]),
    { syncGapMs: 60_000 },
  );

  useEffect(() => {
    let active = true;
    void readInsights<AdvancedStatsDeckOption[]>(DECKS_KEY).then((saved) => {
      if (active && saved) setDeckOptions((current) => (current.length > 0 ? current : saved));
    });
    void offlineData
      .listDecks()
      .then(({ decks }) => {
        if (!active) return;
        const options = decks.map((deck) => ({
          id: deck.id,
          title: deckDisplayName(deck.title),
        }));
        setDeckOptions(options);
        void saveInsights(DECKS_KEY, options);
      })
      // The saved list (or All decks alone) stays.
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [refreshKey, localKey]);

  useEffect(() => {
    let active = true;
    const key = heatmapKey(year);
    let fresh = false;
    void readInsights<ReviewHeatmapData>(key).then((saved) => {
      if (active && !fresh) setHeatmapData(saved ?? null);
    });
    void offlineData
      .getReviewHeatmap(year)
      .then((data) => {
        fresh = true;
        if (!active) return;
        setHeatmapData(data);
        void saveInsights(key, data);
      })
      // A saved year stays; without one the grid is simply empty.
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [year, refreshKey, localKey]);

  const initialDeckId = useMemo(
    () => (typeof deckId === "string" && deckId ? deckId : null),
    [deckId],
  );

  const yearOptions = useMemo(() => {
    const current = new Date().getFullYear();
    return [current, current - 1, current - 2].map((y) => ({ id: String(y), label: String(y) }));
  }, []);

  return (
    <View style={styles.root}>
      <ScreenHeader sidebar title="Insights" />
      <AdvancedStatsContent
        deckOptions={deckOptions}
        initialDeckId={initialDeckId}
        refreshKey={refreshKey}
        refreshing={refreshing}
        onRefresh={refresh}
        activity={
          <Card padding={16}>
            <View style={styles.activityHeader}>
              <Text style={styles.activityTitle}>Activity</Text>
              <DeckSelect
                small
                value={String(year)}
                title="Year"
                options={yearOptions}
                selectedId={String(year)}
                onSelect={(opt) => setYear(parseInt(opt.id, 10))}
                style={styles.yearSelect}
              />
            </View>
            <ReviewHeatmap
              year={year}
              counts={heatmapData?.counts ?? {}}
              forecast={heatmapData?.forecast ?? {}}
              today={heatmapData?.today}
            />
          </Card>
        }
      >
        <LeaderboardPanel refreshKey={refreshKey} />
      </AdvancedStatsContent>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bgCanvas },
    activityHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: 12,
    },
    activityTitle: {
      fontSize: 17,
      lineHeight: 22,
      fontWeight: "600",
      color: colors.fgPrimary,
    },
    // The select fills its parent, so in a row it needs a set width.
    yearSelect: { width: 96 },
  });
}
