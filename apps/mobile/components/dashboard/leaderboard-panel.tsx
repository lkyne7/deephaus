import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import type {
  LeaderboardCategory,
  LeaderboardData,
  LeaderboardEntry,
  LeaderboardPeriod,
} from "@deephaus/api-client";
import { Card } from "@/components/ui/card";
import { Icon, type IconName } from "@/components/ui/icon";
import { ProgressBar } from "@/components/ui/progress-bar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { api } from "@/lib/api";
import { peekInsights, readInsights, saveInsights } from "@/lib/insights-cache";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";
import { useOnline } from "@/lib/use-online";

/** Study reviews needed in the period before someone is ranked on retention (matches the server). */
const RETENTION_MIN_REVIEWS = 50;

const MEDAL = { gold: "#D9A43A", silver: "#A3A9B3", bronze: "#C07F4E" } as const;

const PERIODS: Array<{ value: LeaderboardPeriod; label: string; phrase: string }> = [
  { value: "week", label: "Week", phrase: "this week" },
  { value: "month", label: "Month", phrase: "this month" },
  { value: "all", label: "All time", phrase: "so far" },
];

type CategoryInfo = {
  value: LeaderboardCategory;
  label: string;
  format: (value: number) => string;
  gap: (diff: number) => string;
  pass: (diff: number, name: string) => string;
  join: (phrase: string) => string;
  foot: string;
};

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

function points(share: number): string {
  return (Math.round(share * 1000) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 });
}

const CATEGORIES: CategoryInfo[] = [
  {
    value: "reviews",
    label: "Reviews",
    format: (v) => plural(v, "review"),
    gap: (d) => plural(d, "review"),
    pass: (d, name) => `${plural(d, "more review")} to pass ${name}`,
    join: (phrase) => `Review a card ${phrase} to get on the board.`,
    foot: "Cards reviewed. Undone reviews don’t count.",
  },
  {
    value: "streak",
    label: "Streak",
    format: (v) => plural(v, "day"),
    gap: (d) => plural(d, "day"),
    pass: (d, name) => `Keep going ${plural(d, "more day")} to pass ${name}`,
    join: () => "Study today to start a streak.",
    foot: "Current run of days with at least one review, in each person’s own timezone.",
  },
  {
    value: "retention",
    label: "Retention",
    format: (v) => `${points(v)}%`,
    gap: (d) => `${points(d)} points`,
    pass: (d, name) => `${points(d)} points of retention behind ${name}`,
    join: (phrase) =>
      `Do ${RETENTION_MIN_REVIEWS} study reviews ${phrase === "so far" ? "" : `${phrase} `}to qualify.`,
    foot: `Share of study reviews remembered (anything but Again). Needs ${RETENTION_MIN_REVIEWS} study reviews in the period.`,
  },
  {
    value: "learned",
    label: "Learned",
    format: (v) => plural(v, "card"),
    gap: (d) => plural(d, "card"),
    pass: (d, name) => `${plural(d, "more new card")} to pass ${name}`,
    join: (phrase) => `Learn a new card ${phrase} to get on the board.`,
    foot: "New cards studied for the first time.",
  },
];

function infoFor(category: LeaderboardCategory | undefined): CategoryInfo {
  return CATEGORIES.find((option) => option.value === category) ?? CATEGORIES[0];
}

function valueOf(entry: { value?: number; reviews: number }): number {
  return entry.value ?? entry.reviews;
}

function nameOf(entry: { username: string; isMe?: boolean }): string {
  return entry.isMe ? "You" : `@${entry.username}`;
}

/** Whole units need one more to pass; retention is a plain gap. */
function passGap(category: LeaderboardCategory, theirs: number, mine: number): number {
  return category === "retention" ? theirs - mine : theirs - mine + 1;
}

/** Up to three people ranked in the top three (ties can push a fourth out). */
function podiumOf(entries: LeaderboardEntry[]): LeaderboardEntry[] {
  return entries.filter((entry) => entry.rank <= 3).slice(0, 3);
}

const TOP_ROWS = 10;

type Styles = ReturnType<typeof createStyles>;

