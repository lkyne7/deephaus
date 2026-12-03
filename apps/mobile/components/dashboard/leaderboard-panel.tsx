import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import type {
  LeaderboardCategory,
  LeaderboardData,
  LeaderboardEntry,
  LeaderboardPeriod,
} from "@deephaus/api-client";
import { Card } from "@/components/ui/card";
import { DeckSelect } from "@/components/ui/deck-select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { api } from "@/lib/api";
import { peekInsights, readInsights, saveInsights } from "@/lib/insights-cache";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { useOnline } from "@/lib/use-online";

/** Study reviews needed in the period before someone is ranked on retention (matches the server). */
const RETENTION_MIN_REVIEWS = 50;

const PERIODS: Array<{ value: LeaderboardPeriod; label: string; phrase: string }> = [
  { value: "week", label: "Week", phrase: "this week" },
  { value: "month", label: "Month", phrase: "this month" },
  { value: "all", label: "All time", phrase: "yet" },
];

type CategoryInfo = {
  id: LeaderboardCategory;
  label: string;
  format: (value: number) => string;
  empty: (phrase: string) => string;
};

const CATEGORIES: CategoryInfo[] = [
  {
    id: "reviews",
    label: "Reviews",
    format: (v) => v.toLocaleString(),
    empty: (phrase) => `No reviews ${phrase}.`,
  },
  {
    id: "streak",
    label: "Streak",
    format: (v) => `${v.toLocaleString()} ${v === 1 ? "day" : "days"}`,
    empty: () => "Nobody has a streak going yet.",
  },
  {
    id: "retention",
    label: "Retention",
    format: (v) =>
      `${(Math.round(v * 1000) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`,
    empty: (phrase) => `Nobody has ${RETENTION_MIN_REVIEWS} study reviews ${phrase}.`,
  },
  {
    id: "learned",
    label: "Cards learned",
    format: (v) => v.toLocaleString(),
    empty: (phrase) => `No new cards learned ${phrase}.`,
  },
];

function infoFor(category: LeaderboardCategory): CategoryInfo {
  return CATEGORIES.find((option) => option.id === category) ?? CATEGORIES[0];
}

const TOP_ROWS = 5;

/** Every board the card can show: each category by period, and streaks once. */
const BOARDS: Array<[LeaderboardPeriod, LeaderboardCategory]> = CATEGORIES.flatMap((option) =>
  option.id === "streak"
    ? [["all", "streak"] as [LeaderboardPeriod, LeaderboardCategory]]
    : PERIODS.map((p) => [p.value, option.id] as [LeaderboardPeriod, LeaderboardCategory]),
);

function leaderboardKey(period: LeaderboardPeriod, category: LeaderboardCategory): string {
  return `leaderboard:${period}:${category}`;
}

/** The rows under the top: the people around you, or just your own row. */
function rowsBelow(board: LeaderboardData, top: LeaderboardEntry[]): LeaderboardEntry[] {
  if (top.some((entry) => entry.isMe)) return [];
  const lastTopRank = top.at(-1)?.rank ?? 0;
  const around = (board.around ?? []).filter((entry) => entry.rank > lastTopRank);
  if (around.length > 0) return around;
  if (!board.me) return [];
  return [
    {
      rank: board.me.rank,
      username: "You",
      reviews: board.me.reviews,
      value: board.me.value,
      isMe: true,
    },
  ];
}

