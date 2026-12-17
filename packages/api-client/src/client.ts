import {
  studyNow,
  studyQueueQuery,
  type FeatureIdea,
  type FeedbackContext,
  type FeedbackItem,
  type FeedbackKind,
  type FeedbackSurface,
  type ImageOcclusionData,
} from "@deephaus/shared";
import type {
  AdvancedStats,
  AgentReplyFeedbackBody,
  CreateRecentDeck,
  AnkiExportDownloadResponse,
  AnkiExportJobResponse,
  CardSpeechRequest,
  CardSpeechResponse,
  AnkiImportJobResponse,
  AnkiImportResponse,
  EnqueueAnkiExportResponse,
  QuizletExportResponse,
  BillingStatus,
  BrowseBatchRequest,
  NewCardMoveRequest,
  RestoreCardOrderRequest,
  BrowseBatchResponse,
  BrowseCardsResponse,
  CardUpdateBody,
  CreateCardBody,
  CommunityDeckDetail,
  CommunityDeckRatingResponse,
  CardShareState,
  CommunityDeckRow,
  DeckShareState,
  FlagReason,
  InboxEntry,
  SharedAiCheck,
  SharedPendingEdit,
  SharedSuggestion,
  SuggestionKind,
  SuggestionStatus,
  CreateExamBody,
  ExamAction,
  ExamDetailDto,
  ExamInsightDto,
  ExamListResponse,
  ExamQueueResponse,
  ExamSelectorOptions,
  PreviewExamBody,
  UpdateExamBody,
  GlobalSearchResponse,
  LeaderboardCategory,
  LeaderboardData,
  LeaderboardPeriod,
  TopicSuggestionsResponse,
  DashboardStats,
  DeckForecast,
  DeckOverview,
  DeckStats,
  DeckSummary,
  SourceDocument,
  SourceFileLink,
  AutoDetectOcclusionResponse,
  ApplyExplainSuggestionResponse,
  CardExplainKind,
  CardExplainState,
  FsrsOptimizeResponse,
  FsrsSettingsResponse,
  GenerationStyleResponse,
  UpdateFsrsSettingsBody,
  GenerateTextResponse,
  ReviewHeatmapData,
  ReviewRestoreBody,
  ReviewRestoreResponse,
  PrepareAnkiImportResponse,
  QuizletImportResponse,
  StartGenerationResponse,
  SourceExtractionJobResponse,
  StudyDecksResponse,
  StudyQueueResponse,
  SubmitReviewBody,
  SubmitReviewResponse,
  SubscribeDeckResponse,
  UpdateDeckBody,
  UpdateProfileBody,
  UniversityVerificationResponse,
  UniversityVerificationSendResponse,
  UniversityVerificationState,
  UserProfile,
  BrowseCardRow,
} from "./types.js";
import type {
  DraftCard,
  GenerationJob,
  GenerationPreferences,
  GenerationPreferencesPatch,
  GenerationSettings,
  NewCardMoveResult,
  Project,
  Source,
  StudyFinishResponse,
  StudyQueueOptions,
} from "@deephaus/shared";
import { apiRequest, apiRequestBlob, type RequestContext } from "./request.js";
import type { DeepHausClientOptions } from "./options.js";

function ctx(options: DeepHausClientOptions): RequestContext {
  return { options };
}

