"use client";

import { useRouter } from "next/navigation";
import {cardCountBucket,applyReviewToCounts,revertReviewFromCounts,removeCardFromCounts} from "@deephaus/scheduling";
import {
  applySessionQueueChange,
  getLocalSessionCardStates,
  reconcileSessionQueue,
  SESSION_WATCH_TABLES,
  type SessionCardBaseline,
  type UndoneSessionAnswer,
  undoneSessionKeysToSkip,
  type SessionRemovalReason,
} from "@deephaus/local-db";
import {
  examStudyOverlap,
  parseStudyQueueOptions,
  responseMsSince,
  studyNow,
  studyQueueQuery,
  type CardFieldFix,
  type ExamListResponse,
  type ExamSummaryDto,
  type FinishSession,
  type SittingAnswer,
  type StudyFinishResponse,
  type StudyQueueOptions,
  isDesktopApp,
} from "@deephaus/shared";

import Link from "next/link";
import { analytics } from "@/lib/analytics/client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FIRST_SESSION_CARDS, ONBOARDING_EVENTS } from "@deephaus/shared";
import { apiFetch } from "@/lib/api/fetch";
import { getPowerSync, offlineEnabled } from "@/lib/offline/db";
import { DeckSubscriptionSync } from "@/components/deck-subscription-sync";
import { StudyCardPanel, type StudyCardData } from "@/components/study-card-panel";
import { STUDY_GRADES } from "@/components/study-review-chrome";
import {
  StudyCardFace,
  StudyDock,
  StudyError,
  StudyFrame,
  StudyHeader,
  StudyMessage,
  StudyMeta,
  StudyMoreMenu,
  StudySkeleton,
} from "@/components/study/study-chrome";
import {
  useStudyPanel,
  type StudyPanelState,
  useStudyPreferences,
  useStudyShortcuts,
} from "@/components/study/use-study-session-controls";
import { StudyFinish, type FinishExamInfo } from "@/components/study/study-finish";
import { FirstSessionCoach, FirstSessionFinish } from "@/components/study/first-session";
import { useFirstSession } from "@/lib/onboarding/first-session";
import { useStudyControllerBridge } from "@/lib/study/controller";
import { discussHref, FlagCardDialog, useDeckShared } from "@/components/shared-deck/study-share";
import { timeLeftLabel } from "@/components/exams/exam-helpers";
import { useAiContext } from "@/lib/ai-assistant/context";
import { invalidateStudyCaches } from "@/lib/client-cache/prefetch";
import { cacheKeys } from "@/lib/client-cache/keys";
import {
  chainStudyQueues,
  pickReviewDecks,
  sumQueueCounts,
  type ChainedPage,
  type StudyQueueChain,
} from "@/lib/study/combined-queue";
import type { StudyDeckOption } from "@/lib/study/decks";
import { consumeReviewQueue } from "@/lib/study/review-cache";
import {
  dropCardAfter,
  dropLaterCopies,
  insertBySeq,
  keysAfter,
  withCardContent,
} from "@/lib/study/session-queue";
import { studySitting, type SittingCard } from "@/lib/study/sitting";
import { useAutoplayCardAudio } from "@/lib/study/use-autoplay-card-audio";
import { useStudyMediaPreload } from "@/lib/study/use-study-media-preload";
import { useOneByOneReveal } from "@/lib/study/one-by-one";
import { deckHref } from "@/lib/decks/deck-link";

type Grade = "again" | "hard" | "good" | "easy";

const GRADES = STUDY_GRADES;

interface ReviewCard {
  id: string;
  queue_key: string;
  cloze_ord: number | null;
  type: "basic" | "cloze" | "image-occlusion";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  occlusion_data?: unknown;
  /** Cloze cards: the asked blanks are revealed one at a time. */
  one_by_one?: boolean;
  tags: string[];
  state: number;
  due: string;
  reps: number;
  lapses: number;
  is_new: boolean;
  intervals: Record<Grade, string>;
  /** Set by exam queues, whose cards come from several decks. */
  deck_id?: string;
  deck_name?: string;
}

/** A card in the session, tagged with the deck it came from. */
interface SessionCard extends ReviewCard {
  deck_id: string;
  deck_name: string;
  /** The queue the card was served by (a deck, or an exam), which owns its counts. */
  source_id: string;
  /** Set when an exam's queue served the card: its answer counts towards that exam. */
  exam_id?: string;
}

interface QueueCounts {
  due: number;
  new: number;
  learning: number;
  total: number;
}

interface QueueResponse {
  deck: { id: string; name: string };
  cards: ReviewCard[];
  /** Hour (0-23) the study day rolls over — Anki's "next day starts at". */
  day_start_hour?: number;
  /** IANA timezone the rollover hour is read in; null or missing means the device's own. */
  timezone?: string | null;
  /** True when the queue was filled by pulling learning cards ahead of time. */
  learn_ahead?: boolean;
  /** Deck queues only: where the deck puts new cards (see chainStudyQueues). */
  new_card_position?: string;
  offline_media_deferred?: number;
  counts: QueueCounts & {
    new_today_remaining?: number;
    new_held_back?: number;
    new_per_day_limit?: number;
  };
  /** Exam queues only. */
  exam?: ExamSummaryDto;
  skipped?: number;
  next_ready_at?: string | null;
}

const DEFAULT_DAY_START_HOUR = 4;

const EMPTY_COUNTS: QueueCounts = { due: 0, new: 0, learning: 0, total: 0 };

const NO_OPTIONS: StudyQueueOptions = {};

const EMPTY_STATS: SessionStats = { again: 0, hard: 0, good: 0, easy: 0 };

interface SessionStats {
  again: number;
  hard: number;
  good: number;
  easy: number;
}

interface CardReviewSnapshot {
  due: string;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  reps: number;
  lapses: number;
  state: number;
  last_review: string | null;
  learning_steps: number;
  /** FSRS-7 fast trace; absent on states scheduled with FSRS-6. */
  stability_fast?: number | null;
  fsrs_version?: number | null;
}

interface ReviewLogSnapshot {
  rating: number;
  state: number;
  due: string;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  last_elapsed_days: number;
  scheduled_days: number;
  review: string;
}

interface ReviewHistoryEntry {
  /** The order the answer was given in; saves can finish in another. */
  seq: number;
  reviewId?: string;
  cardIndex: number;
  card: SessionCard;
  grade: Grade;
  previousState: CardReviewSnapshot | null;
  nextState: CardReviewSnapshot;
  log: ReviewLogSnapshot;
  /** As the finish page counts it; redo puts it back. */
  answer: SittingAnswer<SittingCard>;
}

interface GradeResponse {
  review_id?: string;
  previous_state: CardReviewSnapshot | null;
  next_state: CardReviewSnapshot;
  log: ReviewLogSnapshot;
  state: number;
  due: string;
  reps: number;
  lapses: number;
  intervals: Record<Grade, string>;
}

interface RestoreResponse {
  state: number;
  due: string;
  reps: number;
  lapses: number;
  is_new: boolean;
  intervals: Record<Grade, string>;
}

/** A failed request with its status, so a card that is gone can be told from a save worth retrying. */
class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const CARD_GONE_NOTICE = "This card was deleted, so it was skipped.";

