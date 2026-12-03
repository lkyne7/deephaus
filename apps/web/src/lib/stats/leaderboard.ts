export const LEADERBOARD_PERIODS = ["week", "month", "all"] as const;
export type LeaderboardPeriod = (typeof LEADERBOARD_PERIODS)[number];

export const LEADERBOARD_CATEGORIES = ["reviews", "streak", "retention", "learned"] as const;
export type LeaderboardCategory = (typeof LEADERBOARD_CATEGORIES)[number];

/** Study reviews needed in the period before someone is ranked on retention. */
export const RETENTION_MIN_REVIEWS = 50;

/** Row from get_leaderboard. */
export type LeaderboardRpcRow = {
  user_id: string;
  username: string;
  value: number;
  rank: number;
  place: number;
  total: number;
};

/** Row from the older get_review_leaderboard, used until get_leaderboard exists. */
export type LegacyLeaderboardRpcRow = {
  user_id: string;
  username: string;
  review_count: number;
  rank: number;
};

export type LeaderboardEntry = {
  rank: number;
  username: string;
  /** Reviews, days, a 0-1 share or cards, by category. */
  value: number;
  isMe: boolean;
  /** Same as value. Kept for phone builds that read reviews. */
  reviews: number;
};

export type LeaderboardRival = { rank: number; username: string; value: number };

export type LeaderboardData = {
  period: LeaderboardPeriod;
  category: LeaderboardCategory;
  /** People ranked; null when the count is unknown. */
  total: number | null;
  /** The top of the board. */
  entries: LeaderboardEntry[];
  /** Rows around the caller when they sit below the top; none of them repeat entries. */
  around: LeaderboardEntry[];
  /** Caller's own standing; null when they are not ranked in this category and period. */
  me: { rank: number; value: number; reviews: number; percentile: number | null } | null;
  /** Number one, for the caller to measure against. */
  leader: LeaderboardRival | null;
  /** The person just above the caller: who to pass next. */
  ahead: LeaderboardRival | null;
  /** The person just below the caller: who is closing in. */
  behind: LeaderboardRival | null;
};

export function periodStartFor(period: LeaderboardPeriod): Date | null {
  if (period === "all") return null;
  const start = new Date();
  start.setDate(start.getDate() - (period === "week" ? 7 : 30));
  return start;
}

function rival(row: { rank: number; username: string; value: number } | undefined): LeaderboardRival | null {
  return row ? { rank: row.rank, username: row.username, value: row.value } : null;
}

/** Shapes raw RPC rows into a minimal public leaderboard payload. */
export function buildLeaderboard(
  rows: Array<Omit<LeaderboardRpcRow, "place" | "total"> & { place?: number; total?: number | null }>,
  currentUserId: string,
  period: LeaderboardPeriod,
  maxRows: number,
  category: LeaderboardCategory = "reviews",
): LeaderboardData {
  const all = rows
    .map((row, index) => ({
      rank: Number(row.rank),
      place: row.place === undefined ? index + 1 : Number(row.place),
      username: row.username,
      value: Number(row.value),
      isMe: row.user_id === currentUserId,
    }))
    .sort((a, b) => a.place - b.place);
  const totalRaw = rows[0]?.total;
  const total = totalRaw === undefined || totalRaw === null ? null : Number(totalRaw);

  const entry = (row: (typeof all)[number]): LeaderboardEntry => ({
    rank: row.rank,
    username: row.username,
    value: row.value,
    isMe: row.isMe,
    reviews: row.value,
  });

  const top = all.filter((row) => row.place <= maxRows);
  const meRow = all.find((row) => row.isMe) ?? null;
  const around = meRow && meRow.place > maxRows ? all.filter((row) => row.place > maxRows) : [];

  // Neighbours by place; only a better rank counts as ahead. Without a total
  // (the older function) rows between the top and the caller are missing, so
  // neighbours are only known inside the top.
  const known = total !== null || (meRow !== null && meRow.place <= maxRows);
  const ahead =
    meRow && known
      ? [...all].reverse().find((row) => row.place < meRow.place && row.rank < meRow.rank)
      : undefined;
  const behind = meRow && known ? all.find((row) => row.place === meRow.place + 1) : undefined;
  const leaderRow = all[0];

  return {
    period,
    category,
    total,
    entries: top.map(entry),
    around: around.map(entry),
    me: meRow
      ? {
          rank: meRow.rank,
          value: meRow.value,
          reviews: meRow.value,
          percentile: total ? Math.max(1, Math.ceil((meRow.rank / total) * 100)) : null,
        }
      : null,
    leader: leaderRow && !leaderRow.isMe ? rival(leaderRow) : null,
    ahead: rival(ahead),
    behind: rival(behind),
  };
}

/** Turns get_review_leaderboard rows into get_leaderboard rows (reviews only, no count). */
export function fromLegacyRows(rows: LegacyLeaderboardRpcRow[]) {
  return rows.map((row, index) => ({
    user_id: row.user_id,
    username: row.username,
    value: Number(row.review_count),
    rank: Number(row.rank),
    place: index + 1,
    total: null,
  }));
}