function mutationUuid(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto?.getRandomValues(new Uint8Array(16));
  if (!bytes) throw new Error("Secure random UUID generation is unavailable");
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createDeepHausClient(options: DeepHausClientOptions) {
  const c = ctx(options);

  return {
    listDecks: () => apiRequest<StudyDecksResponse>(c, "/api/study/decks"),
    listStudyDecks: () => apiRequest<StudyDecksResponse>(c, "/api/study/decks"),
    getDeckOverview: (deckId: string) =>
      apiRequest<DeckOverview>(c, `/api/decks/${deckId}/overview`),
    getDeckStats: (deckId: string) =>
      apiRequest<DeckStats>(c, `/api/decks/${deckId}/stats`),
    /** Short-lived signed URL for a source's uploaded file (PDF, Office, video). */
    getSourceFile: (sourceId: string, opts: { variant?: "original" | "preview" } = {}) =>
      apiRequest<SourceFileLink>(
        c,
        `/api/sources/${sourceId}/file${opts.variant === "preview" ? "?variant=preview" : ""}`,
      ),
    /** A source's extracted document as a ProseMirror doc (text, websites, transcripts). */
    getSourceDocument: (sourceId: string) =>
      apiRequest<SourceDocument>(c, `/api/sources/${sourceId}/document`),
    getDeckSummary: (deckId: string) =>
      apiRequest<DeckSummary>(c, `/api/decks/${deckId}/summary`),
    /** Reviews the deck is expected to ask for each day, from the FSRS simulator. */
    getDeckForecast: (
      deckId: string,
      opts: { days: number; newPerDay?: number; retention?: number },
    ) => {
      const params = new URLSearchParams({ days: String(opts.days) });
      if (opts.newPerDay != null) params.set("newPerDay", String(Math.max(0, opts.newPerDay)));
      if (opts.retention != null) {
        params.set("retention", String(Math.min(0.99, Math.max(0.7, opts.retention))));
      }
      return apiRequest<DeckForecast>(c, `/api/decks/${deckId}/simulate?${params}`);
    },
    getDeck: (deckId: string) =>
      apiRequest<Project>(c, `/api/projects/${deckId}`),
    updateDeck: (deckId: string, body: UpdateDeckBody) =>
      apiRequest<Project>(c, `/api/projects/${deckId}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    deleteDeck: (deckId: string) =>
      apiRequest<void>(c, `/api/projects/${deckId}`, { method: "DELETE" }),
    duplicateDeck: (deckId: string) =>
      apiRequest<Project>(c, `/api/projects/${deckId}/duplicate`, {
        method: "POST",
      }),
    listProjects: () => apiRequest<Project[]>(c, "/api/projects"),
    createProject: (body: {
      name: string;
      deck_name: string;
      settings?: GenerationSettings;
    }) =>
      apiRequest<Project>(c, "/api/projects", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    getProject: (id: string) => apiRequest<Project>(c, `/api/projects/${id}`),
    deleteProject: (id: string) =>
      apiRequest<void>(c, `/api/projects/${id}`, { method: "DELETE" }),
    duplicateProject: (id: string) =>
      apiRequest<Project>(c, `/api/projects/${id}/duplicate`, {
        method: "POST",
      }),
    /** The Create conversation saved for a deck (shared with the web app), or null. */
    getDeckConversation: (id: string) =>
      apiRequest<{ conversation: unknown | null }>(c, `/api/projects/${id}/conversation`),
    /** Replace a deck's saved Create conversation. */
    saveDeckConversation: (id: string, conversation: unknown) =>
      apiRequest<void>(c, `/api/projects/${id}/conversation`, {
        method: "PUT",
        body: JSON.stringify({ conversation }),
      }),
    /** Decks worked on in Create, the one last asked for something or edited first. */
    getCreateRecents: () =>
      apiRequest<{ decks: CreateRecentDeck[] }>(c, "/api/create/recents"),
    /** A deck's place in Recents: worked on just now, pinned or unpinned. */
    updateDeckRecent: (id: string, change: { edited: true } | { pinned: boolean }) =>
      apiRequest<void>(c, `/api/projects/${id}/recent`, {
        method: "PATCH",
        body: JSON.stringify(change),
      }),
    /** Thumbs up or down on a Create assistant reply; rating null clears it. */
    rateAgentReply: (deckId: string, body: AgentReplyFeedbackBody) =>
      apiRequest<{ ok?: boolean }>(c, `/api/projects/${deckId}/agent/feedback`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    listCards: (jobId: string) =>
      apiRequest<DraftCard[]>(
        c,
        `/api/cards?job_id=${encodeURIComponent(jobId)}`,
      ),
    /** Just the ids of a run's cards: a whole book's run is thousands of them. */
    listCardIds: (jobId: string) =>
      apiRequest<Array<{ id: string }>>(
        c,
        `/api/cards?job_id=${encodeURIComponent(jobId)}&fields=id`,
      ),
    createCard: (body: CreateCardBody) =>
      apiRequest<DraftCard>(c, "/api/cards", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    getCard: (id: string) => apiRequest<BrowseCardRow>(c, `/api/cards/${id}`),
    updateCard: (id: string, body: CardUpdateBody) =>
      apiRequest<DraftCard>(c, `/api/cards/${id}`, {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    deleteCard: (id: string) =>
      apiRequest<void>(c, `/api/cards/${id}`, { method: "DELETE" }),
    suspendCard: (id: string, suspended: boolean) =>
      apiRequest<{ ok: boolean }>(c, `/api/cards/${id}/suspend`, {
        method: "PATCH",
        body: JSON.stringify({ suspended }),
      }),
    /** The saved Hint/Explain result for a card, free. */
    getCardExplanation: (
      id: string,
      options: { kind: CardExplainKind; clozeOrd?: number | null },
    ) =>
      apiRequest<CardExplainState>(
        c,
        `/api/cards/${id}/explain?kind=${options.kind}${options.clozeOrd ? `&cloze_ord=${options.clozeOrd}` : ""}`,
      ),
    /**
     * Returns the saved result, or writes one for 1 credit. Pass one
     * idempotency key per tap so a retried request is never charged twice.
     */
    explainCard: (
      id: string,
      options: { kind: CardExplainKind; clozeOrd?: number | null; rewrite?: boolean },
      idempotencyKey: string,
    ) =>
      apiRequest<CardExplainState>(c, `/api/cards/${id}/explain`, {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({
          kind: options.kind,
          cloze_ord: options.clozeOrd ?? null,
          rewrite: options.rewrite ?? false,
        }),
      }),
    /** A follow-up question about the card, 1 credit. */
    askAboutCard: (id: string, message: string, idempotencyKey: string) =>
      apiRequest<CardExplainState>(c, `/api/cards/${id}/explain/ask`, {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({ message }),
      }),
    /** Applies a suggested fix or adds a suggested card, free. */
    applyExplainSuggestion: (
      id: string,
      target: { from: "explanation" } | { message_index: number },
    ) =>
      apiRequest<ApplyExplainSuggestionResponse>(c, `/api/cards/${id}/explain/apply`, {
        method: "POST",
        body: JSON.stringify(target),
      }),
    /** Detect labels on a card's picture. `draft` supplies unsaved image and mode. */
    autoDetectOcclusion: (id: string, draft?: { occlusion_data: ImageOcclusionData }) =>
      apiRequest<AutoDetectOcclusionResponse>(
        c,
        `/api/cards/${id}/occlusion/auto-detect`,
        {
          method: "POST",
          ...(draft ? { body: JSON.stringify(draft) } : {}),
        },
      ),
    getStudyQueue: (
      deckId: string,
      params?: { limit?: number } & StudyQueueOptions,
    ) => {
      const search = new URLSearchParams(studyQueueQuery(params ?? {}));
      if (params?.limit != null) search.set("limit", String(params.limit));
      const qs = search.toString();
      return apiRequest<StudyQueueResponse>(
        c,
        `/api/decks/${deckId}/review${qs ? `?${qs}` : ""}`,
      );
    },
    submitReview: (cardId: string, body: SubmitReviewBody) =>
      apiRequest<SubmitReviewResponse>(c, `/api/cards/${cardId}/review`, {
        method: "POST",
        body: JSON.stringify({
          ...body,
          client_mutation_id: body.client_mutation_id ?? mutationUuid(),
          answered_at: body.answered_at ?? studyNow().toISOString(),
          raw_answered_at: body.raw_answered_at ?? new Date().toISOString(),
        }),
      }),
    restoreReview: (cardId: string, body: ReviewRestoreBody = {}) =>
      apiRequest<ReviewRestoreResponse>(
        c,
        `/api/cards/${cardId}/review/restore`,
        {
          method: "POST",
          body: JSON.stringify(body),
        },
      ),
    generateFromText: (
      projectId: string,
      text: string,
      settings?: Partial<GenerationSettings>,
    ) =>
      apiRequest<GenerateTextResponse>(c, "/api/generate/text", {
        method: "POST",
        body: JSON.stringify({ project_id: projectId, text, settings }),
      }),
    addTextSource: (projectId: string, text: string) =>
      apiRequest<Source>(c, "/api/sources/text", {
        method: "POST",
        body: JSON.stringify({ project_id: projectId, text }),
      }),
    uploadPdfSource: (
      projectId: string,
      file: Blob | File,
      filename = "upload.pdf",
    ) => {
      const form = new FormData();
      form.append("project_id", projectId);
      form.append("file", file, filename);
      return apiRequest<Source>(c, "/api/sources/pdf", {
        method: "POST",
        body: form,
      });
    },
    uploadFileSource: (
      projectId: string,
      file: Blob | File,
      filename: string,
    ) => {
      const form = new FormData();
      form.append("project_id", projectId);
      form.append("file", file, filename);
      return apiRequest<Source>(c, "/api/sources/file", {
        method: "POST",
        body: form,
      });
    },
    uploadAndGenerateFileSource: (
      projectId: string,
      file: Blob | File,
      filename: string,
      settings?: Partial<GenerationSettings>,
    ) => {
      const form = new FormData();
      form.append("project_id", projectId);
      form.append("file", file, filename);
      form.append("generate", "true");
      if (settings) form.append("settings", JSON.stringify(settings));
      return apiRequest<Source & StartGenerationResponse>(
        c,
        "/api/sources/file",
        {
          method: "POST",
          body: form,
        },
      );
    },
    uploadAndGeneratePdfSource: (
      projectId: string,
      file: Blob | File,
      filename = "upload.pdf",
      settings?: Partial<GenerationSettings>,
    ) => {
      const form = new FormData();
      form.append("project_id", projectId);
      form.append("file", file, filename);
      form.append("generate", "true");
      if (settings) form.append("settings", JSON.stringify(settings));
      return apiRequest<Source & StartGenerationResponse>(
        c,
        "/api/sources/pdf",
        {
          method: "POST",
          body: form,
        },
      );
    },
    addYoutubeSource: (
      projectId: string,
      url: string,
      settings?: Partial<GenerationSettings>,
    ) =>
      apiRequest<Source & StartGenerationResponse>(c, "/api/sources/youtube", {
        method: "POST",
        body: JSON.stringify({
          project_id: projectId,
          url,
          generate: true,
          settings,
        }),
      }),
    addWebsiteSource: (
      projectId: string,
      url: string,
      settings?: Partial<GenerationSettings>,
    ) =>
      apiRequest<Source & StartGenerationResponse>(c, "/api/sources/website", {
        method: "POST",
        body: JSON.stringify({
          project_id: projectId,
          url,
          generate: true,
          settings,
        }),
      }),
    generateFromTopic: (
      projectId: string,
      topic: string,
      settings?: Partial<GenerationSettings>,
    ) =>
      apiRequest<GenerateTextResponse>(c, "/api/generate/topic", {
        method: "POST",
        body: JSON.stringify({ project_id: projectId, topic, settings }),
      }),
    getTopicSuggestions: () =>
      apiRequest<TopicSuggestionsResponse>(
        c,
        "/api/generate/topic/suggestions",
      ),
    startGeneration: (
      sourceId: string,
      settings?: Partial<GenerationSettings>,
      options: { chunkIndices?: number[] } = {},
    ) =>
      apiRequest<StartGenerationResponse>(c, "/api/generate", {
        method: "POST",
        body: JSON.stringify({
          source_id: sourceId,
          settings,
          ...(options.chunkIndices?.length ? { chunk_indices: options.chunkIndices } : {}),
        }),
      }),
    /**
     * Carry on a run that ended with sections unwritten (stopped, at the usage
     * limit, cut off), over just those sections.
     */
    continueGeneration: (jobId: string) =>
      apiRequest<StartGenerationResponse>(c, "/api/generate", {
        method: "POST",
        body: JSON.stringify({ continue_job_id: jobId }),
      }),
    /** Stop a generation run; cards it already saved stay. */
    cancelJob: (jobId: string) =>
      apiRequest<{ card_count?: number; nothing_left?: boolean }>(c, `/api/jobs/${jobId}/cancel`, {
        method: "POST",
      }),
    getJob: (jobId: string) =>
      apiRequest<GenerationJob>(c, `/api/jobs/${jobId}`),
    getSourceExtractionJob: (jobId: string) =>
      apiRequest<SourceExtractionJobResponse>(
        c,
        `/api/source-extractions/${jobId}`,
      ),
    importAnki: (
      file: Blob | File,
      filename = "deck.apkg",
      opts: { deckName?: string; scheduling?: boolean } = {},
    ) => {
      const form = new FormData();
      form.append("file", file, filename);
      if (opts.deckName?.trim()) form.append("deck_name", opts.deckName.trim());
      if (opts.scheduling === false) form.append("scheduling", "false");
      return apiRequest<AnkiImportResponse>(c, "/api/import/anki", {
        method: "POST",
        body: form,
      });
    },
    prepareAnkiImport: (filename: string) =>
      apiRequest<PrepareAnkiImportResponse>(c, "/api/import/anki/prepare", {
        method: "POST",
        body: JSON.stringify({ filename }),
      }),
    enqueueAnkiImport: (body: {
      storage_path: string;
      filename: string;
      file_size: number;
      deck_name?: string;
      scheduling?: boolean;
    }) =>
      apiRequest<{ jobId: string; inline: boolean }>(
        c,
        "/api/import/anki/enqueue",
        {
          method: "POST",
          body: JSON.stringify(body),
        },
      ),
    getAnkiImportJob: (jobId: string) =>
      apiRequest<AnkiImportJobResponse>(c, `/api/import/anki/jobs/${jobId}`),
    enqueueStoredPdfSource: (body: {
      project_id: string;
      storage_path: string;
      filename: string;
      file_size: number;
      mime_type?: string;
      generate?: boolean;
      settings?: Partial<GenerationSettings>;
    }) =>
      apiRequest<{
        source: Source;
        extraction_job: SourceExtractionJobResponse;
      }>(c, "/api/sources/file/enqueue", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    generateFromStoredFile: (body: {
      project_id: string;
      storage_path: string;
      filename: string;
      mime_type?: string;
      generate?: boolean;
      settings?: Partial<GenerationSettings>;
    }) =>
      apiRequest<Source & StartGenerationResponse>(
        c,
        "/api/sources/file/from-storage",
        {
          method: "POST",
          body: JSON.stringify(body),
        },
      ),
    importQuizlet: (
      content: string,
      deckName?: string,
      options?: { skipIncompleteRows?: boolean },
    ) =>
      apiRequest<QuizletImportResponse>(c, "/api/import/quizlet", {
        method: "POST",
        body: JSON.stringify({
          content,
          deck_name: deckName?.trim() || undefined,
          skip_incomplete_rows: options?.skipIncompleteRows || undefined,
        }),
      }),
    exportDeck: (projectId: string, jobId?: string) =>
      apiRequestBlob(c, "/api/export", {
        method: "POST",
        body: JSON.stringify(
          jobId
            ? { project_id: projectId, job_id: jobId }
            : { project_id: projectId },
        ),
      }),
    enqueueAnkiExport: (body: {
      project_id: string;
      job_id?: string;
      include_progress?: boolean;
    }) =>
      apiRequest<EnqueueAnkiExportResponse>(c, "/api/export/enqueue", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    getAnkiExportJob: (jobId: string) =>
      apiRequest<AnkiExportJobResponse>(c, `/api/export/jobs/${jobId}`),
    getAnkiExportDownload: (jobId: string) =>
      apiRequest<AnkiExportDownloadResponse>(c, `/api/export/jobs/${jobId}/download`),
    getQuizletExport: (projectId: string) =>
      apiRequest<QuizletExportResponse>(
        c,
        `/api/export/quizlet?project_id=${encodeURIComponent(projectId)}`,
      ),
    browseCards: (params?: {
      deck_id?: string;
      tag?: string;
      q?: string;
      limit?: number;
      offset?: number;
      filters?: boolean;
      /** A CardSort from @deephaus/shared; the server ignores anything else. */
      sort?: string;
      state?: "active" | "suspended";
    }) => {
      const search = new URLSearchParams();
      if (params?.deck_id) search.set("deck_id", params.deck_id);
      if (params?.tag) search.set("tag", params.tag);
      if (params?.q) search.set("q", params.q);
      if (params?.limit != null) search.set("limit", String(params.limit));
      if (params?.offset != null) search.set("offset", String(params.offset));
      if (params?.filters) search.set("filters", "1");
      if (params?.sort && params.sort !== "deck") search.set("sort", params.sort);
      if (params?.state) search.set("state", params.state);
      const qs = search.toString();
      return apiRequest<BrowseCardsResponse>(
        c,
        `/api/browse/cards${qs ? `?${qs}` : ""}`,
      );
    },
    browseBatch: (body: BrowseBatchRequest) =>
      apiRequest<BrowseBatchResponse>(c, "/api/browse/batch", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    moveNewCards: (body: NewCardMoveRequest) =>
      apiRequest<NewCardMoveResult>(c, "/api/browse/batch", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    restoreCardOrder: (body: RestoreCardOrderRequest) =>
      apiRequest<{ restored: number }>(c, "/api/browse/batch", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    generateCardSpeech: (cardId: string, body: CardSpeechRequest) =>
      apiRequest<CardSpeechResponse>(c, `/api/cards/${cardId}/speech`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    /** Speech to text for the composer; the recording isn't stored. */
    transcribeVoicePrompt: (file: Blob | File, filename: string) => {
      const form = new FormData();
      form.append("file", file, filename);
      return apiRequest<{ text: string }>(c, "/api/voice/transcribe", {
        method: "POST",
        body: form,
      });
    },
    uploadCardMedia: (cardId: string, file: Blob | File, filename: string) => {
      const form = new FormData();
      form.append("file", file, filename);
      return apiRequest<{ url: string }>(c, `/api/cards/${cardId}/media`, {
        method: "POST",
        body: form,
      });
    },
    listCommunityDecks: async (q?: string) => {
      const search = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : "";
      const decks = await apiRequest<CommunityDeckRow[]>(
        c,
        `/api/community/decks${search}`,
      );
      return { decks: Array.isArray(decks) ? decks : [] };
    },
    /** A published deck with a page of its cards; `page` reads further into the deck. */
    getCommunityDeck: (publicationId: string, page?: { offset?: number; limit?: number }) => {
      const search = new URLSearchParams();
      if (page?.offset) search.set("offset", String(page.offset));
      if (page?.limit) search.set("limit", String(page.limit));
      const qs = search.toString();
      return apiRequest<CommunityDeckDetail>(
        c,
        `/api/community/decks/${publicationId}${qs ? `?${qs}` : ""}`,
      );
    },
    subscribeCommunityDeck: (
      publicationId: string,
      syncMode: "follow" | "fork" = "fork",
    ) =>
      apiRequest<SubscribeDeckResponse>(
        c,
        `/api/community/decks/${publicationId}/subscribe`,
        {
          method: "POST",
          body: JSON.stringify({ sync_mode: syncMode }),
        },
      ),
    /** Stop following the author's updates; the deck stays as a personal copy. */
    stopFollowingCommunityDeck: (publicationId: string) =>
      apiRequest<{ localProjectId: string; syncMode: "fork" }>(
        c,
        `/api/community/decks/${publicationId}/subscribe`,
        {
          method: "PATCH",
          body: JSON.stringify({ sync_mode: "fork" }),
        },
      ),
    unsubscribeCommunityDeck: (publicationId: string) =>
      apiRequest<{ ok: boolean }>(
        c,
        `/api/community/decks/${publicationId}/subscribe`,
        {
          method: "DELETE",
        },
      ),
    rateCommunityDeck: (publicationId: string, stars: number) =>
      apiRequest<CommunityDeckRatingResponse>(
        c,
        `/api/community/decks/${publicationId}/rating`,
        {
          method: "PUT",
          body: JSON.stringify({ stars }),
        },
      ),
    clearCommunityDeckRating: (publicationId: string) =>
      apiRequest<CommunityDeckRatingResponse>(
        c,
        `/api/community/decks/${publicationId}/rating`,
        {
          method: "DELETE",
        },
      ),
    /** What the user has sent the team, with its replies. */
    listFeedback: () => apiRequest<{ items: FeedbackItem[] }>(c, "/api/feedback"),
    /** `id` is made by the app and kept across retries, so a report is never filed twice. */
    sendFeedback: (report: {
      id: string;
      kind: FeedbackKind;
      message: string;
      surface: FeedbackSurface;
      context: FeedbackContext;
      screenshots: Array<{ blob: Blob; filename: string }>;
    }) => {
      const form = new FormData();
      form.append("id", report.id);
      form.append("kind", report.kind);
      form.append("message", report.message);
      form.append("surface", report.surface);
      form.append("context", JSON.stringify(report.context));
      for (const shot of report.screenshots) form.append("screenshots", shot.blob, shot.filename);
      return apiRequest<{ id: string }>(c, "/api/feedback", { method: "POST", body: form });
    },
    /** Feature requests the team made public. */
    listIdeas: () => apiRequest<{ ideas: FeatureIdea[] }>(c, "/api/feedback/ideas"),
    setIdeaVote: (ideaId: string, voted: boolean) =>
      apiRequest<{ voted: boolean }>(c, `/api/feedback/ideas/${ideaId}/vote`, { method: voted ? "PUT" : "DELETE" }),
    /** Unread inbox items, for the bell. */
    getUnreadCount: () => apiRequest<{ unread: number }>(c, "/api/notifications?count=1"),
    listInbox: () => apiRequest<{ unread: number; items: InboxEntry[] }>(c, "/api/notifications"),
    markInboxRead: (ids: string[] | "all") =>
      apiRequest<{ ok: true }>(c, "/api/notifications/read", {
        method: "POST",
        body: JSON.stringify(ids === "all" ? { all: true } : { ids }),
      }),
    /** The shared deck behind one of the user's decks, and how many edits are only in their copy. */
    getDeckShare: (deckId: string) => apiRequest<DeckShareState>(c, `/api/shared/by-deck/${deckId}`),
    /** The shared deck behind one of the user's cards. */
    getCardShare: (cardId: string) => apiRequest<CardShareState>(c, `/api/shared/card/${cardId}`),
    /** Flag one of the user's cards as a problem in its shared deck. */
    flagCard: (cardId: string, reason: FlagReason, note: string | null) =>
      apiRequest<{ openFlags: number }>(c, `/api/shared/card/${cardId}`, {
        method: "POST",
        body: JSON.stringify({ reason, note }),
      }),
    getPendingEdits: (publicationId: string) =>
      apiRequest<{ edits: SharedPendingEdit[] }>(c, `/api/shared/${publicationId}/pending`),
    /** Suggest edits from the user's copy, or, for a maintainer, publish them. */
    sendSuggestion: (
      publicationId: string,
      body: {
        items: Array<{ op: "edit" | "add" | "remove"; source_card_id?: string; local_card_id?: string; kind?: SuggestionKind; reason?: string | null }>;
        note?: string | null;
        publish?: boolean;
      },
    ) =>
      apiRequest<{ suggestionId: string; status: SuggestionStatus; changeId: string | null }>(
        c,
        `/api/shared/${publicationId}/suggestions`,
        { method: "POST", body: JSON.stringify(body) },
      ),
    listSuggestions: (publicationId: string, status: "open" | "returned" | "closed" | "all" = "open", mine = false) =>
      apiRequest<{ suggestions: SharedSuggestion[] }>(
        c,
        `/api/shared/${publicationId}/suggestions?status=${status}${mine ? "&mine=1" : ""}`,
      ),
    actOnSuggestion: (
      publicationId: string,
      suggestionId: string,
      body: { action: "accept" | "reject" | "request_changes" | "withdraw" | "resubmit"; note?: string | null },
    ) =>
      apiRequest<{ ok: true }>(c, `/api/shared/${publicationId}/suggestions/${suggestionId}`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    /** Check a suggestion with AI: one credit from the maintainer, free once checked. */
    checkSuggestionWithAi: (publicationId: string, suggestionId: string) =>
      apiRequest<{ check: SharedAiCheck; cached: boolean }>(
        c,
        `/api/shared/${publicationId}/suggestions/${suggestionId}/check`,
        { method: "POST" },
      ),
    answerDeckInvitation: (publicationId: string, accept: boolean) =>
      apiRequest<{ ok: true }>(c, `/api/shared/${publicationId}/members`, {
        method: "PATCH",
        body: JSON.stringify({ accept }),
      }),
    getPublication: (projectId: string) =>
      apiRequest<CommunityDeckRow | null>(
        c,
        `/api/community/publish?project_id=${encodeURIComponent(projectId)}`,
      ),
    publishDeck: (body: {
      project_id: string;
      title?: string;
      description?: string | null;
    }) =>
      apiRequest<CommunityDeckRow>(c, "/api/community/publish", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    unpublishDeck: (projectId: string) =>
      apiRequest<{ ok: boolean }>(
        c,
        `/api/community/publish?project_id=${encodeURIComponent(projectId)}`,
        { method: "DELETE" },
      ),
    getDashboardStats: () =>
      apiRequest<DashboardStats>(c, "/api/stats/dashboard"),
    /** Each deck's standing at the end of a session, for the finish page. */
    getStudyFinish: () => apiRequest<StudyFinishResponse>(c, "/api/study/finish"),
    getReviewHeatmap: (year?: number) => {
      const qs = year != null ? `?year=${year}` : "";
      return apiRequest<ReviewHeatmapData>(c, `/api/stats/heatmap${qs}`);
    },
    getProfile: () => apiRequest<UserProfile>(c, "/api/profile"),
    updateProfile: (body: UpdateProfileBody) =>
      apiRequest<UserProfile>(c, "/api/profile", {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    getUniversityVerification: () =>
      apiRequest<UniversityVerificationState>(c, "/api/profile/university-email"),
    sendUniversityVerification: (email: string) =>
      apiRequest<UniversityVerificationSendResponse>(
        c,
        "/api/profile/university-email/send",
        { method: "POST", body: JSON.stringify({ email }) },
      ),
    verifyUniversityEmail: (email: string, code: string) =>
      apiRequest<UniversityVerificationResponse>(
        c,
        "/api/profile/university-email/verify",
        {
          method: "POST",
          body: JSON.stringify({ email, code }),
        },
      ),
    getAdvancedStats: (deckId?: string | null) => {
      const deck = deckId ?? "all";
      return apiRequest<AdvancedStats>(
        c,
        `/api/stats/advanced?deck=${encodeURIComponent(deck)}`,
      );
    },
    optimizeFsrs: () =>
      apiRequest<FsrsOptimizeResponse>(c, "/api/fsrs/optimize", {
        method: "POST",
      }),
    getFsrsSettings: () =>
      apiRequest<FsrsSettingsResponse>(c, "/api/fsrs/settings"),
    updateFsrsSettings: (body: UpdateFsrsSettingsBody) =>
      apiRequest<FsrsSettingsResponse>(c, "/api/fsrs/settings", {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    /** Adaptive generation: the switch and what generation has learned about the person's cards. */
    getGenerationStyle: () =>
      apiRequest<GenerationStyleResponse>(c, "/api/generation-style"),
    updateGenerationStyle: (body: { enabled: boolean }) =>
      apiRequest<GenerationStyleResponse>(c, "/api/generation-style", {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    /** The learner's exam, region and new-deck options, shared by every device. */
    getGenerationPreferences: () =>
      apiRequest<GenerationPreferences>(c, "/api/generation-preferences"),
    updateGenerationPreferences: (body: GenerationPreferencesPatch) =>
      apiRequest<GenerationPreferences>(c, "/api/generation-preferences", {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    deleteAccount: () =>
      apiRequest<{ ok: boolean }>(c, "/api/account", {
        method: "DELETE",
        body: JSON.stringify({ acknowledge_subscription_cancellation: true }),
      }),
    getBillingStatus: () => apiRequest<BillingStatus>(c, "/api/billing/status"),
    getLeaderboard: (period: LeaderboardPeriod = "week", category?: LeaderboardCategory) =>
      apiRequest<LeaderboardData>(
        c,
        `/api/stats/leaderboard?period=${period}${category ? `&category=${category}` : ""}`,
      ),
    globalSearch: (query: string, limit?: number) => {
      const search = new URLSearchParams({ q: query });
      if (limit != null) search.set("limit", String(limit));
      return apiRequest<GlobalSearchResponse>(
        c,
        `/api/search?${search.toString()}`,
      );
    },
    listExams: () => apiRequest<ExamListResponse>(c, "/api/exams"),
    createExam: (body: CreateExamBody) =>
      apiRequest<ExamDetailDto>(c, "/api/exams", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    /** What an exam would ask for and reach, without saving it. */
    previewExam: (body: PreviewExamBody) =>
      apiRequest<ExamInsightDto>(c, "/api/exams/preview", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    getExamOptions: () => apiRequest<ExamSelectorOptions>(c, "/api/exams/options"),
    getExam: (examId: string) => apiRequest<ExamDetailDto>(c, `/api/exams/${examId}`),
    updateExam: (examId: string, body: UpdateExamBody) =>
      apiRequest<ExamDetailDto>(c, `/api/exams/${examId}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      }),
    runExamAction: (examId: string, action: ExamAction) =>
      apiRequest<ExamDetailDto>(c, `/api/exams/${examId}`, {
        method: "PATCH",
        body: JSON.stringify({ action }),
      }),
    deleteExam: (examId: string) =>
      apiRequest<{ ok: boolean }>(c, `/api/exams/${examId}`, { method: "DELETE" }),
    /** The next cards of an exam session; grade them with `submitReview`. */
    getExamQueue: (examId: string, options?: { limit?: number }) => {
      const qs = options?.limit ? `?limit=${options.limit}` : "";
      return apiRequest<ExamQueueResponse>(c, `/api/exams/${examId}/queue${qs}`);
    },
  };
}

export type DeepHausClient = ReturnType<typeof createDeepHausClient>;