/** Said when the card on screen leaves because of a change made on another device. */
const CHANGED_ELSEWHERE_NOTICE: Record<SessionRemovalReason, string> = {
  deleted: CARD_GONE_NOTICE,
  suspended: "This card was suspended on another device, so it was skipped.",
  answered: "You answered this card on another device, so it was skipped.",
  edited: "This card was changed on another device, so it was skipped.",
};

async function fetchQueueFromNetwork(
  sourceId: string,
  kind: "deck" | "exam" = "deck",
  options: StudyQueueOptions = {},
): Promise<QueueResponse> {
  const query = kind === "deck" ? studyQueueQuery(options) : "";
  const path =
    kind === "exam"
      ? `/api/exams/${sourceId}/queue`
      : `/api/decks/${sourceId}/review${query ? `?${query}` : ""}`;
  const res = await apiFetch(path, { cache: "no-store" });
  if (!res.ok) {
    throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as QueueResponse;
}

/** Cards left in the session page when the next page is fetched in the background. */
const REFILL_AHEAD = 3;

/** A next-page fetch started before the session page ran out. */
interface PendingRefill {
  /** Null until the fetch lands, and when no deck has more cards. */
  page: ChainedPage<QueueResponse> | null;
}

/** Cards for the session from one queue's page. */
function sessionCards({ deckId, queue }: ChainedPage<QueueResponse>): SessionCard[] {
  return queue.cards.map((card) => ({
    ...card,
    deck_id: card.deck_id ?? deckId,
    deck_name: card.deck_name ?? queue.deck.name,
    source_id: deckId,
    exam_id: queue.exam ? deckId : undefined,
  }));
}

/**
 * Decks for a combined session. With `only`, just those decks (a paused deck
 * picked on purpose is kept); otherwise every deck that isn't paused.
 */
async function fetchReviewDecks(only?: string[]): Promise<StudyDeckOption[]> {
  const res = await apiFetch(cacheKeys.studyDecks, { cache: "no-store" });
  if (!res.ok) {
    throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
  }
  const body = (await res.json()) as { decks?: StudyDeckOption[] };
  const decks = body.decks ?? [];
  const chosen = only ? new Set(only) : null;
  return pickReviewDecks(
    chosen ? decks.filter((deck) => chosen.has(deck.id)) : decks.filter((deck) => !deck.paused),
  );
}

/** Exams with cards worth studying now, soonest exam first. A failed fetch is no exams. */
async function fetchReadyExams(): Promise<ExamSummaryDto[]> {
  try {
    const res = await apiFetch(cacheKeys.exams, { cache: "no-store" });
    if (!res.ok) return [];
    const body = (await res.json()) as ExamListResponse;
    return (body.exams ?? [])
      .filter((exam) => exam.status === "active" && exam.ready_now > 0)
      .sort((a, b) => Date.parse(a.exam_at) - Date.parse(b.exam_at));
  } catch {
    return [];
  }
}

/**
 * Decks whose cards a combined session brings forward: tomorrow's reviews, or
 * the ones still being learned. They have nothing due, so the ordinary list
 * of decks with work would leave them out.
 */
async function fetchForwardDecks(options: StudyQueueOptions): Promise<StudyDeckOption[]> {
  const res = await apiFetch("/api/study/finish", { cache: "no-store" });
  if (!res.ok) {
    throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
  }
  const { decks } = (await res.json()) as StudyFinishResponse;
  return decks
    .filter(
      (deck) =>
        !deck.paused &&
        ((options.ahead && deck.ahead > 0) || (options.learning && deck.returning > 0)),
    )
    .map((deck) => ({
      id: deck.id,
      title: deck.title,
      due: deck.due + (options.ahead ? deck.ahead : 0) + (options.learning ? deck.returning : 0),
      new: deck.new,
      waiting:
        deck.waiting + (options.ahead ? deck.ahead : 0) + (options.learning ? deck.returning : 0),
    }));
}

/** A graded card as the finish page counts and shows it. */
function sittingAnswer(
  id: string,
  session: string,
  card: SessionCard,
  grade: Grade,
  ms: number | null | undefined,
): SittingAnswer<SittingCard> {
  return {
    id,
    session,
    key: card.queue_key,
    deckId: card.deck_id,
    deckName: card.deck_name,
    grade,
    isNew: card.is_new,
    ms: ms ?? 0,
    at: Date.now(),
    card: {
      id: card.id,
      type: card.type,
      front: card.front,
      back: card.back,
      cloze_text: card.cloze_text,
      extra: card.extra,
      occlusion_data: card.occlusion_data ?? null,
      cloze_ord: card.cloze_ord,
      deck_id: card.deck_id,
      lapses: card.lapses,
    },
  };
}

function applyRestoreToCard(card: SessionCard, restored: RestoreResponse): SessionCard {
  return {
    ...card,
    state: restored.state,
    due: restored.due,
    reps: restored.reps,
    lapses: restored.lapses,
    is_new: restored.is_new,
    intervals: restored.intervals,
  };
}

/** Normalize review-queue counts into daily remaining learning / due / new. */
function normalizeQueueCounts(
  counts: QueueCounts & { new_today_remaining?: number },
): QueueCounts {
  return {
    due: counts.due,
    learning: counts.learning,
    // Prefer today's remaining new-card supply over the deck-wide new total.
    new: counts.new_today_remaining ?? counts.new,
    total: counts.total,
  };
}

/**
 * Reviews one deck, one exam, or with neither everything there is to study
 * today: each exam with cards ready, then each deck with work, chained into a
 * single session (see study-chain in @deephaus/shared). An exam's cards are
 * ordinary cards: they are graded through the same route, marked as exam study.
 * `deckIds` narrows the combined session to the decks picked on the Decks
 * page, studied on their own without exams.
 */
export function StudyMode({
  deckId,
  deckTitle,
  examId,
  deckIds,
  options = NO_OPTIONS,
}: {
  deckId?: string;
  deckTitle?: string;
  examId?: string;
  deckIds?: string[];
  /** Set when the finish page asked for more than the ordinary day. */
  options?: StudyQueueOptions;
}) {
  // Game controller buttons drive the session, its finish page and Look over.
  useStudyControllerBridge();
  // A string key, so a new array holding the same ids doesn't reload the queue.
  const pickedKey =
    !deckId && !examId && deckIds && deckIds.length > 0 ? deckIds.join(",") : null;
  const [mediaDeferredByDeck, setMediaDeferredByDeck] = useState<Record<string, number>>({});
  const [queue, setQueue] = useState<SessionCard[]>([]);
  const [countsByDeck, setCountsByDeck] = useState<Record<string, QueueCounts>>({});
  const [idx, setIdx] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(true);
  /** Checking the server for more due/learning cards after finishing the local queue. */
  const [refilling, setRefilling] = useState(false);
  const [dayStartHour, setDayStartHour] = useState(DEFAULT_DAY_START_HOUR);
  const [dayTimeZone, setDayTimeZone] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [stats, setStats] = useState<SessionStats>(EMPTY_STATS);
  /** The account's first session coaches grading, then stops after a few cards to show the plan. */
  const [firstSession, markPlanSeen] = useFirstSession(!examId && !options.ahead && !options.learning);
  const [keptGoing, setKeptGoing] = useState(false);
  const [coachDone, setCoachDone] = useState(false);
  /** When the first review of the current run happened, for session duration. */
  const sessionStartedAt = useRef<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [undoStack, setUndoStackState] = useState<ReviewHistoryEntry[]>([]);
  // Mirrored in a ref, so an undo that waited for a grade to save reads the stack
  // as that save left it rather than as it was when Undo was pressed.
  const undoStackRef = useRef<ReviewHistoryEntry[]>([]);
  const setUndoStack = useCallback(
    (next: ReviewHistoryEntry[] | ((stack: ReviewHistoryEntry[]) => ReviewHistoryEntry[])) => {
      undoStackRef.current = typeof next === "function" ? next(undoStackRef.current) : next;
      setUndoStackState(undoStackRef.current);
    },
    [],
  );
  const [redoStack, setRedoStack] = useState<ReviewHistoryEntry[]>([]);
  /** Grades still being saved. Undo, redo and suspend wait for them. */
  const [gradesInFlight, setGradesInFlight] = useState(0);
  const gradesInFlightRef = useRef(0);
  /** Settles as each grade's save finishes, so Undo can wait for it instead of being disabled. */
  const gradeSavesRef = useRef(new Set<Promise<void>>());
  /** Set the moment an undo, redo or suspend starts, before the render that disables the dock. */
  const submittingRef = useRef(false);
  // Read by work that finishes after later renders: a failed save, a suspend.
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const idxRef = useRef(idx);
  idxRef.current = idx;
  const doneRef = useRef(done);
  doneRef.current = done;
  const refillingRef = useRef(refilling);
  refillingRef.current = refilling;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const { textScaleIndex, setTextScale, audioAutoplay, setAudioAutoplay } = useStudyPreferences();
  /** Decks subscribed from the community, kept up to date during a combined session. */
  const [communityDeckIds, setCommunityDeckIds] = useState<string[]>([]);
  const [examName, setExamName] = useState<string | null>(null);
  /** "14 days left", shown next to the exam's name while studying for it. */
  const [examWhen, setExamWhen] = useState<string | null>(null);
  const [examEnd, setExamEnd] = useState<FinishExamInfo | null>(null);
  /** Names this session's answers in the sitting. */
  const [sessionKey, setSessionKey] = useState(() => crypto.randomUUID());
  const sessionKeyRef = useRef(sessionKey);
  sessionKeyRef.current = sessionKey;
  // A string key, so a new object with the same options doesn't reload the queue.
  const optionsKey = studyQueueQuery(options);
  const finishSession = useMemo<FinishSession>(
    () => ({
      kind: examId ? "exam" : deckId ? "deck" : "all",
      id: examId ?? deckId,
      options: parseStudyQueueOptions((key) => new URLSearchParams(optionsKey).get(key)),
    }),
    [deckId, examId, optionsKey],
  );

  const chain = useRef<StudyQueueChain<QueueResponse> | null>(null);
  /** What the replica said about each queued card when the session first looked. */
  const replicaBaselines = useRef(new Map<string, SessionCardBaseline>());
  // Answers taken back here that the replica may still count (see undoneSessionKeysToSkip).
  const undoneAnswers = useRef(new Map<string, UndoneSessionAnswer>());
  const pendingRefill = useRef<PendingRefill | null>(null);
  const savingQueueKeys = useRef(new Set<string>());
  const gradeSeq = useRef(0);
  const shownAtRef = useRef(Date.now());
  // Help shown for a card before its grade, by queue key; recorded with the review.
  const aidsShown = useRef(new Map<string, { hint: boolean; explain: boolean }>());

  const counts = useMemo(() => sumQueueCounts(countsByDeck, EMPTY_COUNTS), [countsByDeck]);
  const mediaDeferred = Object.values(mediaDeferredByDeck).reduce((sum, n) => sum + n, 0);

  const updateCounts = useCallback(
    (deck: string, update: (counts: QueueCounts) => QueueCounts) => {
      setCountsByDeck((prev) => ({ ...prev, [deck]: update(prev[deck] ?? EMPTY_COUNTS) }));
    },
    [],
  );

  const recordPage = useCallback((deck: string, page: QueueResponse) => {
    if (page.exam) {
      // Only read in a single-exam session, where there is one exam to name.
      setExamName(page.deck.name);
      const exam = page.exam;
      setExamWhen(timeLeftLabel(exam.exam_at, { timezone: exam.timezone, hasTime: exam.has_time }));
      setExamEnd((previous) => ({
        examAt: exam.exam_at,
        target: exam.target_recall,
        recallStart: previous?.recallStart ?? exam.snapshot.recall_now,
        recallNow: exam.snapshot.recall_now,
        skipped: page.skipped ?? 0,
        // The exam's next session, as its page names it; the queue's next
        // ready card is only a fallback, since one card is not a session.
        nextAt: exam.next_session_at ?? page.next_ready_at ?? null,
      }));
    }
    setMediaDeferredByDeck((prev) => ({ ...prev, [deck]: page.offline_media_deferred ?? 0 }));
  }, []);

  const loadQueue = useCallback(async () => {
    pendingRefill.current = null;
    replicaBaselines.current.clear();
    undoneAnswers.current.clear();
    setLoading(true);
    setError(null);
    try {
      const single = deckId || examId;
      const picked = pickedKey?.split(",");
      const options = finishSession.options;
      const forward = Boolean(options.ahead || options.learning);
      // Decks picked on the Decks page are studied on their own, without exams.
      const withExams = !single && !picked && !forward;
      // The exam list is the slower of the two answers a combined session waits
      // for, and most days it only says "no exam is ready". So the first
      // deck's cards are asked for as soon as the decks are known, beside it,
      // rather than after it. They are used only when no exam goes first: an
      // exam's session can answer the same cards, and the deck is asked again
      // when its turn comes.
      const early: { deckId?: string; queue?: Promise<QueueResponse> } = {};
      const [decks, exams] = single
        ? [null, []]
        : await Promise.all([
            (forward ? fetchForwardDecks(options) : fetchReviewDecks(picked)).then((list) => {
              const first = withExams ? list[0] : undefined;
              if (first) {
                early.deckId = first.id;
                early.queue = fetchQueueFromNetwork(first.id, "deck", options);
                // Unused when an exam goes first; its failure is nobody's problem then.
                early.queue.catch(() => undefined);
              }
              return list;
            }),
            withExams ? fetchReadyExams() : Promise.resolve<ExamSummaryDto[]>([]),
          ]);
      const examIds = new Set(examId ? [examId] : exams.map((exam) => exam.id));
      // Use the queue warmed by the deck page / sidebar hover when available so
      // the reviewer renders immediately instead of waiting on a cold fetch.
      let warmed = deckId && !optionsKey ? consumeReviewQueue(deckId) : null;
      const fetchDeck = async (id: string) => {
        const pending = warmed;
        warmed = null;
        if (pending) {
          try {
            return (await pending) as QueueResponse;
          } catch {
            // Fall through to a fresh fetch.
          }
        }
        if (early.queue && early.deckId === id && exams.length === 0) {
          const asked = early.queue;
          // Once only: a later page of the same deck is a new request.
          early.queue = undefined;
          try {
            return await asked;
          } catch {
            // Fall through to a fresh fetch.
          }
        }
        return fetchQueueFromNetwork(id, examIds.has(id) ? "exam" : "deck", options);
      };

      setMediaDeferredByDeck({});
      chain.current = chainStudyQueues<ReviewCard, QueueResponse>(
        // Exam work first: it is the part with a deadline.
        decks ? [...exams.map((exam) => exam.id), ...decks.map((deck) => deck.id)] : [single!],
        fetchDeck,
        recordPage,
      );
      const page = await chain.current.next(new Set());

      setCommunityDeckIds(decks?.filter((deck) => deck.is_community).map((deck) => deck.id) ?? []);
      // An exam and a deck often want the same cards. The exam's session comes
      // first, so its share is taken off the deck's own counts.
      const overlap = examStudyOverlap(exams, decks ?? []).byDeck;
      setCountsByDeck({
        ...Object.fromEntries(
          exams.map((exam) => {
            const ready = exam.ready_by_deck.reduce(
              (sum, deck) => ({ due: sum.due + deck.due + deck.early, new: sum.new + deck.new }),
              { due: 0, new: 0 },
            );
            return [exam.id, { ...ready, learning: 0, total: exam.ready_now }];
          }),
        ),
        ...Object.fromEntries(
          (decks ?? []).map((deck) => {
            const covered = overlap.get(deck.id) ?? { due: 0, new: 0 };
            const due = Math.max(0, deck.due - covered.due);
            const fresh = Math.max(0, deck.new - covered.new);
            return [deck.id, { due, new: fresh, learning: 0, total: due + fresh }];
          }),
        ),
        ...(page ? { [page.deckId]: normalizeQueueCounts(page.queue.counts) } : {}),
      });
      setQueue(page ? sessionCards(page) : []);
      setDayStartHour(page?.queue.day_start_hour ?? DEFAULT_DAY_START_HOUR);
      setDayTimeZone(page?.queue.timezone ?? null);
      setIdx(0);
      setRevealed(false);
      setDone(!page);
      setUndoStack([]);
      setRedoStack([]);
      setStats(EMPTY_STATS);
      setSessionKey(crypto.randomUUID());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load review queue");
    } finally {
      setLoading(false);
    }
  }, [deckId, examId, finishSession, optionsKey, pickedKey, recordPage, setUndoStack]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  // Decode the current card's answer images and the next few cards before they
  // are shown so they never pop in.
  useStudyMediaPreload(queue, idx);

  // Fetch the next page a few cards before this one runs out, so finishing the
  // page moves straight to the next card instead of showing a loading skeleton.
  useEffect(() => {
    if (loading || done || pendingRefill.current || queue.length === 0) return;
    if (queue.length - idx > REFILL_AHEAD) return;
    const refill: PendingRefill = { page: null };
    pendingRefill.current = refill;
    // Cards still to be shown, or being saved, may come back from the server.
    const exclude = new Set([...queue.slice(idx).map((c) => c.queue_key), ...savingQueueKeys.current]);
    chain.current
      ?.next(exclude)
      .then((page) => {
        refill.page = page;
      })
      .catch(() => undefined);
  }, [queue, idx, loading, done]);

  const card = queue[idx];

  // Held here, not in the card view, so an open Hint, Explain or Edit panel stays
  // open while the next batch of cards loads (the card view is swapped for the
  // loading frame then). It closes when the session finishes.
  const studyPanel = useStudyPanel(card?.queue_key);
  const setStudyPanelMode = studyPanel[1];
  useEffect(() => {
    if (done) setStudyPanelMode(null);
  }, [done, setStudyPanelMode]);

  // Time each answer from when its card came on screen, including a card
  // brought back by undo or by a failed save.
  useEffect(() => {
    shownAtRef.current = Date.now();
  }, [idx, card?.queue_key]);

  const cardQueueKey = card?.queue_key;
  const noteAidShown = useCallback(
    (kind: "hint" | "explain") => {
      if (!cardQueueKey) return;
      const shown = aidsShown.current.get(cardQueueKey) ?? { hint: false, explain: false };
      shown[kind] = true;
      aidsShown.current.set(cardQueueKey, shown);
    },
    [cardQueueKey],
  );

  const restoreReviewState = useCallback(
    async (
      entry: ReviewHistoryEntry,
      mode: "undo" | "redo",
    ): Promise<RestoreResponse | null> => {
      const res = await apiFetch(`/api/cards/${entry.card.id}/review/restore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cloze_ord: entry.card.cloze_ord ?? 0,
          review_state: mode === "undo" ? entry.previousState : entry.nextState,
          log_id: entry.reviewId,
          log_action: mode === "undo" ? "delete_latest" : "insert",
          log: mode === "redo" ? entry.log : undefined,
        }),
      });
      if (!res.ok) {
        throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
      }
      return (await res.json()) as RestoreResponse;
    },
    [],
  );

  const grade = useCallback(
    async (g: Grade) => {
      // Not while an undo, redo or suspend is changing the queue.
      if (!card || submittingRef.current) return;

      const gradedIndex = idx;
      const gradedCard = card;
      const seq = ++gradeSeq.current;
      const responseMs = responseMsSince(shownAtRef.current);
      // Taken once: the card starts clean if it comes back later in the session.
      const aids = aidsShown.current.get(gradedCard.queue_key);
      aidsShown.current.delete(gradedCard.queue_key);
      const gradeMeta = GRADES.find((x) => x.id === g)!;
      const endOfPage = gradedIndex + 1 >= queue.length;
      const prefetched = endOfPage ? (pendingRefill.current?.page ?? null) : null;
      // With the next page already here, carry on without a server round trip;
      // otherwise check the server once this grade is saved.
      const advancingToDone = endOfPage && !prefetched;
      if (endOfPage) pendingRefill.current = null;

      setRevealed(false);
      setStats((s) => ({ ...s, [g]: s[g] + 1 }));
      // A new answer replaces whatever was undone. Cleared now, not when the
      // save lands, so no redo can point past a card put back after a failure.
      setRedoStack([]);
      gradesInFlightRef.current += 1;
      setGradesInFlight((n) => n + 1);
      let settleSave = () => {};
      const saved = new Promise<void>((resolve) => {
        settleSave = resolve;
      });
      gradeSavesRef.current.add(saved);
      if (prefetched) {
        setQueue((prev) => [...prev, ...sessionCards(prefetched)]);
        // A new deck's counts are fresh; this deck's were adjusted as cards were graded.
        if (prefetched.deckId !== gradedCard.source_id) {
          updateCounts(prefetched.deckId, () => normalizeQueueCounts(prefetched.queue.counts));
        }
        setIdx(gradedIndex + 1);
      } else if (advancingToDone) {
        // Don't end the session yet — the deck may still have due or learning
        // cards (including ones re-scheduled during this session). Check the
        // server before showing the completion screen.
        setRefilling(true);
      } else {
        setIdx(gradedIndex + 1);
      }

      setError(null);
      sessionStartedAt.current ??= Date.now();
      analytics.capture("card_reviewed", {
        deck_id: gradedCard.deck_id,
        rating: gradeMeta.rating,
        grade: g,
        card_type: gradedCard.type,
        is_new: gradedCard.is_new,
        online: typeof navigator === "undefined" ? true : navigator.onLine,
      });
      const mutationId = crypto.randomUUID();
      const answer = sittingAnswer(mutationId, sessionKeyRef.current, gradedCard, g, responseMs);
      studySitting.add(answer);
      savingQueueKeys.current.add(gradedCard.queue_key);
      undoneAnswers.current.delete(gradedCard.queue_key);
      // Refill from the server: remaining due cards past the session page
      // size, learning cards that came due mid-session, and (when nothing
      // else is left) learning cards pulled ahead by the learn-ahead window.
      // An earlier card whose save failed meanwhile was put back after this
      // one, so it is shown before the session ends.
      const checkForMore = async () => {
        const continueOrFinish = () => {
          if (queueRef.current.length > gradedIndex + 1) {
            setIdx(gradedIndex + 1);
          } else {
            setDone(true);
            invalidateStudyCaches();
          }
        };
        try {
          // Cards being saved, and cards put back ahead after a failed save,
          // are still due on the server: fetched again they'd be shown twice.
          const exclude = new Set([
            ...savingQueueKeys.current,
            ...keysAfter(queueRef.current, gradedIndex),
          ]);
          exclude.delete(gradedCard.queue_key);
          const refreshed = await chain.current?.next(exclude);
          if (refreshed) {
            setQueue((prev) => [...prev, ...sessionCards(refreshed)]);
            updateCounts(refreshed.deckId, () => normalizeQueueCounts(refreshed.queue.counts));
            setIdx(gradedIndex + 1);
          } else {
            continueOrFinish();
          }
        } catch {
          // Refill is best-effort; the review itself succeeded.
          continueOrFinish();
        } finally {
          setRefilling(false);
        }
      };
      try {
        const res = await apiFetch(`/api/cards/${gradedCard.id}/review`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            rating: gradeMeta.rating,
            cloze_ord: gradedCard.cloze_ord ?? 0,
            client_mutation_id: mutationId,
            answered_at: studyNow().toISOString(),
            raw_answered_at: new Date().toISOString(),
            response_ms: responseMs,
            hint_used: aids?.hint ?? false,
            explain_used: aids?.explain ?? false,
            surface: isDesktopApp() ? "desktop" : "web",
            ...(gradedCard.exam_id ? { context: "exam", exam_id: gradedCard.exam_id } : {}),
          }),
          keepalive: true,
        });
        if (!res.ok) {
          throw new RequestError(
            (await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`,
            res.status,
          );
        }
        const data = (await res.json()) as GradeResponse;
        updateCounts(gradedCard.source_id, (prev) =>
          applyReviewToCounts(
            prev,
            { is_new: gradedCard.is_new, state: gradedCard.state },
            { state: data.next_state.state, due: data.next_state.due },
            dayStartHour,
            undefined,
            dayTimeZone,
          ),
        );
        // By answer order: a slow save landing after a later card's would
        // otherwise make Undo take back the wrong answer.
        setUndoStack((stack) =>
          insertBySeq(stack, {
            seq,
            cardIndex: gradedIndex,
            card: gradedCard,
            grade: g,
            previousState: data.previous_state,
            reviewId: mutationId,
            nextState: data.next_state,
            log: data.log,
            answer,
          }),
        );
        if (advancingToDone) await checkForMore();
      } catch (err) {
        studySitting.remove(mutationId);
        setStats((s) => ({ ...s, [g]: Math.max(0, s[g] - 1) }));
        const current = idxRef.current;
        if (err instanceof RequestError && err.status === 404) {
          // The card was deleted elsewhere (another tab, a shared deck's
          // update). Put back, it could never be saved or suspended and the
          // session would be stuck on it, so it is left behind instead, and
          // its gaps still to come go with it. Cards already passed keep
          // their places, so the undo stack's indexes hold.
          const queueNow = queueRef.current;
          const gone = [gradedCard, ...queueNow.filter((c, i) => i > current && c.id === gradedCard.id)];
          for (const removed of gone) {
            updateCounts(removed.source_id, (prev) =>
              removeCardFromCounts(prev, cardCountBucket(removed)),
            );
          }
          // A page fetched earlier may still hold the card.
          pendingRefill.current = null;
          setQueue((prev) => dropCardAfter(prev, current, gradedCard.id));
          setError(CARD_GONE_NOTICE);
          if (advancingToDone) await checkForMore();
          return;
        }
        if (advancingToDone) setRefilling(false);
        if (current === gradedIndex) {
          // Nothing was answered after it: show it again where it is.
          setDone(false);
          setIdx(gradedIndex);
        } else {
          // Later cards were answered while this one saved. Put only this card
          // back, in front of the next unanswered one; the answered cards stay
          // behind, so none of them comes round to be graded twice. The card at
          // `current` is answered when the session ended or is checking for more.
          const anotherRefilling = refillingRef.current;
          const at = doneRef.current || anotherRefilling ? current + 1 : current;
          setQueue((prev) => [...prev.slice(0, at), gradedCard, ...prev.slice(at)]);
          // While another grade checks for more, it moves on to this card itself.
          if (!anotherRefilling) {
            setDone(false);
            setIdx(at);
          }
        }
        setRevealed(true);
        setError(err instanceof Error ? err.message : "Failed to submit grade");
      } finally {
        savingQueueKeys.current.delete(gradedCard.queue_key);
        gradesInFlightRef.current -= 1;
        setGradesInFlight((n) => n - 1);
        gradeSavesRef.current.delete(saved);
        settleSave();
      }
    },
    [card, idx, queue.length, dayStartHour, dayTimeZone, updateCounts, setUndoStack],
  );

  const undoReview = useCallback(async () => {
    if (submittingRef.current) return;
    if (undoStackRef.current.length === 0 && gradesInFlightRef.current === 0) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      // Pressed while a grade is still saving: its entry isn't on the stack yet,
      // so wait for it, or this would take back the card before it.
      while (gradeSavesRef.current.size > 0) {
        await Promise.all([...gradeSavesRef.current]);
      }
      const entry = undoStackRef.current[undoStackRef.current.length - 1];
      if (!entry) return;
      pendingRefill.current = null;
      const restored = await restoreReviewState(entry, "undo");
      if (!restored) return;
      undoneAnswers.current.set(entry.card.queue_key, {
        id: entry.card.id,
        ord: entry.card.cloze_ord ?? 0,
        reps: entry.nextState.reps,
      });
      setUndoStack((stack) => stack.slice(0, -1));
      setRedoStack((stack) => [...stack, entry]);
      studySitting.remove(entry.answer.id);
      setStats((s) => ({ ...s, [entry.grade]: Math.max(0, s[entry.grade] - 1) }));
      updateCounts(entry.card.source_id, (prev) =>
        revertReviewFromCounts(
          prev,
          { is_new: entry.card.is_new, state: entry.card.state },
          { state: entry.nextState.state, due: entry.nextState.due },
          dayStartHour,
          undefined,
          dayTimeZone,
        ),
      );
      // The card may have been queued again further on (graded Again, it came
      // straight back). That copy belongs to the answer taken back: left in,
      // it would be shown and graded a second time.
      setQueue((prev) =>
        dropLaterCopies(
          prev.map((c, i) => (i === entry.cardIndex ? applyRestoreToCard(c, restored) : c)),
          entry.cardIndex,
          entry.card.queue_key,
        ),
      );
      setDone(false);
      setIdx(entry.cardIndex);
      // Back to the question, so the card is answered again from recall.
      setRevealed(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to undo review");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [restoreReviewState, dayStartHour, dayTimeZone, updateCounts, setUndoStack]);

  const redoReview = useCallback(async () => {
    if (submittingRef.current || gradesInFlightRef.current > 0 || redoStack.length === 0) return;
    const entry = redoStack[redoStack.length - 1];
    pendingRefill.current = null;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const restored = await restoreReviewState(entry, "redo");
      if (!restored) return;
      undoneAnswers.current.delete(entry.card.queue_key);
      setRedoStack((stack) => stack.slice(0, -1));
      setUndoStack((stack) => [...stack, entry]);
      studySitting.add({ ...entry.answer, at: Date.now() });
      setStats((s) => ({ ...s, [entry.grade]: s[entry.grade] + 1 }));
      updateCounts(entry.card.source_id, (prev) =>
        applyReviewToCounts(
          prev,
          { is_new: entry.card.is_new, state: entry.card.state },
          { state: entry.nextState.state, due: entry.nextState.due },
          dayStartHour,
          undefined,
          dayTimeZone,
        ),
      );
      setQueue((prev) =>
        prev.map((c, i) => (i === entry.cardIndex ? applyRestoreToCard(c, restored) : c)),
      );
      setRevealed(false);
      if (entry.cardIndex + 1 >= queue.length) {
        setDone(true);
      } else {
        setIdx(entry.cardIndex + 1);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to redo review");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [queue.length, restoreReviewState, redoStack, dayStartHour, dayTimeZone, updateCounts, setUndoStack]);

  const suspendCurrentCard = useCallback(async () => {
    const suspendedCard = card;
    const suspendedIndex = idx;
    if (!suspendedCard || submittingRef.current || gradesInFlightRef.current > 0) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/cards/${suspendedCard.id}/suspend`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ suspended: true }),
      });
      // A card deleted elsewhere can't be suspended, but it leaves the queue all the same.
      const gone = res.status === 404;
      if (!res.ok && !gone) {
        throw new Error((await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`);
      }
      // A page fetched earlier may still hold the card's other clozes, which are suspended now too.
      pendingRefill.current = null;
      setRevealed(false);
      if (gone) setError(CARD_GONE_NOTICE);
      // The cards after this one move up a place, so a redo would land on the wrong card.
      setRedoStack([]);
      // Suspending takes every cloze of the card out of study, so the ones still to come go too.
      const keep = (c: SessionCard, i: number) => i < suspendedIndex || c.id !== suspendedCard.id;
      // From the queue as it is now, not as it was when the suspend started.
      const queueNow = queueRef.current;
      for (const removed of queueNow.filter((c, i) => !keep(c, i))) {
        updateCounts(removed.source_id, (prev) =>
          removeCardFromCounts(prev, cardCountBucket(removed)),
        );
      }
      if (suspendedIndex < queueNow.filter(keep).length) {
        setQueue((prev) => prev.filter(keep));
        return;
      }
      // That was the page's last card: carry on with whatever is left.
      const more = await chain.current
        ?.next(new Set([...savingQueueKeys.current, suspendedCard.queue_key]))
        .catch(() => null);
      setQueue((prev) => {
        const kept = prev.filter(keep);
        return more ? [...kept, ...sessionCards(more)] : kept;
      });
      setIdx(suspendedIndex);
      if (more) {
        updateCounts(more.deckId, () => normalizeQueueCounts(more.queue.counts));
      } else {
        setDone(true);
        invalidateStudyCaches();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to suspend card");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [card, idx, updateCounts]);

  // Another device can answer, suspend, delete or edit a card while this
  // session is open. The queue was read once, so it is checked against the
  // replica whenever the replica's cards change: cards dealt with elsewhere
  // leave the queue, and edits show on the cards still to come.
  const replicaSync = useRef<{ timer: ReturnType<typeof setTimeout> | null; running: boolean }>({
    timer: null,
    running: false,
  });
  const syncWithReplica = useCallback(async () => {
    const sync = replicaSync.current;
    const again = (ms: number) => {
      if (sync.timer) clearTimeout(sync.timer);
      sync.timer = setTimeout(() => void syncWithReplicaRef.current(), ms);
    };
    // Not while an answer, undo or page load is changing the queue: it is looked at once that settles.
    const busy = () =>
      loadingRef.current ||
      refillingRef.current ||
      submittingRef.current ||
      gradesInFlightRef.current > 0;
    if (sync.running || doneRef.current) return;
    if (busy()) return again(500);
    const queueNow = queueRef.current;
    const from = idxRef.current;
    if (queueNow.length === 0) return;
    sync.running = true;
    try {
      const states = await getLocalSessionCardStates(
        getPowerSync(),
        queueNow.map((c) => c.id),
      );
      // The session moved on while the replica was read: look again rather than act on an old picture.
      if (busy() || doneRef.current || queueRef.current !== queueNow || idxRef.current !== from) {
        return again(300);
      }
      const change = reconcileSessionQueue(
        queueNow,
        from,
        states,
        replicaBaselines.current,
        new Set([
          ...savingQueueKeys.current,
          ...undoneSessionKeysToSkip(undoneAnswers.current, states),
        ]),
      );
      if (change.removed.length === 0 && change.content.size === 0) return;
      setQueue((prev) => applySessionQueueChange(prev, change));
      if (change.removed.length === 0) return;
      for (const { card: removed } of change.removed) {
        updateCounts(removed.source_id, (prev) =>
          removeCardFromCounts(prev, cardCountBucket(removed)),
        );
      }
      // A page fetched earlier may hold the same cards, and the cards after
      // these move up, so a redo would land on the wrong one.
      pendingRefill.current = null;
      setRedoStack([]);
      const shown = change.removed.find((entry) => entry.index === from);
      if (shown) setRevealed(false);
      if (from < change.queue.length) {
        if (shown) setError(CHANGED_ELSEWHERE_NOTICE[shown.reason]);
        return;
      }
      // Nothing is left on this page: carry on with whatever else is ready.
      setRefilling(true);
      try {
        const more = await chain.current?.next(new Set(savingQueueKeys.current)).catch(() => null);
        if (more) {
          setQueue((prev) => [...prev, ...sessionCards(more)]);
          updateCounts(more.deckId, () => normalizeQueueCounts(more.queue.counts));
        } else {
          setDone(true);
          invalidateStudyCaches();
        }
      } finally {
        setRefilling(false);
      }
    } catch {
      // Best effort: the session carries on as it was.
    } finally {
      sync.running = false;
    }
  }, [updateCounts]);
  const syncWithReplicaRef = useRef(syncWithReplica);
  syncWithReplicaRef.current = syncWithReplica;
  useEffect(() => {
    if (!offlineEnabled) return;
    const sync = replicaSync.current;
    const schedule = () => {
      if (sync.timer) clearTimeout(sync.timer);
      sync.timer = setTimeout(() => void syncWithReplicaRef.current(), 150);
    };
    const dispose = getPowerSync().onChange(
      { onChange: schedule },
      { tables: SESSION_WATCH_TABLES, throttleMs: 300 },
    );
    return () => {
      dispose();
      if (sync.timer) clearTimeout(sync.timer);
    };
  }, []);
  // A new page of cards is noted as the replica has it now, so later changes show against it.
  useEffect(() => {
    if (!offlineEnabled || loading || queue.length === 0) return;
    void syncWithReplicaRef.current();
  }, [queue.length, loading]);

  const reviewedThisSession = stats.again + stats.hard + stats.good + stats.easy;
  const stoppedAtGoal = Boolean(firstSession) && !keptGoing && reviewedThisSession >= FIRST_SESSION_CARDS && !done;
  const showPlan = Boolean(firstSession) && (done || stoppedAtGoal) && reviewedThisSession > 0;
  useEffect(() => {
    if (showPlan) markPlanSeen();
  }, [showPlan, markPlanSeen]);
  // The grading tip is shown once: after the first grade it has done its job.
  useEffect(() => {
    if (reviewedThisSession > 0) setCoachDone(true);
  }, [reviewedThisSession]);
  const firstReviewCaptured = useRef(false);
  useEffect(() => {
    if (!firstSession?.neverGraded || reviewedThisSession === 0 || firstReviewCaptured.current) return;
    firstReviewCaptured.current = true;
    analytics.capture(ONBOARDING_EVENTS.firstReviewSaved, { deck_id: deckId ?? null, platform: "web" });
  }, [firstSession, reviewedThisSession, deckId]);
  // One event per finished run of cards: the activation and retention metrics
  // (first session, weekly active reviewers) count sessions, not single cards.
  // Continuing a run counts only its new reviews; "Study more" starts from zero.
  const sessionCapturedCount = useRef(0);
  useEffect(() => {
    if (reviewedThisSession === 0) sessionCapturedCount.current = 0;
    if (!(done || stoppedAtGoal) || reviewedThisSession <= sessionCapturedCount.current) return;
    const cards = reviewedThisSession - sessionCapturedCount.current;
    sessionCapturedCount.current = reviewedThisSession;
    const startedAt = sessionStartedAt.current;
    sessionStartedAt.current = null;
    analytics.capture("study_session_completed", {
      cards_reviewed: cards,
      duration_seconds: startedAt ? Math.round((Date.now() - startedAt) / 1000) : null,
      scope: examId ? "exam" : deckId ? "deck" : pickedKey ? "picked_decks" : "all",
      deck_id: deckId ?? null,
      exam_id: examId ?? null,
      first_session: Boolean(firstSession),
    });
  }, [done, stoppedAtGoal, reviewedThisSession, examId, deckId, pickedKey, firstSession]);

  if (loading || refilling) return <StudySkeleton panelOpen={studyPanel[0] != null} />;

  if (error && queue.length === 0) {
    return (
      <StudyMessage icon="ri-error-warning-line" body={error}>
        <button className="btn btn-primary" onClick={() => void loadQueue()}>
          Retry
        </button>
      </StudyMessage>
    );
  }

  const backHref = examId
    ? `/exams/${examId}`
    : deckId
      ? deckHref(deckId)
      : pickedKey
        ? "/decks"
        : "/dashboard";
  const backLabel = examId
    ? "Back to exam"
    : deckId
      ? "Back to deck"
      : pickedKey
        ? "Back to decks"
        : "Back to home";
  const sessionCompleted = stats.again + stats.hard + stats.good + stats.easy;


  if (showPlan) {
    return (
      <>
        <StudyError message={error} />
        <FirstSessionFinish
          deckId={deckId ?? null}
          studiedDeckId={deckId ?? queue[0]?.deck_id ?? null}
          reviewed={reviewedThisSession}
          canKeepGoing={!done}
          onKeepGoing={() => setKeptGoing(true)}
        />
      </>
    );
  }

  if (done) {
    return (
      <>
        <StudyError message={error} />
        <StudyFinish
          // A new session, or an answer taken back and given again, is a new ending.
          key={`${sessionKey}:${undoStack.length}`}
          session={finishSession}
          sessionKey={sessionKey}
          name={examId ? (examName ?? "Your exam") : (deckTitle ?? "")}
          exam={examEnd}
          backHref={backHref}
          backLabel={backLabel}
          onUndo={
            (undoStack.length > 0 || gradesInFlight > 0) && !submitting
              ? () => void undoReview()
              : undefined
          }
          onReload={() => void loadQueue()}
        />
      </>
    );
  }

  return (
    <>
      {communityDeckIds.map((id) => (
        <DeckSubscriptionSync key={id} deckId={id} />
      ))}
      <StudyCardView
        card={card}
        studyPanel={studyPanel}
        onAidShown={noteAidShown}
        title={
          examId
            ? [examName ?? card.deck_name, examWhen].filter(Boolean).join(" · ")
            : deckId
              ? (deckTitle ?? card.deck_name)
              : card.deck_name
        }
        backHref={backHref}
        backLabel={backLabel}
        mediaDeferred={mediaDeferred}
        revealed={revealed}
        submitting={submitting}
        gradesSaving={gradesInFlight > 0}
        counts={counts}
        sessionCompleted={sessionCompleted}
        error={error}
        grade={grade}
        undoReview={undoReview}
        redoReview={redoReview}
        // A grade still saving can be taken back: Undo waits for the save.
        canUndo={undoStack.length > 0 || gradesInFlight > 0}
        canRedo={redoStack.length > 0}
        setRevealed={setRevealed}
        textScaleIndex={textScaleIndex}
        onTextScaleChange={setTextScale}
        audioAutoplay={audioAutoplay}
        onAudioAutoplayChange={setAudioAutoplay}
        onCardUpdated={(updated) => {
          // By id: the card may be one graded earlier (Explain's Why?), and
          // every cloze sibling of an edited card shares its text.
          // Content only: `updated` can be a whole queue entry, and its gap,
          // key and schedule must not land on the card's other gaps.
          setQueue((prev) => prev.map((c) => (c.id === updated.id ? withCardContent(c, updated) : c)));
          studySitting.updateCard(
            (c) => c.id === updated.id,
            (c) => withCardContent(c, updated),
          );
        }}
        onSuspendCard={() => void suspendCurrentCard()}
        coach={
          firstSession?.neverGraded && !coachDone && revealed ? (
            <FirstSessionCoach onDismiss={() => setCoachDone(true)} />
          ) : null
        }
      />
    </>
  );
}

function StudyCardView({
  card,
  studyPanel,
  onAidShown,
  title,
  backHref,
  backLabel,
  mediaDeferred,
  revealed,
  submitting,
  gradesSaving,
  counts,
  sessionCompleted,
  error,
  grade,
  undoReview,
  redoReview,
  canUndo,
  canRedo,
  setRevealed,
  textScaleIndex,
  onTextScaleChange,
  audioAutoplay,
  onAudioAutoplayChange,
  onCardUpdated,
  onSuspendCard,
  coach,
}: {
  card: SessionCard;
  /** The open panel, kept by the session (useStudyPanel) so it outlives this view. */
  studyPanel: StudyPanelState;
  /** A hint or an explanation for this card reached the screen. */
  onAidShown: (kind: "hint" | "explain") => void;
  title: string;
  backHref: string;
  backLabel: string;
  mediaDeferred: number;
  revealed: boolean;
  /** An undo, redo or suspend is in flight. */
  submitting: boolean;
  /** A grade is still being saved: undo, redo and suspend wait for it. */
  gradesSaving: boolean;
  counts: QueueCounts;
  /** Reviews completed this session; drives the position and progress line. */
  sessionCompleted: number;
  error: string | null;
  grade: (g: Grade) => void;
  undoReview: () => void;
  redoReview: () => void;
  canUndo: boolean;
  canRedo: boolean;
  setRevealed: (v: boolean) => void;
  textScaleIndex: number;
  onTextScaleChange: (index: number) => void;
  audioAutoplay: boolean;
  onAudioAutoplayChange: (enabled: boolean) => void;
  onCardUpdated: (updated: StudyCardData) => void;
  onSuspendCard: () => void;
  /** A one-time tip shown above the grades. */
  coach?: ReactNode;
}) {
  // The panel stays open from card to card until the student closes it.
  const [panelMode, setPanelMode, panelOpenedHere] = studyPanel;
  const [editPrefill, setEditPrefill] = useState<CardFieldFix | null>(null);
  const [flagOpen, setFlagOpen] = useState(false);
  const deckShared = useDeckShared(card.deck_id);
  const router = useRouter();
  // A fix fills the Edit panel it was opened with, once. Opened again later,
  // the panel starts from the card as saved, keeping any wording changed since.
  useEffect(() => {
    if (panelMode !== "edit") setEditPrefill(null);
  }, [panelMode]);
  useEffect(() => {
    setEditPrefill(null);
  }, [card.queue_key]);
  useAutoplayCardAudio({
    cardKey: card.queue_key,
    questionFields: card.type === "cloze" ? [card.cloze_text] : [card.front],
    answerFields: card.type === "cloze" ? [card.extra] : [card.back, card.extra],
    revealed,
    enabled: audioAutoplay,
  });

  // Expose the current card to the topbar AI assistant.
  useAiContext({
    page: "study-card",
    deckId: card.deck_id,
    card: {
      id: card.id,
      type: card.type,
      front: card.front,
      back: card.back,
      cloze_text: card.cloze_text,
      extra: card.extra,
    },
  });

  const busy = submitting || gradesSaving;
  const oneByOne = useOneByOneReveal(card, revealed, setRevealed);
  useStudyShortcuts({
    panelMode,
    setPanelMode,
    revealed,
    onReveal: oneByOne.revealNext,
    onRevealAll: oneByOne.stepping ? oneByOne.revealAll : undefined,
    onGrade: grade,
    // The dock is disabled while an undo, redo or suspend is in flight; so are the keys.
    gradingBlocked: submitting,
    // Undo waits for a grade still saving itself, and ignores presses while
    // another undo, redo or suspend runs.
    onUndo: () => {
      if (canUndo) undoReview();
    },
    onRedo: () => {
      if (canRedo && !busy) redoReview();
    },
    onSuspend: () => {
      if (!busy) onSuspendCard();
    },
    textScaleIndex,
    onTextScaleChange,
  });

  // Progress across everything left today (learning + due + new), not just the
  // cards loaded into this session page.
  const remaining = counts.due + counts.new;
  const total = sessionCompleted + remaining;
  const progress = total > 0 ? Math.min(100, (sessionCompleted / total) * 100) : 100;
  const dueRemaining = Math.max(0, counts.due - counts.learning);
  const activeBucket = cardCountBucket(card);

  return (
    <>
    {flagOpen ? <FlagCardDialog cardId={card.id} onClose={() => setFlagOpen(false)} /> : null}
    <StudyFrame
      header={
        <StudyHeader
          backHref={backHref}
          backLabel={backLabel}
          title={title}
          progress={progress}
          panelMode={panelMode}
          onPanelChange={setPanelMode}
          revealed={revealed}
          more={
            <StudyMoreMenu
              onSuspend={onSuspendCard}
              suspendDisabled={busy}
              textScaleIndex={textScaleIndex}
              onTextScaleChange={onTextScaleChange}
              audioAutoplay={audioAutoplay}
              onAudioAutoplayChange={onAudioAutoplayChange}
              onFlag={deckShared ? () => setFlagOpen(true) : undefined}
              onDiscuss={
                deckShared
                  ? async () => {
                      const href = await discussHref(card.id, card.type === "cloze" ? card.cloze_text : card.front);
                      if (href) router.push(href);
                    }
                  : undefined
              }
            />
          }
        />
      }
      notices={
        <>
          <StudyError message={error} />
          {mediaDeferred > 0 ? (
            <p className="dh-note dh-study__notice" role="status">
              <i className="ri-information-line" aria-hidden />
              <span>{mediaDeferred} cards are deferred until their media downloads.</span>
            </p>
          ) : null}
        </>
      }
      card={
        <StudyCardFace
          card={card}
          cardKey={card.queue_key}
          revealed={revealed}
          textScaleIndex={textScaleIndex}
          steps={
            oneByOne.stepping
              ? { shown: oneByOne.shown, onRevealNext: oneByOne.revealNext }
              : undefined
          }
        />
      }
      dock={
        <>
          {coach}
          <StudyDock
            revealed={revealed}
            onReveal={oneByOne.revealNext}
            onGrade={grade}
            intervals={card.intervals}
            disabled={submitting}
            steps={
              oneByOne.stepping
                ? { shown: oneByOne.shown, total: oneByOne.total, onRevealAll: oneByOne.revealAll }
                : undefined
            }
          />
        </>
      }
      meta={
        <StudyMeta
          left={
            <button
              type="button"
              onClick={undoReview}
              // Not disabled while a grade saves or an undo runs: it would flash
              // grey on every card. undoReview waits or ignores the press instead.
              disabled={!canUndo}
              title="Undo (←)"
              aria-label="Undo (←)"
            >
              <i className="ri-arrow-go-back-line" aria-hidden />
              <span className="dh-study__meta-label">Undo</span>
            </button>
          }
          center={
            <>
              <span aria-current={activeBucket === "learning" ? "true" : undefined}>
                {counts.learning} learning
              </span>
              {" · "}
              <span aria-current={activeBucket === "review" ? "true" : undefined}>
                {dueRemaining} due
              </span>
              {" · "}
              <span aria-current={activeBucket === "new" ? "true" : undefined}>
                {counts.new} new
              </span>
            </>
          }
          right={
            <button
              type="button"
              onClick={redoReview}
              disabled={!canRedo}
              title="Redo (→)"
              aria-label="Redo (→)"
            >
              <span className="dh-study__meta-label">Redo</span>
              <i className="ri-arrow-go-forward-line" aria-hidden />
            </button>
          }
        />
      }
      panel={
        panelMode ? (
          <StudyCardPanel
            key={`${panelMode}:${card.queue_key}`}
            mode={panelMode}
            card={card}
            revealed={revealed}
            autoWrite={panelOpenedHere}
            deckId={card.deck_id}
            editPrefill={editPrefill}
            onOpenEdit={(fix) => {
              setEditPrefill(fix);
              setPanelMode("edit");
            }}
            onClose={() => setPanelMode(null)}
            onSaved={onCardUpdated}
            onAidShown={onAidShown}
          />
        ) : null
      }
    />
    </>
  );
}
