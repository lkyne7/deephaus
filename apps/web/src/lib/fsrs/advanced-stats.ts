import type { SupabaseClient } from "@supabase/supabase-js";
import {
  countDeckCards,
  countTotalUserCards,
  fetchCardCountsByDeck,
  fetchReviewsForCardIds,
  loadDeckCardIndex,
} from "@/lib/fsrs/card-counts";
import {
  fetchStudyDayKeys,
  streakWindowStart,
  studyDays,
  widenedStreak,
} from "@/lib/fsrs/study-days";
import { loadGlobalStudySettings } from "@/lib/fsrs/user-study-settings";

/**
 * Advanced statistics powering the Insights page.
 *
 * Everything here is computed on-demand (not on every dashboard paint), so we
 * can afford a few more queries than `getDashboardStats`. Two scopes are
 * supported: the whole account (`deckId === null`) or a single deck. Passing
 * `rangeDays` makes retention, ratings and the daily series share that window.
 *
 * "Mature" follows the Anki convention: a review-state card whose last
 * scheduled interval is at least 21 days.
 */
const MATURE_INTERVAL_DAYS = 21;
const RATING_WINDOW_DAYS = 90;
const RETENTION_WINDOW_DAYS = 30;
const REVIEWS_SERIES_DAYS = 30;
const FORECAST_DAYS = 14;
const RANGED_FORECAST_DAYS = 30;

/** Windows the Insights page offers; anything else falls back to the defaults. */
export const ADVANCED_STATS_RANGES = [7, 30, 365] as const;

export class DeckNotFoundError extends Error {
  constructor() {
    super("Deck not found");
    this.name = "DeckNotFoundError";
  }
}

export interface RatingDistribution {
  again: number;
  hard: number;
  good: number;
  easy: number;
}

export interface MaturityBreakdown {
  new: number;
  learning: number;
  young: number;
  mature: number;
  suspended: number;
}

export interface StateBreakdown {
  new: number;
  learning: number;
  review: number;
  relearning: number;
}

export interface DayCount {
  date: string;
  count: number;
}

export interface DeckStatRow {
  deck_id: string;
  name: string;
  total_cards: number;
  due: number;
  mature: number;
  reviews_90d: number;
  retention_90d: number | null;
}

export interface AdvancedStats {
  scope: { deck_id: string | null; deck_name: string | null };
  total_cards: number;
  total_reviews: number;
  reviews_30d: number;
  retention_30d: number | null;
  retention_window_days: number;
  rating_window_days: number;
  mature_cards: number;
  /**
   * Mean interval, in days, of cards in review. The name predates FSRS-7:
   * stability stopped being an interval there, so the scheduled interval is
   * reported under the field existing clients already read.
   */
  avg_stability: number | null;
  avg_difficulty: number | null;
  streak: number;
  rating_distribution: RatingDistribution;
  maturity: MaturityBreakdown;
  state_breakdown: StateBreakdown;
  reviews_per_day: DayCount[];
  due_forecast: DayCount[];
  per_deck: DeckStatRow[];
}

interface ReviewRow {
  card_id: string;
  due: string;
  state: number;
  stability: number;
  difficulty: number;
  scheduled_days: number;
  suspended: boolean | null;
}

interface LogRow {
  review: string;
  rating: number;
  card_id: string;
  /** Where it was answered; exam study is left out of retention. */
  context?: string | null;
}

interface DeckRow {
  id: string;
  name: string;
  deck_name: string | null;
}

type StatsWindows = {
  rating: number;
  retention: number;
  series: number;
  forecast: number;
};

function statsWindows(rangeDays?: number): StatsWindows {
  if (!rangeDays) {
    return {
      rating: RATING_WINDOW_DAYS,
      retention: RETENTION_WINDOW_DAYS,
      series: REVIEWS_SERIES_DAYS,
      forecast: FORECAST_DAYS,
    };
  }
  return {
    rating: rangeDays,
    retention: rangeDays,
    series: rangeDays,
    forecast: RANGED_FORECAST_DAYS,
  };
}

