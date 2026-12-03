import type { AbstractPowerSyncDatabase } from "@powersync/common";
import type { StudyFinishResponse } from "@deephaus/shared";
import {
  buildStudyFinishDecks,
  deckDayCounts,
  startOfStudyDayIso,
  studyDayBounds,
  studyDayKey,
  studyStreak,
} from "@deephaus/scheduling";
import {
  getLocalDeckSummaries,
  type LocalDeckSummary,
  getLocalCardStateBreakdown,
  getLocalStudySettings,
} from "./dashboard";
import { resolveLocalDeckSettings } from "./session";
import { DECK_JOIN } from "./study";

/** A local deck summary in the shape deckDayCounts reads. */
function summaryCounts(deck: LocalDeckSummary) {
  return { ...deck, new_card_count: deck.new_count };
}

export interface LocalStudyDeckOption {
  id: string;
  title: string;
  due: number;
  new: number;
  waiting: number;
  paused?: boolean;
}

/** Local replica of GET /api/study/decks. */
export async function getLocalStudyDeckOptions(
  db: AbstractPowerSyncDatabase,
): Promise<LocalStudyDeckOption[]> {
  const now = new Date();
  const global = await getLocalStudySettings(db);
  const startOfDayIso = startOfStudyDayIso(now, global.day_start_hour, global.timezone);
  const summaries = await getLocalDeckSummaries(db, now.toISOString(), startOfDayIso);

  const options: LocalStudyDeckOption[] = [];
  for (const deck of summaries) {
    if (deck.card_count === 0) continue;
    const settings = resolveLocalDeckSettings(deck.settings, global);
    const counts = deckDayCounts(summaryCounts(deck), settings);
    options.push({
      id: deck.id,
      title: deck.deck_name || deck.name,
      due: counts.due,
      new: counts.new,
      waiting: counts.due + counts.new,
      paused: settings.paused === true,
    });
  }
  return options;
}

/** Local replica of GET /api/study/finish. */
export async function getLocalStudyFinish(
  db: AbstractPowerSyncDatabase,
  now = new Date(),
): Promise<StudyFinishResponse> {
  const global = await getLocalStudySettings(db);
  const bounds = studyDayBounds(now, global.day_start_hour, global.timezone);
  const [summaries, upcoming] = await Promise.all([
    getLocalDeckSummaries(db, now.toISOString(), bounds.start.toISOString()),
    db.getAll<{
      deck_id: string;
      card_id: string;
      due: string;
      state: number;
      last_review: string | null;
    }>(
      `SELECT s.project_id AS deck_id, cr.card_id, cr.due, cr.state, cr.last_review
       FROM card_reviews cr
       JOIN cards c ON c.id = cr.card_id
       ${DECK_JOIN}
       WHERE COALESCE(cr.suspended, 0) = 0 AND cr.state != 0 AND cr.due > ? AND cr.due < ?`,
      [now.toISOString(), bounds.endOfTomorrow.toISOString()],
    ),
  ]);
  return {
    decks: buildStudyFinishDecks(
      summaries
        .filter((deck) => deck.card_count > 0)
        .map((deck) => {
          const settings = resolveLocalDeckSettings(deck.settings, global);
          return {
            id: deck.id,
            title: deck.deck_name || deck.name,
            cardCount: deck.card_count,
            paused: settings.paused === true,
            newCardsPerDay: settings.newCardsPerDay,
            reviewOrder: settings.reviewOrder,
            summary: summaryCounts(deck),
          };
        }),
      upcoming.map((row) => ({
        deckId: row.deck_id,
        cardId: row.card_id,
        due: row.due,
        state: Number(row.state),
        lastReview: row.last_review,
      })),
      bounds,
    ),
  };
}

export interface LocalDashboardStats {
  reviewed_today: number;
  cards_learned_today: number;
  retention_pct: number | null;
  streak: number;
  due_now: number;
  new_today_remaining: number;
  total_cards: number;
  state_breakdown: { new: number; learning: number; review: number; relearning: number };
  per_deck: Array<{
    deck_id: string;
    name: string;
    due: number;
    new: number;
    last_reviewed: string | null;
    total: number;
    /** Cards still new (never studied, not suspended), for the progress meter. */
    new_card_count: number;
    /** Cards suspended as a whole. */
    suspended_card_count: number;
    /** Cards with a review due now (due counts each cloze gap). */
    due_card_count: number;
    paused?: boolean;
  }>;
  last_optimized_at: string | null;
  fsrs_log_count: number;
}