/** `refreshKey` changes when Insights is shown again or pulled down: load again. */
export function LeaderboardPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [period, setPeriod] = useState<LeaderboardPeriod>("week");
  const [category, setCategory] = useState<LeaderboardCategory>("reviews");
  // The last board seen opens at once; a fresh one replaces it when it comes.
  const [data, setData] = useState<LeaderboardData | null>(
    () => peekInsights<LeaderboardData>(leaderboardKey("week", "reviews")) ?? null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const online = useOnline();
  // The board (period and category) the rows on screen belong to; null when there are none.
  const shownBoard = useRef<string | null>(null);
  const request = useRef(0);
  // Whether the other boards have been fetched in the background yet.
  const warmed = useRef(false);
  // The period switch's height, kept for the streak note so the card doesn't jump.
  const [periodHeight, setPeriodHeight] = useState<number | undefined>(undefined);
  // Streaks are current runs, so the period does not apply to them.
  const effectivePeriod: LeaderboardPeriod = category === "streak" ? "all" : period;

  const load = useCallback(
    async (targetPeriod: LeaderboardPeriod, targetCategory: LeaderboardCategory) => {
      const asked = ++request.current;
      const board = `${targetPeriod}:${targetCategory}`;
      const key = leaderboardKey(targetPeriod, targetCategory);
      if (shownBoard.current !== board) {
        // The board saved from last time goes up while a fresh one loads.
        const saved = await readInsights<LeaderboardData>(key);
        if (asked !== request.current) return;
        if (saved) {
          shownBoard.current = board;
          setData(saved);
        }
      }
      // A board on screen (fresh or saved) stays up while it refreshes, and
      // stays if the refresh fails.
      const refreshing = shownBoard.current === board;
      if (!online) {
        setLoading(false);
        if (!refreshing) setError("The leaderboard needs an internet connection.");
        return;
      }
      setLoading(!refreshing);
      setError(null);
      try {
        const next = await api.getLeaderboard(targetPeriod, targetCategory);
        void saveInsights(key, next);
        if (!warmed.current) {
          // Fetch the other boards quietly (ten small requests) and keep them,
          // so switching period or category shows its rows at once.
          warmed.current = true;
          for (const [p, c] of BOARDS) {
            if (p === targetPeriod && c === targetCategory) continue;
            void api
              .getLeaderboard(p, c)
              .then((other) => saveInsights(leaderboardKey(p, c), other))
              .catch(() => undefined);
          }
        }
        if (asked !== request.current) return;
        shownBoard.current = board;
        setData(next);
      } catch {
        if (asked !== request.current || refreshing) return;
        shownBoard.current = null;
        setError("Could not load the leaderboard.");
        setData(null);
      } finally {
        if (asked === request.current) setLoading(false);
      }
    },
    [online],
  );

  useEffect(() => {
    void load(effectivePeriod, category);
  }, [load, effectivePeriod, category, refreshKey]);

  const info = infoFor(category);
  const phrase = PERIODS.find((option) => option.value === effectivePeriod)?.phrase ?? "yet";
  // A board already in memory shows on the tap itself, before load() runs.
  const matches = (d: LeaderboardData | null | undefined) =>
    !!d && d.period === effectivePeriod && (d.category ?? "reviews") === category;
  const shown = matches(data)
    ? data
    : (peekInsights<LeaderboardData>(leaderboardKey(effectivePeriod, category)) ?? data);
  // Another category's numbers never show under this one. Another period's
  // stay up, dimmed, until this one comes.
  const board = shown && (shown.category ?? "reviews") === category ? shown : null;
  const stale = loading || (board !== null && board.period !== effectivePeriod);
  const top = board?.entries.slice(0, TOP_ROWS) ?? [];
  const below = board ? rowsBelow(board, top) : [];

  return (
    <Card padding={16}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>Leaderboard</Text>
          <DeckSelect
            small
            value={info.label}
            title="Leaderboard"
            options={CATEGORIES}
            selectedId={category}
            onSelect={(option) => setCategory(option.id)}
            style={styles.categorySelect}
          />
        </View>
        {category === "streak" ? (
          <View style={[styles.streakNote, { minHeight: periodHeight }]}>
            <Text style={styles.noteText}>Current streaks</Text>
          </View>
        ) : (
          <View onLayout={(event) => setPeriodHeight(event.nativeEvent.layout.height)}>
            <SegmentedControl
              options={PERIODS}
              value={period}
              onChange={setPeriod}
              accessibilityLabel="Leaderboard period"
            />
          </View>
        )}
      </View>

      {!board && error ? (
        <View style={styles.stateBox}>
          <Text style={styles.stateText}>{error}</Text>
        </View>
      ) : !board ? (
        <View style={styles.stateBox}>
          <ActivityIndicator color={colors.accent} />
        </View>
      ) : top.length === 0 ? (
        <View style={styles.stateBox}>
          <Text style={styles.stateText}>{info.empty(phrase)}</Text>
        </View>
      ) : (
        <View style={[styles.rows, stale && styles.stale]}>
          {top.map((entry) => (
            <LeaderboardRow
              key={`${entry.rank}-${entry.username}`}
              entry={entry}
              info={info}
              styles={styles}
            />
          ))}
          {below.length > 0 ? (
            <>
              <View style={styles.meDivider} />
              {below.map((entry) => (
                <LeaderboardRow
                  key={`${entry.rank}-${entry.username}`}
                  entry={entry}
                  info={info}
                  styles={styles}
                />
              ))}
            </>
          ) : null}
        </View>
      )}

      {category === "retention" ? (
        <Text style={styles.foot}>
          Study reviews remembered. Needs {RETENTION_MIN_REVIEWS} in the period to be ranked.
        </Text>
      ) : null}
    </Card>
  );
}

function LeaderboardRow({
  entry,
  info,
  styles,
}: {
  entry: LeaderboardEntry;
  info: CategoryInfo;
  styles: ReturnType<typeof createStyles>;
}) {
  const name =
    entry.isMe && entry.username !== "You" ? `${entry.username} (you)` : entry.username;
  return (
    <View style={[styles.row, entry.isMe && styles.rowMe]}>
      <Text style={styles.rankText}>{entry.rank}</Text>
      <Text style={[styles.username, entry.isMe && styles.usernameMe]} numberOfLines={1}>
        {name}
      </Text>
      <Text style={styles.value}>{info.format(entry.value ?? entry.reviews)}</Text>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    header: {
      gap: 10,
      marginBottom: 12,
    },
    titleRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
    },
    title: {
      fontSize: 17,
      lineHeight: 22,
      fontWeight: "600",
      color: colors.fgPrimary,
    },
    // Wide enough for the longest label, "Cards learned".
    categorySelect: {
      width: 150,
    },
    streakNote: {
      justifyContent: "center",
    },
    noteText: {
      fontSize: 13,
      color: colors.fgTertiary,
    },
    stateBox: {
      paddingVertical: 18,
      alignItems: "center",
    },
    stateText: {
      fontSize: 13,
      color: colors.fgTertiary,
      textAlign: "center",
    },
    rows: {
      gap: 4,
    },
    stale: {
      opacity: 0.55,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingVertical: 6,
      paddingHorizontal: 8,
      borderRadius: radius.lg,
    },
    rowMe: {
      backgroundColor: colors.accentSoft,
    },
    meDivider: {
      height: 1,
      backgroundColor: colors.line,
      marginVertical: 4,
    },
    rankText: {
      width: 22,
      fontSize: 13,
      color: colors.fgTertiary,
      fontVariant: ["tabular-nums"],
    },
    username: {
      flex: 1,
      fontSize: 14,
      color: colors.fgPrimary,
    },
    usernameMe: {
      color: colors.accentInk,
    },
    value: {
      fontSize: 13,
      color: colors.fgSecondary,
      fontVariant: ["tabular-nums"],
    },
    foot: {
      marginTop: 10,
      fontSize: 12,
      lineHeight: 16,
      color: colors.fgTertiary,
    },
  });
}