function emptyStats(
  deckId: string | null,
  deckName: string | null,
  windows: StatsWindows,
): AdvancedStats {
  return {
    scope: { deck_id: deckId, deck_name: deckName },
    total_cards: 0,
    total_reviews: 0,
    reviews_30d: 0,
    retention_30d: null,
    retention_window_days: windows.retention,
    rating_window_days: windows.rating,
    mature_cards: 0,
    avg_stability: null,
    avg_difficulty: null,
    streak: 0,
    rating_distribution: { again: 0, hard: 0, good: 0, easy: 0 },
    maturity: { new: 0, learning: 0, young: 0, mature: 0, suspended: 0 },
    state_breakdown: { new: 0, learning: 0, review: 0, relearning: 0 },
    reviews_per_day: [],
    due_forecast: [],
    per_deck: [],
  };
}

/**
 * One deck's logs are found through the join to its cards. A list of the
 * deck's card ids would outgrow the request URL on a large deck, and the
 * failed request read as a deck with no reviews at all.
 */
const DECK_LOG_JOIN = ", cards!inner ( generation_jobs!inner ( sources!inner ( project_id ) ) )";
const DECK_LOG_FILTER = "cards.generation_jobs.sources.project_id";

async function fetchLogsSince(
  supabase: SupabaseClient,
  userId: string,
  sinceIso: string,
  deckId: string | null,
): Promise<LogRow[]> {
  const pageSize = 1000;
  const rows: LogRow[] = [];
  for (let from = 0; ; from += pageSize) {
    let query = supabase
      .from("review_logs")
      .select(`review, rating, card_id, context${deckId ? DECK_LOG_JOIN : ""}`)
      .eq("undone", false)
    .eq("user_id", userId)
      .gte("review", sinceIso)
      .order("review", { ascending: false })
      // A total order, so pages neither repeat nor skip reviews saved together.
      .order("id", { ascending: false })
      .range(from, from + pageSize - 1);
    if (deckId) query = query.eq(DECK_LOG_FILTER, deckId);

    const { data, error } = await query;
    if (error) {
      console.error("[getAdvancedStats] logs", error.message);
      break;
    }
    const batch = (data ?? []) as unknown as LogRow[];
    rows.push(...batch);
    if (batch.length < pageSize) break;
  }
  return rows;
}

type StudyDays = ReturnType<typeof studyDays>;

interface DeckCardCounts {
  due: number;
  mature: number;
  reviews: number;
  passed: number;
}

/** What Insights shows about the cards themselves, counted one way or another. */
interface CardSummary {
  maturity: MaturityBreakdown;
  stateBreakdown: StateBreakdown;
  intervalSum: number;
  intervalCount: number;
  difficultySum: number;
  difficultyCount: number;
  /** Unsuspended cards due on each forecast day (overdue ones on today). */
  forecast: Map<string, number>;
  /** By deck id: due and mature cards, and grades since the rating window began. */
  perDeck: Map<string, DeckCardCounts>;
  /** Every grade of these cards that was not undone; null when not counted here. */
  totalReviews: number | null;
}

interface CardSummaryRpc {
  totals: {
    new_cards: number;
    state_learning: number;
    state_review: number;
    state_relearning: number;
    suspended: number;
    learning: number;
    young: number;
    mature: number;
    interval_sum: number;
    interval_count: number;
    difficulty_sum: number;
    difficulty_count: number;
    total_reviews: number;
  };
  forecast: Array<{ bucket: number; cards: number }>;
  per_deck: Array<{ project_id: string; due: number; mature: number; reviews: number; passed: number }>;
}

function isMissingFunction(error: { code?: string; message?: string }): boolean {
  return (
    error.code === "PGRST202" ||
    /get_advanced_card_stats|does not exist|could not find the function/i.test(error.message ?? "")
  );
}

/**
 * The card counts in one database call (get_advanced_card_stats). Null when the
 * database doesn't have the function yet, so the caller can count from rows.
 */
