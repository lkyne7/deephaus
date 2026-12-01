import {
  deferUnavailableMedia,
  studyNow,
  ensureCardMedia,
  type LibraryCardMedia,
} from "@deephaus/shared";
import { mediaDownloadsEnabled } from "./media-storage";
/**
 * Offline-first data facade. When a PowerSync instance is configured
 * (EXPO_PUBLIC_POWERSYNC_URL), core study/exam/dashboard reads and review
 * writes run against the local SQLite replica and sync in the background.
 * Without it, calls fall through to the online API client.
 */
import type {
  BrowseCardRow,
  BrowseCardsResponse,
  CardExplainKind,
  CardExplainState,
  CardUpdateBody,
  CreateCardBody,
  DashboardStats,
  ExamDetailDto,
  ExamListResponse,
  ExamQueueResponse,
  ReviewHeatmapData,
  ReviewRestoreBody,
  ReviewRestoreResponse,
  StudyDecksResponse,
  StudyQueueResponse,
  SubmitReviewBody,
  SubmitReviewResponse,
} from "@deephaus/api-client";
import type {
  CardSort,
  DraftCard,
  Project,
  StudyFinishResponse,
  StudyQueueOptions,
} from "@deephaus/shared";
import {
  batchLocalCardAction,
  browseLocalCards,
  createLocalCard,
  deleteLocalCard,
  generateUuid,
  getLocalBrowseCard,
  getLocalCardExplanation,
  getLocalDashboardStats,
  getLocalExamDetail,
  getLocalExamList,
  getLocalExamQueue,
  getLocalReviewHeatmap,
  getLocalStudyDeckOptions,
  getLocalStudyFinish,
  getLocalStudyQueuePayload,
  listLocalProjects,
  restoreLocalReviewState,
  shouldUseLocalRead,
  shouldUseLocalWrite,
  submitLocalReview,
  suspendLocalCard,
  updateLocalCard,
} from "@deephaus/local-db";
import type { CardReviewRow, FsrsGrade } from "@deephaus/scheduling";
import { api } from "./api";
import { loadStoredSession } from "./auth-session";
import { getCachedNetworkState } from "./network-state";
import {
  ensurePowerSyncAccountReady,
  getPowerSync,
  hasPendingPowerSyncWrites,
  hasPowerSyncSyncedOnce,
  hasSyncedPowerSyncData,
  markPowerSyncServerWrite,
  offlineEnabled,
} from "./powersync";

async function ensureCurrentAccountReady(): Promise<boolean> {
  const session = await loadStoredSession();
  const userId = session?.user.id;
  if (!userId) return false;
  await ensurePowerSyncAccountReady(userId);
  return true;
}

function isApiError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof (error as { status?: unknown }).status === "number"
  );
}

/** The replica holds this account's data: it has completed a full sync at least once. */
function replicaIsUsable(): boolean {
  return offlineEnabled && hasPowerSyncSyncedOnce();
}

async function shouldReadLocally(): Promise<boolean> {
  if (!offlineEnabled) return false;
  if (!(await ensureCurrentAccountReady())) return false;
  const session = await loadStoredSession();
  const localIdentityOnly = !!session && !session.access_token;
  const hasPendingWrites = await hasPendingPowerSyncWrites();
  if (hasPendingWrites || (localIdentityOnly && hasPowerSyncSyncedOnce()))
    return true;
  try {
    const state = await getCachedNetworkState();
    return shouldUseLocalRead({
      online:
        state.isConnected !== false && state.isInternetReachable !== false,
      hasPendingWrites,
    });
  } catch {
    return false;
  }
}

async function shouldWriteLocally(): Promise<boolean> {
  if (!offlineEnabled) return false;
  if (!(await ensureCurrentAccountReady())) return false;
  const session = await loadStoredSession();
  const localIdentityOnly = !!session && !session.access_token;
  const hasPendingWrites = await hasPendingPowerSyncWrites();
  const hasSyncedData = hasSyncedPowerSyncData();
  if (
    hasPendingWrites ||
    hasSyncedData ||
    (localIdentityOnly && hasPowerSyncSyncedOnce())
  )
    return true;
  try {
    const state = await getCachedNetworkState();
    return shouldUseLocalWrite({
      online:
        state.isConnected !== false && state.isInternetReachable !== false,
      hasPendingWrites,
      hasSyncedData,
      hasSyncedOnce: hasPowerSyncSyncedOnce(),
    });
  } catch {
    // Before the first local sync, the server is the only authoritative copy.
    return false;
  }
}