function leaderboardKey(period: LeaderboardPeriod, category: LeaderboardCategory): string {
  return `leaderboard:${period}:${category}`;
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

  const phrase = PERIODS.find((option) => option.value === period)?.phrase ?? "";
  // While the next board loads the previous one stays, dimmed, in its own units.
  const shownCategory = data?.category ?? "reviews";
  const info = infoFor(shownCategory);
  const entries = data?.entries.slice(0, TOP_ROWS) ?? [];
  const podium = podiumOf(entries);
  const rest = entries.filter((entry) => !podium.includes(entry));
  const around = data?.around ?? [];
  const stale = loading || shownCategory !== category;

  return (
    <Card padding={16}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Text style={styles.title}>Leaderboard</Text>
          {category === "streak" ? <Text style={styles.note}>Current streaks</Text> : null}
        </View>
        <SegmentedControl
          options={CATEGORIES}
          value={category}
          onChange={setCategory}
          accessibilityLabel="Leaderboard category"
        />
        {category === "streak" ? null : (
          <SegmentedControl
            options={PERIODS}
            value={period}
            onChange={setPeriod}
            accessibilityLabel="Leaderboard period"
          />
        )}
      </View>

      {!data && loading ? (
        <View style={styles.stateBox}>
          <ActivityIndicator color={colors.accent} />
        </View>
      ) : error ? (
        <View style={styles.stateBox}>
          <Text style={styles.stateText}>{error}</Text>
        </View>
      ) : data ? (
        <View style={[styles.body, stale && styles.stale]}>
          <Standing data={data} info={info} phrase={phrase} styles={styles} colors={colors} />
          {entries.length === 0 ? (
            <View style={styles.stateBox}>
              <Text style={styles.stateText}>
                {shownCategory === "retention"
                  ? `Nobody has ${RETENTION_MIN_REVIEWS} study reviews ${phrase} yet.`
                  : "Nobody is on this board yet. Be the first."}
              </Text>
            </View>
          ) : (
            <>
              <Podium top={podium} info={info} styles={styles} colors={colors} />
              {rest.length > 0 || around.length > 0 ? (
                <View style={styles.rows}>
                  {rest.map((entry) => (
                    <Row key={`${entry.rank}-${entry.username}`} entry={entry} info={info} styles={styles} />
                  ))}
                  {around.length > 0 ? (
                    <>
                      <View style={styles.gap} accessibilityElementsHidden importantForAccessibility="no">
                        <Icon name="more" size={16} color={colors.fgQuaternary} />
                      </View>
                      {around.map((entry) => (
                        <Row key={`${entry.rank}-${entry.username}`} entry={entry} info={info} styles={styles} />
                      ))}
                    </>
                  ) : null}
                </View>
              ) : null}
            </>
          )}
        </View>
      ) : null}

      <Text style={styles.foot}>{info.foot}</Text>
    </Card>
  );
}

function Line({
  icon,
  text,
  muted,
  styles,
  colors,
}: {
  icon: IconName;
  text: string;
  muted?: boolean;
  styles: Styles;
  colors: ThemeColors;
}) {
  return (
    <View style={styles.line}>
      <Icon name={icon} size={14} color={muted ? colors.fgQuaternary : colors.accentInk} style={styles.lineIcon} />
      <Text style={[styles.lineText, muted && styles.lineMuted]}>{text}</Text>
    </View>
  );
}