async function fetchCardSummary(
  supabase: SupabaseClient,
  userId: string,
  deckId: string | null,
  now: Date,
  forecastStarts: Date[],
  logsSince: Date,
  days: StudyDays,
): Promise<CardSummary | null> {
  const { data, error } = await supabase.rpc("get_advanced_card_stats", {
    p_user_id: userId,
    p_deck_id: deckId,
    p_now: now.toISOString(),
    p_day_starts: forecastStarts.map((at) => at.toISOString()),
    p_logs_since: logsSince.toISOString(),
  });
  if (error) {
    if (isMissingFunction(error)) return null;
    throw new Error(error.message);
  }
  const result = data as CardSummaryRpc;
  const t = result.totals;
  const forecast = new Map<string, number>();
  for (const row of result.forecast ?? []) {
    // Bucket 1 is the day starting at forecastStarts[0], today.
    const date = days.key(Number(row.bucket) - 1);
    forecast.set(date, (forecast.get(date) ?? 0) + Number(row.cards));
  }
  const perDeck = new Map<string, DeckCardCounts>();
  for (const row of result.per_deck ?? []) {
    perDeck.set(row.project_id, {
      due: Number(row.due),
      mature: Number(row.mature),
      reviews: Number(row.reviews),
      passed: Number(row.passed),
    });
  }
  return {
    maturity: {
      new: Number(t.new_cards),
      learning: Number(t.learning),
      young: Number(t.young),
      mature: Number(t.mature),
      suspended: Number(t.suspended),
    },
    stateBreakdown: {
      new: Number(t.new_cards),
      learning: Number(t.state_learning),
      review: Number(t.state_review),
      relearning: Number(t.state_relearning),
    },
    intervalSum: Number(t.interval_sum),
    intervalCount: Number(t.interval_count),
    difficultySum: Number(t.difficulty_sum),
    difficultyCount: Number(t.difficulty_count),
    forecast,
    perDeck,
    totalReviews: Number(t.total_reviews),
  };
}

/**
 * The same counts from the rows: every card of the decks, then each card's
 * first schedule. Slow on a large account (a request per 200 cards); used only
 * where get_advanced_card_stats is missing.
 */
async function cardSummaryFromRows(
  supabase: SupabaseClient,
  userId: string,
  deckIds: string[],
  deckId: string | null,
  rightNow: Date,
  forecastStarts: Date[],
  days: StudyDays,
  recentLogs: LogRow[],
): Promise<CardSummary> {
  const { deckByCard } = await loadDeckCardIndex(supabase, deckIds, deckId);
  const reviewByCard: Map<string, ReviewRow> = await fetchReviewsForCardIds(
    supabase,
    userId,
    Array.from(deckByCard.keys()),
  );

  const maturity: MaturityBreakdown = { new: 0, learning: 0, young: 0, mature: 0, suspended: 0 };
  const stateBreakdown: StateBreakdown = { new: 0, learning: 0, review: 0, relearning: 0 };
  let intervalSum = 0;
  let intervalCount = 0;
  let difficultySum = 0;
  let difficultyCount = 0;
  const now = rightNow.getTime();
  const forecastEnd = forecastStarts[forecastStarts.length - 1]!.getTime();
  const forecast = new Map<string, number>();
  const perDeck = new Map<string, DeckCardCounts>();
  const deckCounts = (pid: string) => {
    let counts = perDeck.get(pid);
    if (!counts) {
      counts = { due: 0, mature: 0, reviews: 0, passed: 0 };
      perDeck.set(pid, counts);
    }
    return counts;
  };

  for (const [cardId, pid] of deckByCard) {
    const r = reviewByCard.get(cardId);
    if (!r || r.state === 0) {
      maturity.new += 1;
      stateBreakdown.new += 1;
      continue;
    }
    if (r.suspended) maturity.suspended += 1;

    if (r.state === 1) stateBreakdown.learning += 1;
    else if (r.state === 2) stateBreakdown.review += 1;
    else if (r.state === 3) stateBreakdown.relearning += 1;

    if (!r.suspended) {
      if (r.state === 1 || r.state === 3) {
        maturity.learning += 1;
      } else if (r.state === 2) {
        if (r.scheduled_days >= MATURE_INTERVAL_DAYS) {
          maturity.mature += 1;
          deckCounts(pid).mature += 1;
        } else maturity.young += 1;
      }
    }

    if (r.state === 2) {
      intervalSum += r.scheduled_days;
      intervalCount += 1;
    }
    difficultySum += r.difficulty;
    difficultyCount += 1;

    // Upcoming workload, overdue cards on today.
    if (!r.suspended) {
      const dueMs = new Date(r.due).getTime();
      if (dueMs <= now) deckCounts(pid).due += 1;
      if (dueMs < forecastEnd) {
        const key = dueMs <= now ? days.today : days.keyOf(new Date(dueMs));
        forecast.set(key, (forecast.get(key) ?? 0) + 1);
      }
    }
  }

  for (const log of recentLogs) {
    const pid = deckByCard.get(log.card_id);
    if (!pid) continue;
    const counts = deckCounts(pid);
    counts.reviews += 1;
    if (log.rating >= 2) counts.passed += 1;
  }

  return {
    maturity,
    stateBreakdown,
    intervalSum,
    intervalCount,
    difficultySum,
    difficultyCount,
    forecast,
    perDeck,
    totalReviews: null,
  };
}

