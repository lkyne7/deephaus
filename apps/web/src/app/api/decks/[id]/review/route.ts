import { NextResponse } from "next/server";
import { studyDayBounds } from "@deephaus/scheduling";
import { parseStudyQueueOptions } from "@deephaus/shared";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireAuth } from "@/lib/auth";
import {
  buildScheduler,
  loadReviewHistories,
  loadUserWeights,
  resolveWeights,
  reviewHistoryKey,
  type ReviewHistoryEntry,
} from "@/lib/fsrs/scheduler";
import { resolveEffectiveDeckSettings, settingsFromRecord } from "@/lib/fsrs/settings";
import { loadGlobalStudySettings } from "@/lib/fsrs/user-study-settings";
import { startOfStudyDayIso } from "@/lib/study/day-start";
import {
  buildStudySessionQueue,
  hydrateQueueItemsContent,
  countNewReviewsTodayForDeck,
  reviewFieldsFromItem,
  type StudyQueueItem,
} from "@/lib/study/queue";

/**
 * Build a study session for the current user against a deck.
 *
 *   GET /api/decks/{deckId}/review?limit=20&newLimit=<deck.newCardsPerDay>
 *   allReviews=1 ignores the daily review limit; ahead=1 and learning=1 bring
 *   cards forward once nothing is due (see StudyQueueOptions).
 */
export const GET = withApiTiming(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, supabase, response } = await requireAuth();
  if (response) return response;

  const { id: deckId } = await params;
  const url = new URL(request.url);
  const limit = clampInt(url.searchParams.get("limit"), 50, 1, 200);

  const now = new Date();
  const nowIso = now.toISOString();

  const [{ data: project, error: projectError }, userWeights, global] = await Promise.all([
    supabase
      .from("projects")
      .select("id, deck_name, name, settings")
      .eq("id", deckId)
      .eq("user_id", user!.id)
      .single(),
    loadUserWeights(supabase, user!.id),
    loadGlobalStudySettings(supabase, user!.id),
  ]);

  if (projectError || !project) {
    return NextResponse.json({ error: "Deck not found" }, { status: 404 });
  }

  // Study day rolls over at the user's configured hour (Anki-style), not midnight.
  const startOfDayIso = startOfStudyDayIso(now, global.dayStartHour, global.timezone);
  const newToday = await countNewReviewsTodayForDeck(supabase, deckId, user!.id, startOfDayIso);

  const settings = resolveEffectiveDeckSettings(settingsFromRecord(project.settings), global);
  const options = parseStudyQueueOptions((key) => url.searchParams.get(key));
  const bounds = studyDayBounds(now, global.dayStartHour, global.timezone);
  const requestedNewLimit = options.newLimit ?? settings.newCardsPerDay;
  const newSupply = Math.max(0, requestedNewLimit - newToday);

  const scheduler = buildScheduler({
    weights: resolveWeights(settings.fsrsParams, userWeights),
    requestRetention: settings.desiredRetention,
    easyDays: settings.easyDays,
    timezone: settings.timezone,
    dayStartHour: settings.dayStartHour,
  });

  let session;
  try {
    session = await buildStudySessionQueue(supabase, deckId, user!.id, nowIso, newSupply, {
      reviewOrder: options.allReviews
        ? { ...settings.reviewOrder, maxReviewsPerDay: null }
        : settings.reviewOrder,
      startOfDayIso,
      aheadUntilIso: options.ahead ? bounds.endOfTomorrow.toISOString() : undefined,
      learningUntilIso: options.learning ? bounds.end.toISOString() : undefined,
      retrievability: (item) =>
        item.review ? scheduler.retrievability(reviewFieldsFromItem(item), now) : 0,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load study queue";
    console.error("[review queue]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }

  // The queue is ordered from every due card without its content; only the
  // cards this response returns are loaded in full.
  let queueItems;
  try {
    queueItems = await hydrateQueueItemsContent(supabase, session.ordered.slice(0, limit));
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load study queue";
    console.error("[review queue]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }

  // Review history lets the previews match what grading will do: a card with
  // its full history is scheduled from FSRS-7 memory rebuilt from that history.
  const histories = await loadReviewHistories(
    supabase,
    user!.id,
    queueItems.filter((item) => item.review).map((item) => item.card.id),
  );
  const payload = queueItems.map((item) =>
    queueItemToPayload(
      item,
      scheduler,
      now,
      histories.get(reviewHistoryKey(item.card.id, item.cloze_ord ?? 0)) ?? [],
    ),
  );

  const learningDue = session.due.filter(
    (item) => item.review && (item.review.state === 1 || item.review.state === 3),
  ).length;

  return NextResponse.json({
    deck: { id: project.id, name: project.deck_name || project.name, settings },
    cards: payload,
    day_start_hour: global.dayStartHour,
    timezone: global.timezone,
    learn_ahead: session.usedLearnAhead,
    // A combined session holds "after" decks' new cards until every deck's reviews are done.
    new_card_position: settings.reviewOrder.newCardPosition,
    counts: {
      due: session.due.length,
      new: session.newTotal,
      learning: learningDue,
      total: payload.length,
      // Today's new-card budget capped by what the deck can supply once
      // spacing has held back siblings: the new cards the queue holds.
      new_today_remaining: session.newItems.length,
      // New cards that exist but were excluded by today's daily limit.
      new_held_back: Math.max(0, session.newTotal - Math.max(0, newSupply)),
      new_per_day_limit: requestedNewLimit,
      // Due reviews the deck's daily review cap leaves for another day.
      reviews_held_back: session.reviewsHeldBack,
    },
  });
}, "GET /api/decks/[id]/review");

function queueItemToPayload(
  item: StudyQueueItem,
  scheduler: ReturnType<typeof buildScheduler>,
  now: Date,
  history: ReviewHistoryEntry[],
) {
  const row = item.review ? reviewFieldsFromItem(item) : null;
  return {
    id: item.card.id,
    queue_key: item.queue_key,
    cloze_ord: item.cloze_ord,
    type: item.card.type as "basic" | "cloze",
    front: item.card.front,
    back: item.card.back,
    cloze_text: item.card.cloze_text,
    extra: item.card.extra,
    occlusion_data: item.card.occlusion_data ?? null,
    one_by_one: item.card.one_by_one === true,
    tags: item.card.tags ?? [],
    state: row?.state ?? 0,
    due: row?.due ?? now.toISOString(),
    reps: row?.reps ?? 0,
    lapses: row?.lapses ?? 0,
    intervals: scheduler.previewIntervals({
      cardKey: reviewHistoryKey(item.card.id, item.cloze_ord ?? 0),
      review: row,
      history,
      now,
    }),
    is_new: !item.review || item.review.state === 0,
  };
}

function clampInt(value: string | null, fallback: number, min: number, max: number) {
  if (value == null) return fallback;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
