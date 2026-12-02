import type { SupabaseClient } from "@supabase/supabase-js";
import { isAuthNetworkError } from "@/lib/auth-errors";
import { settingsFromRecord, resolveEffectiveDeckSettings, loadDeckSettings } from "@/lib/fsrs/settings";
import {
  loadGlobalStudySettings,
  loadStudyDayStartIso,
  type GlobalStudySettings,
} from "@/lib/fsrs/user-study-settings";
import {
  fetchStudyDayKeys,
  streakWindowStart,
  studyDays,
  widenedStreak,
} from "@/lib/fsrs/study-days";
import { startOfStudyDayIso } from "@/lib/study/day-start";
import { deckDayCounts, studyDayKey } from "@deephaus/scheduling";
import { fetchStudyDeckSummaries } from "@/lib/study/deck-summaries";
import {
  countDueStudyCards,
  countNewReviewsTodayForDeck,
  countNewStudyCards,
} from "@/lib/study/queue";

export interface DeckCounts {
  total: number;
  due: number;
  new: number;
  learning: number;
  review_only: number;
  new_today_remaining: number;
}

import {
  buildPerDeck,
  fetchCommunitySubscriptionIds,
  fetchPublishedProjectIds,
  loadDashboardMetricsBundle,
  totalsFromPerDeck,
  type DashboardMetricsBundle,
} from "@/lib/fsrs/dashboard-metrics";
import { loadDeckCardIndex } from "@/lib/fsrs/card-counts";
import { fetchUserProjects } from "@/lib/data/server-auth";
import type { StudyDeckSummaryRow } from "@/lib/study/deck-summaries";
import { getUserReviewLogCount } from "@/lib/fsrs/user-stats";