/** Grades that were not undone, all of the user's or one deck's (through the join). */
async function countReviews(
  supabase: SupabaseClient,
  userId: string,
  deckId: string | null,
): Promise<number> {
  let q = supabase
    .from("review_logs")
    .select(deckId ? `id${DECK_LOG_JOIN}` : "*", { count: "exact", head: true })
    .eq("undone", false)
    .eq("user_id", userId);
  if (deckId) q = q.eq(DECK_LOG_FILTER, deckId);
  const { count } = await q;
  return count ?? 0;
}

export async function getAdvancedStats(
  supabase: SupabaseClient,
  userId: string,
  deckId: string | null,
  rangeDays?: number,
): Promise<AdvancedStats> {
  const windows = statsWindows(rangeDays);

  // Resolve the user's decks (names + the deck list used for per-deck rows).
  const { data: deckData } = await supabase
    .from("projects")
    .select("id, name, deck_name")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false });
  const deckRows = (deckData ?? []) as DeckRow[];

  if (deckId && !deckRows.some((d) => d.id === deckId)) {
    throw new DeckNotFoundError();
  }

  const deckName = deckId
    ? (() => {
        const d = deckRows.find((r) => r.id === deckId);
        return d ? d.deck_name || d.name : null;
      })()
    : null;

  const deckIds = deckRows.map((d) => d.id);
  if (deckIds.length === 0) {
    return emptyStats(deckId, deckName, windows);
  }

  const totalCards = deckId
    ? await countDeckCards(supabase, deckId)
    : await countTotalUserCards(supabase, userId, deckIds);

  if (totalCards === 0) {
    return emptyStats(deckId, deckName, windows);
  }

  // Every day below is one of the user's study days (saved timezone and
  // rollover hour), the days the streak counts, never the server's.
  const global = await loadGlobalStudySettings(supabase, userId);
  const rightNow = new Date();
  const days = studyDays(global, rightNow);
  const sinceLogs = days.startOf(days.key(-(Math.max(windows.rating, windows.retention) - 1)));
  const sinceRetention = days.startOf(days.key(-(windows.retention - 1)));
  const sinceStreak = streakWindowStart(rightNow);
  // A deck's streak is counted from its own logs, read once for both uses.
  const sinceDeckLogs = sinceStreak < sinceLogs ? sinceStreak : sinceLogs;
  // When each forecast day begins, today first, then the end of the last day.
  const forecastStarts = Array.from({ length: windows.forecast + 1 }, (_, i) =>
    days.startOf(days.key(i)),
  );

  const [summaryFromDb, accountReviews, loadedLogs, cardCountByDeck] = await Promise.all([
    fetchCardSummary(supabase, userId, deckId, rightNow, forecastStarts, sinceLogs, days),
    // One deck's total comes with the card summary: through the join it took
    // about 2 s on a deck of 20,000 reviews. The account's own count is quick.
    deckId ? Promise.resolve(null) : countReviews(supabase, userId, null),
    fetchLogsSince(supabase, userId, (deckId ? sinceDeckLogs : sinceLogs).toISOString(), deckId),
    deckId ? Promise.resolve(new Map<string, number>()) : fetchCardCountsByDeck(supabase, deckIds),
  ]);
  const recentLogs = deckId
    ? loadedLogs.filter((log) => Date.parse(log.review) >= sinceLogs.getTime())
    : loadedLogs;
  // A database without get_advanced_card_stats yet: count from the rows.
  const summary =
    summaryFromDb ??
    (await cardSummaryFromRows(supabase, userId, deckIds, deckId, rightNow, forecastStarts, days, recentLogs));
  const totalReviews =
    accountReviews ?? summary.totalReviews ?? (await countReviews(supabase, userId, deckId));
  const {
    maturity,
    stateBreakdown,
    intervalSum,
    intervalCount,
    difficultySum,
    difficultyCount,
  } = summary;

  const dueForecast: DayCount[] = Array.from({ length: windows.forecast }, (_, i) => {
    const date = days.key(i);
    return { date, count: summary.forecast.get(date) ?? 0 };
  });

  // --- Review-log derived metrics (ratings, retention, daily series) ---
  const ratingDistribution: RatingDistribution = { again: 0, hard: 0, good: 0, easy: 0 };
  const retentionSinceMs = sinceRetention.getTime();
  let reviewsInWindow = 0;
  // Retention is about regular study: exam study shows cards on the exam's
  // timetable, so its pass rate says nothing about the schedule.
  let retentionTotal = 0;
  let retentionPassed = 0;

  const seriesMap = new Map<string, number>();
  for (let i = windows.series - 1; i >= 0; i--) {
    seriesMap.set(days.key(-i), 0);
  }

  for (const log of recentLogs) {
    switch (log.rating) {
      case 1:
        ratingDistribution.again += 1;
        break;
      case 2:
        ratingDistribution.hard += 1;
        break;
      case 3:
        ratingDistribution.good += 1;
        break;
      case 4:
        ratingDistribution.easy += 1;
        break;
    }

    const reviewMs = new Date(log.review).getTime();
    if (reviewMs >= retentionSinceMs) {
      reviewsInWindow += 1;
      if ((log.context ?? "study") === "study") {
        retentionTotal += 1;
        if (log.rating >= 2) retentionPassed += 1;
      }
      const key = days.keyOf(new Date(reviewMs));
      if (seriesMap.has(key)) seriesMap.set(key, (seriesMap.get(key) ?? 0) + 1);
    }
  }

  const reviewsPerDay: DayCount[] = Array.from(seriesMap.entries()).map(([date, count]) => ({
    date,
    count,
  }));
  const reviews30d = reviewsInWindow;
  const retention30d = retentionTotal > 0 ? retentionPassed / retentionTotal : null;

  // --- Per-deck rows (only meaningful for the all-decks scope) ---
  const perDeck: DeckStatRow[] = [];
  if (!deckId) {
    for (const deck of deckRows) {
      const total = cardCountByDeck.get(deck.id) ?? 0;
      if (total === 0) continue;
      const counts = summary.perDeck.get(deck.id);
      const reviews = counts?.reviews ?? 0;
      const passed = counts?.passed ?? 0;
      perDeck.push({
        deck_id: deck.id,
        name: deck.deck_name || deck.name,
        total_cards: total,
        due: counts?.due ?? 0,
        mature: counts?.mature ?? 0,
        reviews_90d: reviews,
        retention_90d: reviews > 0 ? passed / reviews : null,
      });
    }

    perDeck.sort((a, b) => b.total_cards - a.total_cards);
  }

  // From study days, not a single page of logs: a response stops at 1,000
  // rows, which a busy week fills, and the streak then read as a few days.
  const streak = deckId
    ? await widenedStreak(
        days.today,
        rightNow,
        async (since) =>
          (await fetchLogsSince(supabase, userId, since.toISOString(), deckId)).map((log) =>
            days.keyOf(log.review),
          ),
        loadedLogs
          .filter((log) => Date.parse(log.review) >= sinceStreak.getTime())
          .map((log) => days.keyOf(log.review)),
      )
    : await widenedStreak(days.today, rightNow, (since) =>
        fetchStudyDayKeys(supabase, userId, since, global),
      );

  return {
    scope: { deck_id: deckId, deck_name: deckName },
    total_cards: totalCards,
    total_reviews: totalReviews,
    reviews_30d: reviews30d,
    retention_30d: retention30d,
    retention_window_days: windows.retention,
    rating_window_days: windows.rating,
    mature_cards: maturity.mature,
    avg_stability: intervalCount > 0 ? intervalSum / intervalCount : null,
    avg_difficulty: difficultyCount > 0 ? difficultySum / difficultyCount : null,
    streak,
    rating_distribution: ratingDistribution,
    maturity,
    state_breakdown: stateBreakdown,
    reviews_per_day: reviewsPerDay,
    due_forecast: dueForecast,
    per_deck: perDeck,
  };
}