function computeStreak(
  reviewTimes: string[],
  dayStartHour: number,
  timeZone?: string | null,
): number {
  const dayKey = (at: Date) => studyDayKey(at, dayStartHour, timeZone);
  return studyStreak(
    reviewTimes.map((t) => dayKey(new Date(t))),
    dayKey(new Date()),
  );
}

/** How far back study days are read for the streak, as on the server (study-days.ts). */
const STREAK_WINDOWS_DAYS = [200, 800, 3650] as const;

/**
 * The streak ending today. A streak that fills the 200 days first read is
 * counted again from a longer window, as the server does, so a long streak is
 * not shown cut to 201 days offline or while an answer is uploading.
 */
async function widenedLocalStreak(
  db: AbstractPowerSyncDatabase,
  now: Date,
  firstWindow: string[],
  dayStartHour: number,
  timeZone?: string | null,
): Promise<number> {
  let streak = 0;
  for (const [index, windowDays] of STREAK_WINDOWS_DAYS.entries()) {
    let reviewTimes = firstWindow;
    if (index > 0) {
      const since = new Date(now);
      since.setDate(since.getDate() - windowDays);
      reviewTimes = (
        await db.getAll<{ review: string }>(
          `SELECT review FROM review_logs WHERE COALESCE(undone,0)=0 AND review >= ?`,
          [since.toISOString()],
        )
      ).map((row) => row.review);
    }
    streak = computeStreak(reviewTimes, dayStartHour, timeZone);
    // Short of the window's edge, nothing earlier could extend it.
    if (streak < windowDays - 1) break;
  }
  return streak;
}

/** Local replica of GET /api/stats/dashboard (community flags excluded). */
export async function getLocalDashboardStats(
  db: AbstractPowerSyncDatabase,
): Promise<LocalDashboardStats> {
  const now = new Date();
  const global = await getLocalStudySettings(db);
  const startOfDayIso = startOfStudyDayIso(now, global.day_start_hour, global.timezone);
  const since30d = new Date(now);
  since30d.setDate(since30d.getDate() - 30);
  const since200d = new Date(now);
  since200d.setDate(since200d.getDate() - 200);

  const [summaries, breakdown, aggregates, studyDays, fsrsRow] =
    await Promise.all([
      getLocalDeckSummaries(db, now.toISOString(), startOfDayIso),
      getLocalCardStateBreakdown(db),
      db.get<Record<string, number>>(
        `SELECT
           (SELECT COUNT(*) FROM review_logs WHERE COALESCE(undone,0)=0 AND review >= ?) AS reviewed_today,
           (SELECT COUNT(*) FROM review_logs WHERE COALESCE(undone,0)=0 AND review >= ? AND state = 0) AS learned_today,
           (SELECT COUNT(*) FROM review_logs WHERE COALESCE(undone,0)=0 AND review >= ? AND COALESCE(context,'study')='study') AS recent_total,
           (SELECT COUNT(*) FROM review_logs WHERE COALESCE(undone,0)=0 AND review >= ? AND COALESCE(context,'study')='study' AND rating >= 2) AS recent_passed,
           (SELECT COUNT(*) FROM review_logs WHERE COALESCE(undone,0)=0) AS log_count`,
        [startOfDayIso, startOfDayIso, since30d.toISOString(), since30d.toISOString()],
      ),
      db.getAll<{ review: string }>(
        `SELECT review FROM review_logs WHERE COALESCE(undone,0)=0 AND review >= ?`,
        [since200d.toISOString()],
      ),
      db.getOptional<{ optimized_at: string | null }>(
        `SELECT fsrs7_optimized_at AS optimized_at FROM user_fsrs_params LIMIT 1`,
      ),
    ]);

  const perDeck: LocalDashboardStats["per_deck"] = [];
  let dueNow = 0;
  let newTodayRemaining = 0;
  for (const deck of summaries) {
    const settings = resolveLocalDeckSettings(deck.settings, global);
    const counts = deckDayCounts(summaryCounts(deck), settings);
    const paused = settings.paused === true;
    if (!paused) {
      dueNow += counts.due;
      newTodayRemaining += counts.new;
    }
    perDeck.push({
      deck_id: deck.id,
      name: deck.deck_name || deck.name,
      due: counts.due,
      new: counts.new,
      last_reviewed: deck.last_review,
      total: deck.card_count,
      new_card_count: deck.new_count,
      suspended_card_count: deck.suspended_count,
      due_card_count: deck.due_card_count,
      paused,
    });
  }

  const recentTotal = Number(aggregates?.recent_total ?? 0);
  const retentionPct =
    recentTotal > 0 ? Number(aggregates?.recent_passed ?? 0) / recentTotal : null;

  return {
    reviewed_today: Number(aggregates?.reviewed_today ?? 0),
    cards_learned_today: Number(aggregates?.learned_today ?? 0),
    retention_pct: retentionPct,
    streak: await widenedLocalStreak(
      db,
      now,
      studyDays.map((row) => row.review),
      global.day_start_hour,
      global.timezone,
    ),
    due_now: dueNow,
    new_today_remaining: newTodayRemaining,
    total_cards: summaries.reduce((sum, deck) => sum + deck.card_count, 0),
    state_breakdown: {
      new: breakdown.new_count,
      learning: breakdown.learning_count,
      review: breakdown.review_count,
      relearning: breakdown.relearning_count,
    },
    per_deck: perDeck,
    last_optimized_at: fsrsRow?.optimized_at ?? null,
    fsrs_log_count: Number(aggregates?.log_count ?? 0),
  };
}