/** One deck's queue counts, as its page and the study screen show them. */
export async function getDeckCounts(
  supabase: SupabaseClient,
  deckId: string,
  userId: string,
  projectSettings?: unknown,
): Promise<DeckCounts> {
  const global = await loadGlobalStudySettings(supabase, userId);
  let settings = settingsFromRecord(projectSettings);
  if (projectSettings === undefined) {
    settings = await loadDeckSettings(supabase, deckId, userId);
  } else {
    // Also fills in the study defaults' review order for options the deck leaves unset.
    settings = resolveEffectiveDeckSettings(settings, global);
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const startOfDayIso = startOfStudyDayIso(now, global.dayStartHour, global.timezone);

  // One call has everything: the deck's size, what is due, its new cards and
  // today's work as the queue serves it (spacing, the review cap). The four
  // separate counts this used to run beside it each read the deck again.
  const summaries = await fetchStudyDeckSummaries(supabase, userId, startOfDayIso, [deckId]).catch(
    () => null,
  );
  if (!summaries) return countDeckSeparately(supabase, deckId, userId, settings, nowIso, startOfDayIso);

  // A deck without cards has no summary row.
  const summary = summaries.find((row) => row.project_id === deckId);
  if (!summary || summary.card_count === 0) {
    return {
      total: 0,
      due: 0,
      new: 0,
      learning: 0,
      review_only: 0,
      new_today_remaining: settings.newCardsPerDay,
    };
  }

  const newSupply = Math.max(0, settings.newCardsPerDay - summary.new_studied_today);
  // The split is missing only on a database from before the review-order migration.
  const today = summary.learning_due_count != null ? deckDayCounts(summary, settings) : null;

  return {
    total: summary.card_count,
    due: today?.due ?? summary.due_count,
    new: summary.new_card_count,
    learning: today?.learning ?? 0,
    review_only: today?.reviews ?? 0,
    new_today_remaining: today?.new ?? Math.min(summary.new_card_count, newSupply),
  };
}

/** The counts one by one, for when the summary call is missing or fails. */
async function countDeckSeparately(
  supabase: SupabaseClient,
  deckId: string,
  userId: string,
  settings: { newCardsPerDay: number },
  nowIso: string,
  startOfDayIso: string,
): Promise<DeckCounts> {
  const [{ data: cardCountRows }, newToday, due, newCount] = await Promise.all([
    supabase.rpc("count_cards_by_projects", { p_project_ids: [deckId] }),
    countNewReviewsTodayForDeck(supabase, deckId, userId, startOfDayIso),
    countDueStudyCards(supabase, deckId, userId, nowIso),
    countNewStudyCards(supabase, deckId, userId),
  ]);

  const total = Number(
    ((cardCountRows ?? []) as Array<{ card_count: number }>)[0]?.card_count ?? 0,
  );
  if (total === 0) {
    return {
      total: 0,
      due: 0,
      new: 0,
      learning: 0,
      review_only: 0,
      new_today_remaining: settings.newCardsPerDay,
    };
  }

  const newSupply = Math.max(0, settings.newCardsPerDay - newToday);
  return {
    total,
    due,
    new: newCount,
    learning: 0,
    review_only: 0,
    new_today_remaining: Math.min(newCount, newSupply),
  };
}

export interface DashboardOverviewStats {
  reviewed_today: number;
  retention_pct: number | null;
  streak: number;
  due_now: number;
  new_today_remaining: number;
  total_cards: number;
  state_breakdown: { new: number; learning: number; review: number; relearning: number };
}

export interface ReviewHeatmapData {
  year: number;
  /** Completed reviews per day (past + today). */
  counts: Record<string, number>;
  /** Cards scheduled due per day (tomorrow onward). */
  forecast: Record<string, number>;
  /**
   * Today's key. Days are the user's study days (saved timezone and rollover
   * hour), so the page marks today and the future from this, not its own clock.
   */
  today?: string;
}

export interface DashboardStats extends DashboardOverviewStats {
  cards_learned_today: number;
  per_deck: Array<{
    deck_id: string;
    name: string;
    due: number;
    new: number;
    last_reviewed: string | null;
    total: number;
    new_card_count: number;
    suspended_card_count?: number;
    due_card_count?: number;
    is_community?: boolean;
    is_published?: boolean;
    paused?: boolean;
  }>;
  last_optimized_at: string | null;
  fsrs_log_count: number;
  /** Loaded separately via /api/stats/heatmap so dashboard stats stays fast. */
  heatmap?: ReviewHeatmapData;
}

/**
 * Overview metrics for the dashboard panel.
 */
export async function getDashboardOverviewStats(
  supabase: SupabaseClient,
  userId: string,
  metricsBundle?: DashboardMetricsBundle,
): Promise<DashboardOverviewStats> {
  const now = new Date();
  const global = await loadGlobalStudySettings(supabase, userId);
  const startOfDayIso = startOfStudyDayIso(now, global.dayStartHour, global.timezone);
  const since30d = new Date();
  since30d.setDate(since30d.getDate() - 30);
  const since200d = streakWindowStart(now);

  const [
    metrics,
    { count: reviewedToday },
    { count: recentTotal },
    { count: recentPassed },
    studyDayKeys,
  ] = await Promise.all([
    metricsBundle ?? loadDashboardMetricsBundle(supabase, userId),
    supabase
      .from("review_logs")
      .select("*", { count: "exact", head: true })
      .eq("undone", false)
    .eq("user_id", userId)
      .gte("review", startOfDayIso),
    supabase
      .from("review_logs")
      .select("*", { count: "exact", head: true })
      .eq("undone", false)
    .eq("user_id", userId)
      .gte("review", since30d.toISOString()),
    supabase
      .from("review_logs")
      .select("*", { count: "exact", head: true })
      .eq("undone", false)
    .eq("user_id", userId)
      .gte("review", since30d.toISOString())
      .gte("rating", 2),
    fetchStudyDayKeys(supabase, userId, since200d, global),
  ]);

  let retentionPct: number | null = null;
  if (recentTotal && recentTotal > 0) {
    retentionPct = (recentPassed ?? 0) / recentTotal;
  }

  const streak = await widenedStreak(
    studyDayKey(now, global.dayStartHour, global.timezone),
    now,
    (since) => fetchStudyDayKeys(supabase, userId, since, global),
    studyDayKeys,
  );
  const { dueNow, newTodayRemaining } = totalsFromPerDeck(metrics.perDeck);

  return {
    reviewed_today: reviewedToday ?? 0,
    retention_pct: retentionPct,
    streak,
    due_now: dueNow,
    new_today_remaining: newTodayRemaining,
    total_cards: metrics.totalCards,
    state_breakdown: metrics.stateBreakdown,
  };
}

type DashboardMetricsPayload = {
  per_deck: StudyDeckSummaryRow[];
  state_breakdown: { new: number; learning: number; review: number; relearning: number };
  total_cards: number;
  reviewed_today: number;
  recent_total: number;
  recent_passed: number;
  cards_learned_today: number;
  study_days: string[];
};

/**
 * Single-round-trip dashboard metrics via the consolidated RPC. Returns null if
 * the function is missing (pre-migration) so callers fall back to the legacy
 * multi-query path.
 */
async function getDashboardStatsConsolidated(
  supabase: SupabaseClient,
  userId: string,
): Promise<DashboardStats | null> {
  const now = new Date();
  const global = await loadGlobalStudySettings(supabase, userId);
  const startOfDayIso = startOfStudyDayIso(now, global.dayStartHour, global.timezone);
  const since30d = new Date(now);
  since30d.setDate(since30d.getDate() - 30);
  const since200d = streakWindowStart(now);

  let projects: Awaited<ReturnType<typeof fetchUserProjects>>;
  let rpcResult: Awaited<ReturnType<typeof supabase.rpc>>;
  let communityIds: Awaited<ReturnType<typeof fetchCommunitySubscriptionIds>>;
  let publishedIds: Awaited<ReturnType<typeof fetchPublishedProjectIds>>;
  let deckSummaries: StudyDeckSummaryRow[] | null;
  try {
    [projects, rpcResult, communityIds, publishedIds, deckSummaries] = await Promise.all([
      fetchUserProjects(supabase, userId),
      supabase.rpc("get_dashboard_metrics", {
        p_user_id: userId,
        p_now: now.toISOString(),
        p_start_of_day: startOfDayIso,
        p_recent_since: since30d.toISOString(),
        p_streak_since: since200d.toISOString(),
      }),
      fetchCommunitySubscriptionIds(supabase, userId),
      fetchPublishedProjectIds(supabase, userId),
      // Today's work as a session serves it (sibling spacing, the review cap,
      // suspended cards). The metrics RPC's own per-deck rows can't tell.
      fetchStudyDeckSummaries(supabase, userId, startOfDayIso).catch(() => null),
    ]);
  } catch (error) {
    // Transport failures (ETIMEDOUT / Failed to fetch) should not abort the
    // request — the batched fallback below can still succeed, and throwing
    // here surfaces as a Next.js "Console TypeError: Failed to fetch".
    if (isAuthNetworkError(error as { message?: string; name?: string })) {
      return null;
    }
    throw error;
  }

  if (rpcResult.error || rpcResult.data == null) return null;

  const m = rpcResult.data as DashboardMetricsPayload;
  const summaries =
    deckSummaries ??
    (m.per_deck ?? []).map((row) => ({
      project_id: String(row.project_id),
      card_count: Number(row.card_count ?? 0),
      due_count: Number(row.due_count ?? 0),
      new_card_count: Number(row.new_card_count ?? 0),
      new_studied_today: Number(row.new_studied_today ?? 0),
      last_review: row.last_review != null ? String(row.last_review) : null,
    }));

  // With the study defaults: a deck that follows them takes the user's own
  // new-cards-per-day and review order, not the built-in ones.
  const perDeck = buildPerDeck(projects, summaries, global, communityIds, publishedIds);
  const { dueNow, newTodayRemaining } = totalsFromPerDeck(perDeck);

  const retentionPct = m.recent_total > 0 ? m.recent_passed / m.recent_total : null;
  // Study days come back in the user's own days (saved timezone and rollover
  // hour), so "today" has to be read the same way.
  const streak = await widenedStreak(
    studyDayKey(now, global.dayStartHour, global.timezone),
    now,
    (since) => fetchStudyDayKeys(supabase, userId, since, global),
    (m.study_days ?? []).map((day) => String(day)),
  );

  const [totalReviewLogs, { data: fsrsParamsRow }] = await Promise.all([
    getUserReviewLogCount(supabase, userId),
    supabase.from("user_fsrs_params").select("fsrs7_optimized_at").eq("user_id", userId).maybeSingle(),
  ]);

  return {
    reviewed_today: m.reviewed_today,
    retention_pct: retentionPct,
    streak,
    due_now: dueNow,
    new_today_remaining: newTodayRemaining,
    total_cards: m.total_cards,
    state_breakdown: m.state_breakdown,
    cards_learned_today: m.cards_learned_today,
    per_deck: perDeck,
    last_optimized_at: (fsrsParamsRow as { fsrs7_optimized_at?: string } | null)?.fsrs7_optimized_at ?? null,
    fsrs_log_count: totalReviewLogs,
  };
}

/**
 * Build the dashboard summary. Prefers a single consolidated RPC; falls back to
 * batched per-metric queries when the RPC is unavailable.
 */
export async function getDashboardStats(
  supabase: SupabaseClient,
  userId: string,
): Promise<DashboardStats> {
  const consolidated = await getDashboardStatsConsolidated(supabase, userId);
  if (consolidated) return consolidated;

  const startOfDayIso = await loadStudyDayStartIso(supabase, userId);
  const metrics = await loadDashboardMetricsBundle(supabase, userId);

  const [overview, { count: cardsLearnedToday }, totalReviewLogs, { data: fsrsParamsRow }] =
    await Promise.all([
      getDashboardOverviewStats(supabase, userId, metrics),
      supabase
        .from("review_logs")
        .select("*", { count: "exact", head: true })
        .eq("undone", false)
    .eq("user_id", userId)
        .eq("state", 0)
        .gte("review", startOfDayIso),
      getUserReviewLogCount(supabase, userId),
      supabase.from("user_fsrs_params").select("fsrs7_optimized_at").eq("user_id", userId).maybeSingle(),
    ]);

  return {
    ...overview,
    cards_learned_today: cardsLearnedToday ?? 0,
    per_deck: metrics.perDeck,
    last_optimized_at: (fsrsParamsRow as { fsrs7_optimized_at?: string } | null)?.fsrs7_optimized_at ?? null,
    fsrs_log_count: totalReviewLogs,
  };
}

const HEATMAP_CARD_CHUNK = 200;

/**
 * One calendar year of the user's study days: the day key of a moment, and
 * the instants the year's reviews and still-to-come due cards lie between.
 * Past and future split at today's study day, so a day is never both.
 */
function heatmapYear(
  global: Pick<GlobalStudySettings, "dayStartHour" | "timezone">,
  year: number,
  now = new Date(),
) {
  const days = studyDays(global, now);
  const yearStart = days.startOf(`${year}-01-01`);
  const yearEnd = new Date(days.startOf(`${year + 1}-01-01`).getTime() - 1);
  const tomorrow = days.startOf(days.key(1));
  return {
    today: days.today,
    keyOf: days.keyOf,
    yearStart,
    yearEnd,
    /** Reviews: the year's days up to now. */
    reviewEnd: yearEnd.getTime() < now.getTime() ? yearEnd : now,
    /** Projected due cards: tomorrow through the end of the year (Anki-style). */
    forecastStart: yearStart.getTime() > tomorrow.getTime() ? yearStart : tomorrow,
  };
}

/** Heatmap for one deck's cards. The account-wide path below uses an indexed RPC. */
async function getDeckReviewHeatmap(
  supabase: SupabaseClient,
  userId: string,
  year: number,
  deckId: string,
  span: ReturnType<typeof heatmapYear>,
): Promise<ReviewHeatmapData> {
  const { deckByCard } = await loadDeckCardIndex(supabase, [deckId], deckId);
  const cardIds = Array.from(deckByCard.keys());
  const counts: Record<string, number> = {};
  const forecast: Record<string, number> = {};
  const pageSize = 1000;

  for (let at = 0; at < cardIds.length; at += HEATMAP_CARD_CHUNK) {
    const chunk = cardIds.slice(at, at + HEATMAP_CARD_CHUNK);

    for (let from = 0; ; from += pageSize) {
      const { data, error } = await supabase
        .from("review_logs")
        .select("review")
        .eq("undone", false)
        .eq("user_id", userId)
        .in("card_id", chunk)
        .gte("review", span.yearStart.toISOString())
        .lte("review", span.reviewEnd.toISOString())
        .range(from, from + pageSize - 1);
      if (error) {
        console.error("[getDeckReviewHeatmap]", error.message);
        break;
      }
      for (const row of (data ?? []) as { review: string }[]) {
        const key = span.keyOf(row.review);
        counts[key] = (counts[key] ?? 0) + 1;
      }
      if (!data || data.length < pageSize) break;
    }

    const { data, error } = await supabase
      .from("card_reviews")
      .select("due")
      .eq("user_id", userId)
      .eq("suspended", false)
      .gt("state", 0)
      .in("card_id", chunk)
      .gte("due", span.forecastStart.toISOString())
      .lte("due", span.yearEnd.toISOString());
    if (error) {
      console.error("[getDeckReviewHeatmap] forecast", error.message);
      continue;
    }
    for (const row of (data ?? []) as { due: string }[]) {
      const key = span.keyOf(row.due);
      if (key > span.today) forecast[key] = (forecast[key] ?? 0) + 1;
    }
  }

  return { year, counts, forecast, today: span.today };
}

export async function getReviewHeatmap(
  supabase: SupabaseClient,
  userId: string,
  year = new Date().getFullYear(),
  deckId: string | null = null,
): Promise<ReviewHeatmapData> {
  // Days are the user's study days, the ones the streak counts, not the
  // server's: an evening's reviews belong to that evening wherever it is.
  const global = await loadGlobalStudySettings(supabase, userId);
  const span = heatmapYear(global, year);
  if (deckId) return getDeckReviewHeatmap(supabase, userId, year, deckId, span);

  const counts: Record<string, number> = {};
  const forecast: Record<string, number> = {};

  // Historical reviews: days in this year up through today.
  if (span.yearStart.getTime() <= span.reviewEnd.getTime()) {
    // The RPC groups by the same study days (20261210120000).
    const { data: rpcRows, error: rpcError } = await supabase.rpc("review_counts_by_day", {
      p_user_id: userId,
      p_start: span.yearStart.toISOString(),
      p_end: span.reviewEnd.toISOString(),
    });

    if (!rpcError && rpcRows) {
      for (const row of rpcRows as { day: string; count: number }[]) {
        counts[String(row.day).slice(0, 10)] = Number(row.count);
      }
    } else {
      const pageSize = 1000;
      for (let from = 0; ; from += pageSize) {
        const { data, error } = await supabase
          .from("review_logs")
          .select("review")
          .eq("undone", false)
    .eq("user_id", userId)
          .gte("review", span.yearStart.toISOString())
          .lte("review", span.reviewEnd.toISOString())
          .order("review", { ascending: true })
          .range(from, from + pageSize - 1);

        if (error) {
          console.error("[getReviewHeatmap]", error.message);
          break;
        }

        for (const row of (data ?? []) as { review: string }[]) {
          const key = span.keyOf(row.review);
          counts[key] = (counts[key] ?? 0) + 1;
        }

        if (!data || data.length < pageSize) break;
      }
    }
  }

  // Projected due cards: tomorrow through end of this year (Anki-style).
  if (span.forecastStart.getTime() <= span.yearEnd.getTime()) {
    const pageSize = 1000;
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await supabase
        .from("card_reviews")
        .select("due")
        .eq("user_id", userId)
        .eq("suspended", false)
        .gt("state", 0)
        .gte("due", span.forecastStart.toISOString())
        .lte("due", span.yearEnd.toISOString())
        .order("due", { ascending: true })
        .range(from, from + pageSize - 1);

      if (error) {
        console.error("[getReviewHeatmap] forecast", error.message);
        break;
      }

      for (const row of (data ?? []) as { due: string }[]) {
        const key = span.keyOf(row.due);
        if (key <= span.today) continue;
        forecast[key] = (forecast[key] ?? 0) + 1;
      }

      if (!data || data.length < pageSize) break;
    }
  }

  return { year, counts, forecast, today: span.today };
}