function Standing({
  data,
  info,
  phrase,
  styles,
  colors,
}: {
  data: LeaderboardData;
  info: CategoryInfo;
  phrase: string;
  styles: Styles;
  colors: ThemeColors;
}) {
  const { me, total } = data;
  const ahead = data.ahead ?? null;
  const behind = data.behind ?? null;
  const leader = data.leader ?? null;

  if (!me) {
    return (
      <View style={[styles.standing, styles.standingOut]}>
        <Text style={styles.eyebrow}>Your standing</Text>
        <Text style={styles.rank}>–</Text>
        <Text style={styles.lineText}>{info.join(phrase)}</Text>
        {leader ? (
          <Line
            icon="trophy"
            text={`@${leader.username} leads with ${info.format(leader.value)}`}
            muted
            styles={styles}
            colors={colors}
          />
        ) : null}
      </View>
    );
  }

  const mine = valueOf(me);
  const first = me.rank === 1;
  const percentile = me.percentile ?? null;
  const share = leader && leader.value > 0 ? Math.min(1, mine / leader.value) : 1;
  const category = data.category ?? "reviews";

  return (
    <View
      style={[styles.standing, first && styles.standingFirst]}
      accessible
      accessibilityLabel={`Your standing: number ${me.rank}${total ? ` of ${total}` : ""}, ${info.format(mine)}`}
    >
      <Text style={styles.eyebrow}>Your standing</Text>
      <View style={styles.rankRow}>
        {first ? <Icon name="trophy" size={24} color={MEDAL.gold} /> : null}
        <Text style={styles.rank}>#{me.rank}</Text>
        {total ? <Text style={styles.of}>of {total.toLocaleString()}</Text> : null}
        {percentile && percentile <= 50 && !first ? (
          <View style={styles.pill}>
            <Text style={styles.pillText}>Top {percentile}%</Text>
          </View>
        ) : null}
      </View>
      <Text style={styles.value}>{info.format(mine)}</Text>

      {first ? (
        <Line
          icon="trophy"
          text={
            behind
              ? behind.value === mine
                ? `Number one, tied with @${behind.username}`
                : `Number one, ${info.gap(mine - behind.value)} ahead of @${behind.username}`
              : "Number one. Nobody else is on the board yet."
          }
          styles={styles}
          colors={colors}
        />
      ) : null}
      {!first && ahead ? (
        <Line
          icon="arrowUp"
          text={info.pass(passGap(category, ahead.value, mine), `@${ahead.username}`)}
          styles={styles}
          colors={colors}
        />
      ) : null}
      {!first && behind ? (
        <Line
          icon="arrowDownward"
          text={
            behind.value === mine
              ? `@${behind.username} is level with you`
              : `@${behind.username} is ${info.gap(mine - behind.value)} behind you`
          }
          muted
          styles={styles}
          colors={colors}
        />
      ) : null}
      {!first && leader ? (
        <View style={styles.race}>
          <View style={styles.raceLabels}>
            <Text style={styles.raceText}>You</Text>
            <Text style={[styles.raceText, styles.raceLeader]} numberOfLines={1}>
              @{leader.username} · {info.format(leader.value)}
            </Text>
          </View>
          <ProgressBar value={Math.max(0.03, share)} height={6} color={colors.accentInk} />
        </View>
      ) : null}
    </View>
  );
}

const PODIUM_ORDER = [1, 0, 2];
const BLOCK_HEIGHT = [52, 36, 24];

