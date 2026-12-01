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

  const { deckByCard } = await loadDeckCardIndex(supabase, deckIds, deckId);
  const cardIds = Array.from(deckByCard.keys());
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

  const [reviewByCard, totalReviewsRes, loadedLogs, cardCountByDeck] =
    await Promise.all([
      fetchReviewsForCardIds(supabase, userId, cardIds),
      (() => {
        let q = supabase
          .from("review_logs")
          .select(deckId ? `id${DECK_LOG_JOIN}` : "*", { count: "exact", head: true })
          .eq("undone", false)
    .eq("user_id", userId);
        if (deckId) q = q.eq(DECK_LOG_FILTER, deckId);
        return q;
      })(),
      fetchLogsSince(supabase, userId, (deckId ? sinceDeckLogs : sinceLogs).toISOString(), deckId),
      deckId ? Promise.resolve(new Map<string, number>()) : fetchCardCountsByDeck(supabase, deckIds),
    ]);
  const recentLogs = deckId
    ? loadedLogs.filter((log) => Date.parse(log.review) >= sinceLogs.getTime())
    : loadedLogs;

  // --- Card-state derived metrics (maturity, state breakdown, interval) ---
  const maturity: MaturityBreakdown = { new: 0, learning: 0, young: 0, mature: 0, suspended: 0 };
  const stateBreakdown: StateBreakdown = { new: 0, learning: 0, review: 0, relearning: 0 };
  let intervalSum = 0;
  let intervalCount = 0;
  let difficultySum = 0;
  let difficultyCount = 0;
  const now = rightNow.getTime();

  // Forecast buckets: day 0 (includes overdue) .. FORECAST_DAYS-1.
  const forecastEnd = days.startOf(days.key(windows.forecast)).getTime();
  const forecastMap = new Map<string, number>();
  for (let i = 0; i < windows.forecast; i++) {
    forecastMap.set(days.key(i), 0);
  }
  const todayKey = days.today;

  for (const cardId of cardIds) {
    const r = reviewByCard.get(cardId);
    if (!r || r.state === 0) {
      maturity.new += 1;
      stateBreakdown.new += 1;
      continue;
    }
    if (r.suspended) {
      maturity.suspended += 1;
    }

    if (r.state === 1) stateBreakdown.learning += 1;
    else if (r.state === 2) stateBreakdown.review += 1;
    else if (r.state === 3) stateBreakdown.relearning += 1;

    if (!r.suspended) {
      if (r.state === 1 || r.state === 3) {
        maturity.learning += 1;
      } else if (r.state === 2) {
        if (r.scheduled_days >= MATURE_INTERVAL_DAYS) maturity.mature += 1;
        else maturity.young += 1;
      }
    }

    if (r.state === 2) {
      intervalSum += r.scheduled_days;
      intervalCount += 1;
    }
    difficultySum += r.difficulty;
    difficultyCount += 1;

    // Upcoming workload.
    if (!r.suspended) {
      const dueMs = new Date(r.due).getTime();
      if (dueMs < forecastEnd) {
        const key = dueMs <= now ? todayKey : days.keyOf(new Date(dueMs));
        if (forecastMap.has(key)) forecastMap.set(key, (forecastMap.get(key) ?? 0) + 1);
        else if (dueMs <= now) forecastMap.set(todayKey, (forecastMap.get(todayKey) ?? 0) + 1);
      }
    }
  }

  const dueForecast: DayCount[] = Array.from(forecastMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, count]) => ({ date, count }));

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
    const deckDue = new Map<string, number>();
    const deckMature = new Map<string, number>();
    for (const [cardId, pid] of deckByCard) {
      const r = reviewByCard.get(cardId);
      if (!r || r.suspended) continue;
      if (r.state !== 0 && new Date(r.due).getTime() <= now) {
        deckDue.set(pid, (deckDue.get(pid) ?? 0) + 1);
      }
      if (r.state === 2 && r.scheduled_days >= MATURE_INTERVAL_DAYS) {
        deckMature.set(pid, (deckMature.get(pid) ?? 0) + 1);
      }
    }

    const deckReviews = new Map<string, number>();
    const deckPassed = new Map<string, number>();
    for (const log of recentLogs) {
      const pid = deckByCard.get(log.card_id);
      if (!pid) continue;
      deckReviews.set(pid, (deckReviews.get(pid) ?? 0) + 1);
      if (log.rating >= 2) deckPassed.set(pid, (deckPassed.get(pid) ?? 0) + 1);
    }

    for (const deck of deckRows) {
      const total = cardCountByDeck.get(deck.id) ?? 0;
      if (total === 0) continue;
      const reviews = deckReviews.get(deck.id) ?? 0;
      const passed = deckPassed.get(deck.id) ?? 0;
      perDeck.push({
        deck_id: deck.id,
        name: deck.deck_name || deck.name,
        total_cards: total,
        due: deckDue.get(deck.id) ?? 0,
        mature: deckMature.get(deck.id) ?? 0,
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
    total_reviews: totalReviewsRes.count ?? 0,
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