export interface LocalReviewHeatmap {
  year: number;
  counts: Record<string, number>;
  forecast: Record<string, number>;
  /** The study day it is now (saved timezone and rollover hour), as the server sends. */
  today: string;
}

/** Local replica of GET /api/stats/heatmap. */
export async function getLocalReviewHeatmap(
  db: AbstractPowerSyncDatabase,
  year = new Date().getFullYear(),
): Promise<LocalReviewHeatmap> {
  const yearStart = new Date(Date.UTC(year, 0, 1));
  yearStart.setUTCDate(yearStart.getUTCDate() - 1);
  const yearEnd = new Date(Date.UTC(year + 1, 0, 1));
  yearEnd.setUTCDate(yearEnd.getUTCDate() + 1);
  const nowIso = new Date().toISOString();
  const global = await getLocalStudySettings(db);

  const [reviewRows, forecastRows] = await Promise.all([
    db.getAll<{ review: string }>(
      `SELECT review
       FROM review_logs
       WHERE COALESCE(undone,0)=0 AND review >= ? AND review < ?
       ORDER BY review`,
      [yearStart.toISOString(), yearEnd.toISOString()],
    ),
    db.getAll<{ due: string }>(
      `SELECT due
       FROM card_reviews
       WHERE due > ? AND due < ? AND state != 0 AND suspended = 0
       ORDER BY due`,
      [nowIso, yearEnd.toISOString()],
    ),
  ]);

  const counts: Record<string, number> = {};
  for (const row of reviewRows) {
    const day = studyDayKey(
      new Date(row.review),
      global.day_start_hour,
      global.timezone,
    );
    if (day.startsWith(`${year}-`)) counts[day] = (counts[day] ?? 0) + 1;
  }
  // The forecast starts tomorrow, as on the server: cards due later today
  // belong to today's queue, and counted here they set the colour scale for
  // every day after.
  const today = studyDayKey(new Date(), global.day_start_hour, global.timezone);
  const forecast: Record<string, number> = {};
  for (const row of forecastRows) {
    const day = studyDayKey(
      new Date(row.due),
      global.day_start_hour,
      global.timezone,
    );
    if (day <= today) continue;
    if (day.startsWith(`${year}-`)) forecast[day] = (forecast[day] ?? 0) + 1;
  }

  return { year, counts, forecast, today };
}