function Podium({
  top,
  info,
  styles,
  colors,
}: {
  top: LeaderboardEntry[];
  info: CategoryInfo;
  styles: Styles;
  colors: ThemeColors;
}) {
  if (top.length === 0) return null;
  return (
    <View style={styles.podium} accessibilityLabel="Top three">
      {PODIUM_ORDER.map((index) => {
        const entry = top[index];
        if (!entry) return <View key={index} style={styles.spot} />;
        const medal = entry.rank === 1 ? MEDAL.gold : entry.rank === 2 ? MEDAL.silver : MEDAL.bronze;
        const firstSpot = index === 0;
        return (
          <View
            key={`${entry.rank}-${entry.username}`}
            style={styles.spot}
            accessible
            accessibilityLabel={`Number ${entry.rank}, ${nameOf(entry)}, ${info.format(valueOf(entry))}`}
          >
            <View style={[styles.medal, { backgroundColor: medal }, firstSpot && styles.medalFirst]}>
              {entry.rank === 1 ? (
                <Icon name="trophy" size={firstSpot ? 16 : 13} color="#FFFFFF" />
              ) : (
                <Text style={styles.medalText}>{entry.rank}</Text>
              )}
            </View>
            <Text style={[styles.spotName, entry.isMe && { color: colors.accentInk }]} numberOfLines={1}>
              {nameOf(entry)}
            </Text>
            <Text style={styles.spotValue} numberOfLines={1}>
              {info.format(valueOf(entry))}
            </Text>
            <View
              style={[
                styles.block,
                { height: BLOCK_HEIGHT[index] },
                firstSpot && { backgroundColor: `${MEDAL.gold}29` },
                entry.isMe && { borderColor: colors.accentInk, borderWidth: 1.5 },
              ]}
            >
              <Text style={[styles.blockText, firstSpot && { color: MEDAL.gold }]}>{entry.rank}</Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}

function Row({ entry, info, styles }: { entry: LeaderboardEntry; info: CategoryInfo; styles: Styles }) {
  return (
    <View style={[styles.row, entry.isMe && styles.rowMe]}>
      <Text style={styles.rowRank}>{entry.rank}</Text>
      <Text style={[styles.rowName, entry.isMe && styles.rowNameMe]} numberOfLines={1}>
        {nameOf(entry)}
      </Text>
      <Text style={[styles.rowValue, entry.isMe && styles.rowValueMe]}>{info.format(valueOf(entry))}</Text>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    header: { gap: 10, marginBottom: 14 },
    titleRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" },
    title: { fontSize: 17, lineHeight: 22, fontWeight: "600", color: colors.fgPrimary },
    note: { fontSize: 13, color: colors.fgTertiary },
    stateBox: { paddingVertical: 18, alignItems: "center" },
    stateText: { fontSize: 13, color: colors.fgTertiary, textAlign: "center" },
    body: { gap: 14 },
    stale: { opacity: 0.55 },

    standing: {
      gap: 5,
      padding: 14,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
      backgroundColor: colors.accentSoft,
    },
    standingFirst: { backgroundColor: `${MEDAL.gold}24`, borderColor: `${MEDAL.gold}59` },
    standingOut: { backgroundColor: colors.bgSunken },
    eyebrow: { fontSize: 12, fontWeight: "500", color: colors.fgTertiary },
    rankRow: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
    rank: {
      fontSize: 34,
      lineHeight: 40,
      fontWeight: "700",
      color: colors.fgPrimary,
      fontVariant: ["tabular-nums"],
    },
    of: { fontSize: 14, color: colors.fgSecondary },
    pill: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: 999,
      backgroundColor: colors.bgSurface,
    },
    pillText: { fontSize: 12, fontWeight: "600", color: colors.accentInk },
    value: { fontSize: 15, fontWeight: "600", color: colors.fgPrimary, marginBottom: 2 },
    line: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
    lineIcon: { marginTop: 2 },
    lineText: { flex: 1, fontSize: 14, lineHeight: 19, color: colors.fgPrimary },
    lineMuted: { color: colors.fgTertiary },
    race: { marginTop: 6, gap: 5 },
    raceLabels: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
    raceText: { fontSize: 12, color: colors.fgTertiary },
    raceLeader: { flexShrink: 1, textAlign: "right" },

    podium: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
    spot: { flex: 1, alignItems: "center", minWidth: 0 },
    medal: {
      width: 26,
      height: 26,
      borderRadius: 13,
      alignItems: "center",
      justifyContent: "center",
      marginBottom: 6,
    },
    medalFirst: { width: 32, height: 32, borderRadius: 16 },
    medalText: { fontSize: 12, fontWeight: "700", color: "#FFFFFF" },
    spotName: { fontSize: 13, fontWeight: "600", color: colors.fgPrimary, maxWidth: "100%" },
    spotValue: { fontSize: 12, color: colors.fgTertiary, marginBottom: 6, fontVariant: ["tabular-nums"] },
    block: {
      alignSelf: "stretch",
      alignItems: "center",
      paddingTop: 6,
      borderTopLeftRadius: radius.md,
      borderTopRightRadius: radius.md,
      borderBottomLeftRadius: 3,
      borderBottomRightRadius: 3,
      borderColor: "transparent",
      borderWidth: 1.5,
      backgroundColor: colors.bgSunken,
    },
    blockText: { fontSize: 15, fontWeight: "600", color: colors.fgTertiary },

    rows: { gap: 2 },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingVertical: 7,
      paddingHorizontal: 8,
      borderRadius: radius.lg,
    },
    rowMe: { backgroundColor: colors.accentSoft },
    rowRank: { width: 22, fontSize: 13, color: colors.fgTertiary, fontVariant: ["tabular-nums"] },
    rowName: { flex: 1, fontSize: 14, color: colors.fgPrimary },
    rowNameMe: { fontWeight: "600", color: colors.accentInk },
    rowValue: { fontSize: 13, color: colors.fgSecondary, fontVariant: ["tabular-nums"] },
    rowValueMe: { color: colors.fgPrimary, fontWeight: "600" },
    gap: { alignItems: "center", paddingVertical: 2 },
    foot: { marginTop: 12, fontSize: 12, lineHeight: 16, color: colors.fgTertiary },
  });
}