/** Most cards a bulk action does locally while online; more go to the server. */
const LOCAL_BULK_MAX = 25;
/** Cards per bulk request (the route's limit is 500). */
const BULK_REQUEST_SIZE = 200;

/**
 * Whether a big bulk action can go to the server now: online, and with no
 * local writes queued, which must reach the server first to keep their order.
 */
async function canSendBulkToServer(): Promise<boolean> {
  if (!offlineEnabled) return true;
  if (await hasPendingPowerSyncWrites()) return false;
  try {
    const state = await getCachedNetworkState();
    return state.isConnected !== false && state.isInternetReachable !== false;
  } catch {
    return false;
  }
}

async function readWithOfflineFallback<T>(
  remote: () => Promise<T>,
  local: () => Promise<T>,
): Promise<T> {
  // A replica that has never finished a first sync is empty: read from it and
  // the app says "no decks, nothing due" as if that were true.
  if ((await shouldReadLocally()) && replicaIsUsable()) return local();
  try {
    return await remote();
  } catch (error) {
    // Client/auth errors are authoritative. Server outages and transport
    // failures may still use the last good local snapshot.
    if (
      !replicaIsUsable() ||
      (isApiError(error) && (error as { status: number }).status < 500)
    ) {
      throw error;
    }
    return local();
  }
}

async function writeWithOfflineFallback<T>(
  remote: () => Promise<T>,
  local: () => Promise<T>,
  options?: {
    /**
     * Disable the transport-failure fallback for non-idempotent creates: a
     * request that died mid-response may already have committed server-side,
     * and repeating it locally would produce a duplicate row after sync.
     */
    fallbackOnTransportError?: boolean;
  },
): Promise<T> {
  if (await shouldWriteLocally()) return local();
  try {
    const result = await remote();
    markPowerSyncServerWrite();
    return result;
  } catch (error) {
    // Validation/auth/RLS responses are authoritative. A transport failure may
    // have raced the connectivity check, so queue the same write locally. Not
    // before the first sync, though: on an empty replica a review is scheduled
    // as the card's first, and a delete finds nothing and reports success.
    if (
      !replicaIsUsable() ||
      isApiError(error) ||
      options?.fallbackOnTransportError === false
    ) {
      throw error;
    }
    return local();
  }
}

async function assertOfflineMedia(cardId: string) {
  if (!mediaDownloadsEnabled) return;
  const network = await getCachedNetworkState();
  if (network.isConnected !== false && network.isInternetReachable !== false)
    return;
  const card = await getPowerSync().getOptional<LibraryCardMedia>(
    "SELECT front,back,cloze_text,extra,occlusion_data FROM cards WHERE id=?",
    [cardId],
  );
  if (card) await ensureCardMedia(card);
}
async function requireUserId(): Promise<string> {
  const session = await loadStoredSession();
  const userId = session?.user?.id;
  if (!userId) throw new Error("Not signed in");
  return userId;
}

export const offlineData = {
  isOffline: offlineEnabled,

  /** A saved Hint/Explain result; readable offline once synced. Writing one needs the API. */
  async getCardExplanation(
    cardId: string,
    options: { kind: CardExplainKind; clozeOrd?: number | null },
  ): Promise<CardExplainState> {
    return readWithOfflineFallback(
      () => api.getCardExplanation(cardId, options),
      async () => {
        const state = await getLocalCardExplanation(getPowerSync(), cardId, options);
        if (!state) throw new Error("Card not found");
        return state;
      },
    );
  },

  async getStudyQueue(
    deckId: string,
    params?: { limit?: number } & StudyQueueOptions,
  ): Promise<StudyQueueResponse> {
    return readWithOfflineFallback(
      () => api.getStudyQueue(deckId, params),
      async () => {
        const payload = await getLocalStudyQueuePayload(
          getPowerSync(),
          deckId,
          params,
        );
        if (!payload) throw new Error("Deck not found");
        const network = await getCachedNetworkState();
        const offline =
          network.isConnected === false ||
          network.isInternetReachable === false;
        return (mediaDownloadsEnabled && offline
          ? deferUnavailableMedia(payload)
          : payload) as unknown as StudyQueueResponse;
      },
    );
  },

  async submitReview(
    cardId: string,
    body: SubmitReviewBody,
  ): Promise<SubmitReviewResponse> {
    const mutationId = body.client_mutation_id ?? generateUuid();
    const requestBody = {
      ...body,
      client_mutation_id: mutationId,
      answered_at: body.answered_at ?? studyNow().toISOString(),
      raw_answered_at: body.raw_answered_at ?? new Date().toISOString(),
    };
    return writeWithOfflineFallback(
      () => api.submitReview(cardId, requestBody),
      async () => {
        const userId = await requireUserId();
        const grade =
          "grade" in requestBody
            ? requestBody.grade
            : (requestBody.rating as FsrsGrade);
        await assertOfflineMedia(cardId);
        const result = await submitLocalReview(getPowerSync(), {
          userId,
          cardId,
          grade,
          clozeOrd: requestBody.cloze_ord ?? 0,
          mutationId,
          now: new Date(requestBody.answered_at),
          rawNow: new Date(requestBody.raw_answered_at),
          context: requestBody.context,
          examId: requestBody.exam_id,
          responseMs: requestBody.response_ms,
        });
        return result as unknown as SubmitReviewResponse;
      },
    );
  },

  async restoreReview(
    cardId: string,
    body: ReviewRestoreBody = {},
  ): Promise<ReviewRestoreResponse> {
    return writeWithOfflineFallback(
      () => api.restoreReview(cardId, body),
      async () => {
        const userId = await requireUserId();
        const restored = await restoreLocalReviewState(getPowerSync(), {
          userId,
          cardId,
          clozeOrd: body.cloze_ord ?? 0,
          reviewState:
            (body.review_state as CardReviewRow | null | undefined) ?? null,
          logId: typeof body.log_id === "string" ? body.log_id : undefined,
          logAction: body.log_action ?? "delete_latest",
          log: body.log as Record<string, unknown> | undefined,
        });
        return restored as ReviewRestoreResponse;
      },
    );
  },

  async suspendCard(cardId: string, suspended: boolean) {
    return writeWithOfflineFallback(
      () => api.suspendCard(cardId, suspended),
      async () => {
        const userId = await requireUserId();
        await suspendLocalCard(getPowerSync(), { userId, cardId, suspended });
        return { ok: true };
      },
    );
  },

  async listDecks(): Promise<StudyDecksResponse> {
    return readWithOfflineFallback(
      () => api.listDecks(),
      async () => ({ decks: await getLocalStudyDeckOptions(getPowerSync()) }),
    );
  },

  /** Each deck's standing at the end of a session, for the finish page. */
  async getStudyFinish(): Promise<StudyFinishResponse> {
    return readWithOfflineFallback(
      () =>
        api.getStudyFinish().catch((error: unknown) => {
          // A server older than this build has no finish route; the replica has the same numbers.
          if (isApiError(error) && (error as { status: number }).status === 404) {
            return getLocalStudyFinish(getPowerSync());
          }
          throw error;
        }),
      () => getLocalStudyFinish(getPowerSync()),
    );
  },

  async getDashboardStats(): Promise<DashboardStats> {
    return readWithOfflineFallback(
      () => api.getDashboardStats(),
      async () =>
        (await getLocalDashboardStats(
          getPowerSync(),
        )) as unknown as DashboardStats,
    );
  },

  async getReviewHeatmap(year?: number): Promise<ReviewHeatmapData> {
    return readWithOfflineFallback(
      () => api.getReviewHeatmap(year),
      () => getLocalReviewHeatmap(getPowerSync(), year),
    );
  },

  /** Every exam with where it stands. Read-only offline. */
  async listExams(): Promise<ExamListResponse> {
    return readWithOfflineFallback(
      () => api.listExams(),
      () => getLocalExamList(getPowerSync()),
    );
  },

  /** One exam with its plan and per-deck standing. Read-only offline. */
  async getExam(examId: string): Promise<ExamDetailDto> {
    return readWithOfflineFallback(
      () => api.getExam(examId),
      async () => {
        const detail = await getLocalExamDetail(getPowerSync(), examId);
        if (!detail) throw new Error("Exam not found");
        return detail;
      },
    );
  },

  /**
   * The next cards of an exam session. They are ordinary cards: grade them
   * with `submitReview` and `context: "exam"`.
   */
  async getExamQueue(
    examId: string,
    params?: { limit?: number },
  ): Promise<ExamQueueResponse & { offline_media_deferred?: number }> {
    return readWithOfflineFallback(
      () => api.getExamQueue(examId, params),
      async () => {
        const payload = await getLocalExamQueue(getPowerSync(), examId, params);
        if (!payload) throw new Error("Exam not found");
        const network = await getCachedNetworkState();
        const offline =
          network.isConnected === false ||
          network.isInternetReachable === false;
        return mediaDownloadsEnabled && offline
          ? deferUnavailableMedia(payload)
          : payload;
      },
    );
  },

  async browseCards(params?: {
    deck_id?: string;
    tag?: string;
    q?: string;
    limit?: number;
    offset?: number;
    filters?: boolean;
    sort?: CardSort;
    state?: "active" | "suspended";
  }): Promise<BrowseCardsResponse> {
    return readWithOfflineFallback(
      () => api.browseCards(params),
      async () =>
        (await browseLocalCards(
          getPowerSync(),
          params,
        )) as unknown as BrowseCardsResponse,
    );
  },

  async browseBatch(body: {
    action: "suspend" | "unsuspend" | "delete";
    card_ids: string[];
  }): Promise<{ ok: boolean }> {
    // The route takes up to 500 cards a request, so a big selection goes in parts.
    const remote = async () => {
      for (let start = 0; start < body.card_ids.length; start += BULK_REQUEST_SIZE) {
        await api.browseBatch({
          ...body,
          card_ids: body.card_ids.slice(start, start + BULK_REQUEST_SIZE),
        });
      }
      return { ok: true };
    };
    const local = async () => {
      const userId = await requireUserId();
      await batchLocalCardAction(getPowerSync(), {
        userId,
        action: body.action,
        cardIds: body.card_ids,
      });
      return { ok: true };
    };
    // Locally, every card is its own write and its own upload: a few hundred
    // cards take minutes to reach the server and other devices. Online, with
    // nothing queued ahead of it, a big selection goes straight to the server
    // and the replica catches up from sync; a small one stays instant.
    if (body.card_ids.length > LOCAL_BULK_MAX && (await canSendBulkToServer())) {
      try {
        const result = await remote();
        markPowerSyncServerWrite();
        return result;
      } catch (error) {
        // Some parts may have gone through; the local path repeats them harmlessly.
        if (isApiError(error) || !replicaIsUsable()) throw error;
        return local();
      }
    }
    return writeWithOfflineFallback(remote, local);
  },

  async listProjects(): Promise<Project[]> {
    return readWithOfflineFallback(
      () => api.listProjects(),
      async () =>
        (await listLocalProjects(getPowerSync())) as unknown as Project[],
    );
  },

  async getCard(cardId: string): Promise<BrowseCardRow> {
    return readWithOfflineFallback(
      () => api.getCard(cardId),
      async () => {
        const card = await getLocalBrowseCard(getPowerSync(), cardId);
        if (!card) throw new Error("Card not found");
        return card as unknown as BrowseCardRow;
      },
    );
  },

  /** Ids of the cards a generation run produced, for "New" badges. */
  async listJobCardIds(jobId: string): Promise<string[]> {
    return readWithOfflineFallback(
      async () => (await api.listCards(jobId)).map((card) => card.id),
      async () =>
        (
          await getPowerSync().getAll<{ id: string }>(
            "SELECT id FROM cards WHERE job_id = ?",
            [jobId],
          )
        ).map((row) => row.id),
    );
  },

  async updateCard(cardId: string, body: CardUpdateBody): Promise<DraftCard> {
    return writeWithOfflineFallback(
      () => api.updateCard(cardId, body),
      async () => {
        await updateLocalCard(getPowerSync(), cardId, body);
        const card = await getLocalBrowseCard(getPowerSync(), cardId);
        if (!card) throw new Error("Card not found");
        return card as unknown as DraftCard;
      },
    );
  },

  async deleteCard(cardId: string): Promise<void> {
    return writeWithOfflineFallback(
      () => api.deleteCard(cardId),
      () => deleteLocalCard(getPowerSync(), cardId),
    );
  },

  async createCard(body: CreateCardBody): Promise<DraftCard> {
    return writeWithOfflineFallback(
      () => api.createCard(body),
      async () => {
        const { project_id: projectId, append, ...fields } = body;
        const created = await createLocalCard(getPowerSync(), {
          userId: await requireUserId(),
          projectId,
          append,
          ...fields,
        });
        const card = await getLocalBrowseCard(getPowerSync(), created.id);
        return (card ?? { id: created.id }) as unknown as DraftCard;
      },
      { fallbackOnTransportError: false },
    );
  },
};
