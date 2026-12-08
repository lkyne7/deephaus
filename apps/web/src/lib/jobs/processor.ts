import {
  CardQuestionIndex,
  MAX_CARDS_PER_JOB,
  cardQuestionKey,
  creditsForCards,
  isTopicSource,
  parseGenerationSettings,
  qualityLevelSchema,
  topicQueryFromSource,
  type GeneratedCard,
  type QualityLevel,
  type SourceType,
} from "@deephaus/shared";
import {
  chunkGenerationPasses,
  createMockCards,
  generateCardsFromChunks,
  generateCardsFromTopic,
  selectForCoverage,
} from "@deephaus/llm";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  releaseAiCredits,
  settleAiCredits,
} from "@/lib/credits/service";
import {
  buildSourceChunks,
  buildGenerationChunks,
  filterChunksByIndices,
} from "@/lib/sources/chunks";
import {
  ensureSourceChunks,
  type PersistedChunk,
} from "@/lib/sources/source-chunks";
import { createServiceClient } from "@/lib/supabase/server";
import { loadGenerationStyle } from "@/lib/generation-style/service";
import type { SourceOcclusionRun } from "@/lib/jobs/source-occlusion";
import { stepClock, stepOutcome, stepWorkMs, type GenerationRunState } from "@/lib/jobs/run-state";

const USE_MOCK_LLM = process.env.DEEPHAUS_USE_MOCK_LLM === "true";

/** Keys for card generation; the run's quality level picks the model. */
function generationConfig() {
  return { apiKey: process.env.OPENAI_API_KEY!, anthropicApiKey: process.env.ANTHROPIC_API_KEY };
}

/** Uniform row shape for generated text cards. */
export type CardRow = {
  job_id: string;
  type: "basic" | "cloze";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  occlusion_data: null;
  /** Cloze list cards whose blanks are revealed one at a time in study. */
  one_by_one: boolean;
  tags: string[];
  sort_order: number;
  source_chunk_id: string | null;
  source_ref: string | null;
  source_quote: string | null;
};

/** Sort-order slots per chunk, so chunks that finish out of order still read in source order. */
const SORT_SLOTS_PER_CHUNK = 256;
/** Existing questions read per run, newest first. */
const MAX_EXISTING_QUESTIONS = 5000;
/** Existing questions shown to the model for one chunk, and how much of each. */
const MAX_AVOID_QUESTIONS_PER_CHUNK = 40;
const MAX_AVOID_QUESTION_CHARS = 160;

export function textCardMixLabel(cardTypes: ("basic" | "cloze")[]): string {
  if (cardTypes.length === 0) return "card";
  return cardTypes
    .map((t) => (t === "cloze" ? "fill-in-the-blank (cloze)" : "front/back (basic)"))
    .join(" or ");
}

/** Lowest sort_order in a deck, or null when the deck has no cards yet. */
export async function deckMinSortOrder(
  supabase: SupabaseClient,
  projectId: string,
  excludeJobId?: string,
): Promise<number | null> {
  let query = supabase
    .from("cards")
    .select("sort_order, generation_jobs!inner(sources!inner(project_id))")
    .eq("generation_jobs.sources.project_id", projectId);
  if (excludeJobId) query = query.neq("job_id", excludeJobId);
  const { data, error } = await query
    .order("sort_order", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (error || !data) return null;
  return data.sort_order;
}

/**
 * Sort order for a card saved as its chunk finishes: the whole run lands before
 * the deck's existing cards, in source order, whichever chunk completes first.
 */
export function chunkSortOrder(
  existingMin: number | null,
  chunkPosition: number,
  chunkCount: number,
  cardPosition: number,
): number {
  const start = (existingMin ?? 0) - chunkCount * SORT_SLOTS_PER_CHUNK;
  return (
    start + chunkPosition * SORT_SLOTS_PER_CHUNK + Math.min(cardPosition, SORT_SLOTS_PER_CHUNK - 1)
  );
}

/** Plain-text question for the "already in this deck" prompt list. */
function avoidQuestionText(card: {
  type: string;
  front?: string | null;
  cloze_text?: string | null;
}): string {
  return cardQuestionKey(card).replace(/<[^>]+>/g, " ").slice(0, MAX_AVOID_QUESTION_CHARS).trim();
}

/** What the deck already asks: an index to reject repeats, and questions per source chunk. */
export async function loadDeckQuestions(supabase: SupabaseClient, projectId: string) {
  // The API returns at most 1,000 rows per request, so page up to the cap;
  // otherwise a large deck is only checked against its newest 1,000 cards.
  const data: unknown[] = [];
  for (let offset = 0; offset < MAX_EXISTING_QUESTIONS; offset += 1000) {
    const { data: page, error } = await supabase
      .from("cards")
      .select(
        "type, front, back, cloze_text, source_chunk_id, generation_jobs!inner(sources!inner(project_id))",
      )
      .eq("generation_jobs.sources.project_id", projectId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(offset, Math.min(offset + 1000, MAX_EXISTING_QUESTIONS) - 1);
    if (error || !page?.length) break;
    data.push(...page);
    if (page.length < Math.min(1000, MAX_EXISTING_QUESTIONS - offset)) break;
  }

  const index = new CardQuestionIndex();
  const byChunkId = new Map<string, string[]>();
  for (const card of data as Array<{
    type: string;
    front: string | null;
    back: string | null;
    cloze_text: string | null;
    source_chunk_id: string | null;
  }>) {
    index.add(card);
    if (!card.source_chunk_id) continue;
    const questions = byChunkId.get(card.source_chunk_id) ?? [];
    if (questions.length < MAX_AVOID_QUESTIONS_PER_CHUNK) questions.push(avoidQuestionText(card));
    byChunkId.set(card.source_chunk_id, questions);
  }
  return { index, byChunkId };
}

/** Place a new batch before existing cards (lower sort_order = earlier in the queue). */
function prependSortOrders(rows: CardRow[], existingMin: number | null): CardRow[] {
  const start = existingMin === null ? 0 : existingMin - rows.length;
  return rows.map((row, index) => ({
    ...row,
    sort_order: start + index,
  }));
}

/** The chunk a highlighted selection belongs to, so its cards link back to the source. */
export function selectionChunk(
  sourceType: SourceType,
  text: string,
  scopeText: string,
  chunkById: ReadonlyMap<number, PersistedChunk>,
) {
  const needle = scopeText.slice(0, Math.min(120, scopeText.length));
  const allChunks = buildSourceChunks(sourceType, text || scopeText);
  const matchingBuilt =
    allChunks.find((chunk) => chunk.text.includes(needle)) ??
    allChunks.find((chunk) => needle.includes(chunk.text.slice(0, 80))) ??
    null;
  const matchingChunk =
    matchingBuilt != null ? chunkById.get(matchingBuilt.index) ?? null : null;
  return {
    matchingChunk,
    scopeChunk: {
      text: scopeText,
      sourceRef: matchingBuilt?.sourceRef ?? matchingChunk?.source_ref ?? "Selection::1",
      index: matchingBuilt?.index ?? matchingChunk?.chunk_index ?? 0,
    },
  };
}

/** A generated card as a `cards` row. */
export function generatedCardRow(
  card: GeneratedCard,
  sortOrder: number,
  context: {
    jobId: string;
    autoTags: boolean;
    isTopic: boolean;
    chunkById: ReadonlyMap<number, PersistedChunk>;
  },
): CardRow | null {
  if (card.type !== "basic" && card.type !== "cloze") return null;
  const linkedChunk =
    card.chunkIndex != null ? context.chunkById.get(card.chunkIndex) ?? null : null;
  return {
    job_id: context.jobId,
    type: card.type,
    front: card.type === "basic" ? (card.front ?? null) : null,
    back: card.type === "basic" ? (card.back ?? null) : null,
    cloze_text: card.type === "cloze" ? (card.clozeText ?? null) : null,
    extra: card.type === "cloze" ? (card.extra ?? null) : null,
    occlusion_data: null,
    one_by_one: card.type === "cloze" && card.oneByOne === true,
    // Hard guarantee: when auto-tags are off, drop tags even if the
    // model ignored the prompt instruction (also covers the mock path).
    tags: context.autoTags ? card.tags : [],
    sort_order: sortOrder,
    source_chunk_id: linkedChunk?.id ?? null,
    source_ref: card.sourceRef ?? linkedChunk?.source_ref ?? null,
    source_quote: context.isTopic ? null : (card.sourceQuote ?? null),
  };
}

/** Postgres's code for a foreign-key violation. */
const FOREIGN_KEY_VIOLATION = "23503";

/**
 * Save generated cards. Editing a source during a run deletes its chunk rows
 * (they are rebuilt from the new text), so the chunk ids the run holds stop
 * existing and the insert fails on the foreign key. The cards are still good,
 * so they go in once more without the chunk link, keeping their quote and ref.
 */
export async function insertCardRows(supabase: SupabaseClient, rows: CardRow[]) {
  const columns = "id, type, front, cloze_text";
  let { data, error } = await supabase.from("cards").insert(rows).select(columns);
  if (error?.code === FOREIGN_KEY_VIOLATION && rows.some((row) => row.source_chunk_id)) {
    ({ data, error } = await supabase
      .from("cards")
      .insert(rows.map((row) => ({ ...row, source_chunk_id: null })))
      .select(columns));
  }
  if (error) throw error;
  return (data ?? []) as Array<{ id: string; type: string; front: string | null; cloze_text: string | null }>;
}

/**
 * Thin a run that wrote more text cards than its limit, keeping cards from
 * every section rather than only the first ones. Reads the run's cards from
 * the deck, since a long run saves them over several steps. Returns how many
 * text cards the run keeps.
 */
export async function trimJobCardsToLimit(
  supabase: SupabaseClient,
  jobId: string,
  limit: number = MAX_CARDS_PER_JOB,
): Promise<number> {
  const rows: Array<{ id: string; source_chunk_id: string | null }> = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("cards")
      .select("id, source_chunk_id")
      .eq("job_id", jobId)
      .neq("type", "image-occlusion")
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (error) throw error;
    rows.push(...((data ?? []) as typeof rows));
    if ((data?.length ?? 0) < 1000) break;
  }
  if (rows.length <= limit) return rows.length;

  // Sections in source order, each with its cards in order.
  const sections = new Map<string | null, typeof rows>();
  for (const row of rows) {
    const section = sections.get(row.source_chunk_id) ?? [];
    section.push(row);
    sections.set(row.source_chunk_id, section);
  }
  const kept = selectForCoverage([...sections.values()], limit);
  const dropped = rows.filter((row) => !kept.has(row));
  for (let i = 0; i < dropped.length; i += 200) {
    const { error } = await supabase
      .from("cards")
      .delete()
      .in("id", dropped.slice(i, i + 200).map((row) => row.id));
    if (error) throw error;
  }
  return rows.length - dropped.length;
}

/**
 * What a finished run says when the model failed on some of the source's
 * sections (rate limit, timeout, refusal), so the gap isn't taken for full
 * coverage. A second run fills it: cards the deck already has are skipped.
 */
export function failedSectionsNote(failed: number, total: number): string | null {
  if (failed <= 0) return null;
  return `${failed} of ${total} ${total === 1 ? "section" : "sections"} could not be read. Generate again to cover ${failed === 1 ? "it" : "them"}.`;
}

/** Sections a run had to leave when it could not reach its next step. */
export function unreachedSectionsNote(unreached: number, total: number): string | null {
  if (unreached <= 0) return null;
  return `The run stopped before ${unreached} of ${total} ${total === 1 ? "section" : "sections"}. Generate again to cover ${unreached === 1 ? "it" : "them"}.`;
}

function savedCardsNote(count: number): string {
  return `${count} ${count === 1 ? "card was" : "cards were"} saved before it stopped.`;
}

export async function rollbackPersistedCards(
  supabase: SupabaseClient,
  jobId: string,
  settlementError: unknown,
): Promise<never> {
  // Card insertion uses the request-scoped client while credit settlement uses
  // the service client, so these writes cannot share a Postgres transaction.
  // Compensate immediately and fail loudly if the rollback itself is blocked.
  const { error: rollbackError } = await supabase
    .from("cards")
    .delete()
    .eq("job_id", jobId);
  if (rollbackError) {
    const service = createServiceClient();
    const { error: serviceRollbackError } = await service
      .from("cards")
      .delete()
      .eq("job_id", jobId);
    if (serviceRollbackError) {
      throw new Error(
        `Recording AI usage failed and saved cards could not be rolled back: ${serviceRollbackError.message}`,
        { cause: settlementError },
      );
    }
  }
  throw new Error(
    "Recording AI usage failed after saving cards, so the new cards were removed. Please try again.",
    { cause: settlementError },
  );
}

/** The quality level stored on a run's credit reservation. */
async function reservedQualityLevel(
  supabase: SupabaseClient,
  transactionId: string,
  fallback: QualityLevel,
): Promise<QualityLevel> {
  const { data } = await supabase
    .from("ai_credit_transactions")
    .select("metadata")
    .eq("id", transactionId)
    .maybeSingle();
  const parsed = qualityLevelSchema.safeParse((data?.metadata as Record<string, unknown> | null)?.quality_level);
  return parsed.success ? parsed.data : fallback;
}

/**
 * Run a generation job, or one step of it. A source too long for one server
 * call comes back with the state the next step needs (`resume`); a run that
 * finished, failed or was stopped comes back null. With `finish`, a resumed
 * run writes no more sections and closes with the cards it has: the call
 * could not hand the rest to a fresh server call and has too little time left.
 */
export async function processGenerationJob(
  jobId: string,
  supabase: SupabaseClient,
  options?: {
    chunkIndices?: number[];
    scopeText?: string;
    resume?: GenerationRunState | null;
    finish?: boolean;
  },
): Promise<GenerationRunState | null> {
  const stepStarted = Date.now();
  const resume = options?.resume ?? null;
  /** Text cards saved by this run's earlier steps. */
  let priorSaved = resume?.savedCards ?? 0;
  let terminal = false;
  let creditOwnerId: string | null = null;
  let creditIdempotencyKey: string | null = null;
  let hasCreditReservation = false;
  /** Credits per card follow the level the run was quoted at. */
  let chargeLevel: QualityLevel = "medium";
  /** Cards saved by this step, chunk by chunk. */
  const savedCards: Array<{ id: string; key: string }> = [];
  let cardsRolledBack = false;
  /** Image-occlusion cards made beside the text cards, when the deck asks for them. */
  let occlusion: SourceOcclusionRun | null = null;
  let occlusionCards = resume?.occlusionCards ?? 0;

  const updateJob = async (
    status: string,
    fields: Record<string, unknown> = {},
  ) => {
    if (terminal && status !== "failed" && status !== "ready") return;
    await supabase
      .from("generation_jobs")
      .update({ status, updated_at: new Date().toISOString(), ...fields })
      .eq("id", jobId);
  };

  try {
    const { data: job, error: jobError } = await supabase
      .from("generation_jobs")
      .select("*, sources(*, projects(*))")
      .eq("id", jobId)
      .single();

    if (jobError || !job) throw new Error("Job not found");

    const source = job.sources;
    const project = source.projects;
    creditOwnerId = project.user_id as string;
    creditIdempotencyKey = `generation:${jobId}`;
    hasCreditReservation = Boolean(job.credit_transaction_id);
    const storedSettings = parseGenerationSettings(
      project.settings ?? {
        cardMix: "basic",
        detailLevel: "medium",
      },
    );
    // The deck's settings can change after the job was quoted; the reserved
    // level decides both the model and the charge.
    const settings = {
      ...storedSettings,
      qualityLevel: hasCreditReservation
        ? await reservedQualityLevel(supabase, job.credit_transaction_id, storedSettings.qualityLevel)
        : storedSettings.qualityLevel,
    };
    chargeLevel = settings.qualityLevel;

    const sourceType = source.type as SourceType;
    const isTopic = isTopicSource(source);
    const scopeText = options?.scopeText?.trim() || "";

    let stopRequested = false;
    /** Stop requests arrive on the job row; a failed read just means keep going. */
    const isStopRequested = async () => {
      if (stopRequested) return true;
      const { data } = await supabase
        .from("generation_jobs")
        .select("cancel_requested_at")
        .eq("id", jobId)
        .maybeSingle();
      stopRequested = Boolean(data?.cancel_requested_at);
      return stopRequested;
    };

    if (!resume) await updateJob("chunking", { progress: 10 });

    // Persist (and embed) source chunks so every generated card can link back to
    // the exact segment it came from. Idempotent; skipped for topic sources.
    let persistedChunks: PersistedChunk[] = [];
    const chunkById = new Map<number, PersistedChunk>();
    if (!isTopic) {
      persistedChunks = await ensureSourceChunks(supabase, {
        id: source.id,
        type: sourceType,
        raw_text: source.raw_text ?? null,
      });
      for (const chunk of persistedChunks) chunkById.set(chunk.chunk_index, chunk);
    }

    const deckQuestions = await loadDeckQuestions(supabase, project.id);
    // Fixed at the first step: this run's own cards have lowered the deck's minimum since.
    const existingMin = resume ? resume.existingMin : await deckMinSortOrder(supabase, project.id);
    let repeatsSkipped = 0;

    // Adaptive generation: how this person edits cards and what this deck's
    // cards look like. Undefined when it is off or nothing is learned yet.
    const style =
      USE_MOCK_LLM || !process.env.OPENAI_API_KEY
        ? undefined
        : await loadGenerationStyle(supabase, {
            userId: project.user_id as string,
            projectId: project.id as string,
            deckName: (project.name as string | null) ?? null,
          });

    /** Reject a question the deck, or this run, already has. */
    const isRepeat = (card: GeneratedCard) => {
      if (deckQuestions.index.has(card)) {
        repeatsSkipped += 1;
        return true;
      }
      deckQuestions.index.add(card);
      return false;
    };

    const toCardRow = (card: GeneratedCard, sortOrder: number) =>
      generatedCardRow(card, sortOrder, {
        jobId,
        autoTags: settings.autoTags,
        isTopic,
        chunkById,
      });

    // ----- Text cards (front/back and/or cloze) --------------------------------
    const textRows: CardRow[] = [];
    let tokenUsage = 0;
    let generationDetail: string | undefined;
    let coverageNote: string | null = null;
    let occlusionNote: string | null = resume?.occlusionNote ?? null;

    {
      const text = isTopic ? topicQueryFromSource(source) : (source.raw_text ?? "");
      if (!scopeText && !text.trim()) {
        throw new Error(
          isTopic
            ? "No topic available for generation."
            : "No text available for generation. The source may be empty or unsupported.",
        );
      }

      if (!resume) await updateJob("generating", { progress: 30 });

      let cards: GeneratedCard[];
      const textProgressSpan = 60;

      if (isTopic) {
        if (USE_MOCK_LLM || !process.env.OPENAI_API_KEY) {
          const sourceRef = `Topic::${text.slice(0, 40)}`;
          cards = settings.cardTypes.flatMap((type) => createMockCards(sourceRef, type));
        } else {
          const result = await generateCardsFromTopic(text, settings, generationConfig(), { style });
          cards = result.cards;
          tokenUsage = result.tokenUsage;
          generationDetail = result.detail;
          void updateJob("generating", { progress: 30 + textProgressSpan });
        }
      } else if (scopeText) {
        if (scopeText.length < 20) {
          throw new Error(
            "Highlighted text is too short to generate useful flashcards (minimum 20 characters).",
          );
        }
        const { matchingChunk, scopeChunk } = selectionChunk(
          sourceType,
          text,
          scopeText,
          chunkById,
        );

        if (USE_MOCK_LLM || !process.env.OPENAI_API_KEY) {
          const mockQuote = scopeText.slice(0, 160);
          cards = settings.cardTypes
            .flatMap((type) => createMockCards(scopeChunk.sourceRef, type))
            .map((c) => ({
              ...c,
              sourceRef: scopeChunk.sourceRef,
              chunkIndex: scopeChunk.index,
              sourceQuote: mockQuote,
            }));
        } else {
          const result = await generateCardsFromChunks(
            [scopeChunk],
            settings,
            generationConfig(),
            (completed, total) => {
              if (terminal) return;
              const progress = 30 + Math.round((completed / total) * textProgressSpan);
              void updateJob("generating", { progress });
            },
            { style },
          );
          cards = result.cards;
          tokenUsage = result.tokenUsage;
          generationDetail = result.detail;
        }

        for (let index = 0; index < cards.length; index += 1) {
          const card = cards[index];
          if (card.type !== "basic" && card.type !== "cloze") continue;
          if (isRepeat(card)) continue;
          textRows.push({
            job_id: jobId,
            type: card.type,
            front: card.type === "basic" ? (card.front ?? null) : null,
            back: card.type === "basic" ? (card.back ?? null) : null,
            cloze_text: card.type === "cloze" ? (card.clozeText ?? null) : null,
            extra: card.type === "cloze" ? (card.extra ?? null) : null,
            occlusion_data: null,
            one_by_one: card.type === "cloze" && card.oneByOne === true,
            tags: settings.autoTags ? card.tags : [],
            sort_order: index,
            source_chunk_id: matchingChunk?.id ?? null,
            source_ref: card.sourceRef ?? matchingChunk?.source_ref ?? "Selection::1",
            source_quote: card.sourceQuote ?? scopeText.slice(0, 240),
          });
        }
      } else {
        const allChunks = buildGenerationChunks(sourceType, text);
        /** Every section of the run; `chunks` are the ones this step writes. */
        const runChunks = filterChunksByIndices(allChunks, options?.chunkIndices);
        if (runChunks.length === 0) throw new Error("Could not chunk source text.");
        const pending = resume ? new Set(resume.pending) : null;
        const chunks = pending ? runChunks.filter((chunk) => pending.has(chunk.index)) : runChunks;

        if (USE_MOCK_LLM || !process.env.OPENAI_API_KEY) {
          const sourceRef = chunks[0]?.sourceRef ?? "Notes";
          const firstIndex = chunks[0]?.index ?? 0;
          // Mock quotes: a verbatim slice of the chunk so source highlights work in dev.
          const mockQuote = chunks[0]?.text?.trim().slice(0, 160) || undefined;
          cards = settings.cardTypes
            .flatMap((type) => createMockCards(sourceRef, type))
            .map((c) => ({ ...c, sourceRef, chunkIndex: firstIndex, sourceQuote: mockQuote }));
        } else {
          const chunkPosition = new Map(runChunks.map((chunk, position) => [chunk.index, position]));
          const avoidByChunk = new Map<number, string[]>();
          for (const chunk of chunks) {
            const persisted = chunkById.get(chunk.index);
            const questions = persisted ? deckQuestions.byChunkId.get(persisted.id) : undefined;
            if (questions?.length) avoidByChunk.set(chunk.index, questions);
          }

          // Labelled diagrams become occlusion cards while the text cards are written.
          if (settings.autoImageOcclusion && !resume) {
            // Loaded only when asked for: it brings the OCR engine with it.
            const { startSourceOcclusion } = await import("@/lib/jobs/source-occlusion");
            occlusion = startSourceOcclusion(supabase, {
              jobId,
              userId: project.user_id as string,
              projectId: project.id as string,
              source: {
                id: source.id,
                type: sourceType,
                raw_text: source.raw_text ?? null,
                storage_path: source.storage_path ?? null,
                extract_images: source.extract_images,
                edited_content: source.edited_content ?? null,
              },
              chunks: runChunks,
              partial: runChunks.length < allChunks.length,
              chunkById,
              sortOrderFor: (position, slot) => chunkSortOrder(existingMin, position, runChunks.length, slot),
              shouldStop: isStopRequested,
            });
          }

          // One server call cannot write a whole book: after a while the step takes
          // no new sections, and whatever is left goes to the next step.
          const clock = stepClock({ stepStarted, writeStarted: Date.now(), workMs: stepWorkMs() });
          const doneBefore = runChunks.length - chunks.length;
          const closing = Boolean(options?.finish && resume);
          const result = closing
            ? { tokenUsage: 0, failedChunks: 0, unfinished: [] as number[], detail: undefined }
            : await generateCardsFromChunks(
            chunks,
            settings,
            generationConfig(),
            (completed) => {
              if (terminal) return;
              const progress = 30 + Math.round(((doneBefore + completed) / runChunks.length) * textProgressSpan);
              void updateJob("generating", { progress });
            },
            {
              avoidByChunk,
              style,
              shouldStop: isStopRequested,
              shouldPause: () => Date.now() > clock.pauseAt,
              deadline: AbortSignal.timeout(Math.max(1000, clock.deadlineAt - Date.now())),
              // The card budget is the whole run's, whichever step writes a section.
              passes: chunkGenerationPasses(runChunks, settings),
              // Save each chunk as it finishes so cards reach the learner during the run.
              onChunkCards: async (chunkIndex, chunkCards) => {
                if (await isStopRequested()) return;
                const position = chunkPosition.get(chunkIndex) ?? 0;
                const rows = chunkCards
                  .filter((card) => !isRepeat(card))
                  .map((card, cardPosition) =>
                    toCardRow(
                      card,
                      chunkSortOrder(existingMin, position, runChunks.length, cardPosition),
                    ),
                  )
                  .filter((row): row is CardRow => row !== null);
                if (rows.length === 0) return;
                for (const row of await insertCardRows(supabase, rows)) {
                  savedCards.push({ id: row.id, key: cardQuestionKey(row) });
                }
              },
            },
          );
          tokenUsage = (resume?.tokenUsage ?? 0) + result.tokenUsage;
          let failedChunks = (resume?.failedChunks ?? 0) + (result.failedChunks ?? 0);
          const unfinished = result.unfinished ?? [];
          const outcome = closing
            ? ({ next: "finish", abandoned: 0 } as const)
            : stepOutcome({
                step: resume?.step ?? 0,
                attempted: chunks.length,
                unfinished: unfinished.length,
                stopRequested: await isStopRequested(),
              });
          if (outcome.next === "continue") {
            // The diagram step belongs to the first step and closes with it.
            const occlusionRun = occlusion as SourceOcclusionRun | null;
            if (occlusionRun) {
              const diagrams = await occlusionRun.done;
              await occlusionRun.close(true);
              occlusionCards = diagrams.cards;
              occlusionNote = diagrams.note;
            }
            return {
              step: outcome.step,
              pending: unfinished,
              existingMin,
              tokenUsage,
              failedChunks,
              savedCards: priorSaved + savedCards.length,
              occlusionCards,
              occlusionNote,
            };
          }
          failedChunks += outcome.abandoned;

          // Chunks can overshoot the per-job cap; thin every section rather than cut the last ones.
          if (priorSaved + savedCards.length > MAX_CARDS_PER_JOB) {
            priorSaved = await trimJobCardsToLimit(supabase, jobId);
            savedCards.length = 0;
          }
          cards = [];
          generationDetail = result.detail;
          coverageNote =
            [
              failedSectionsNote(failedChunks, runChunks.length),
              closing ? unreachedSectionsNote(chunks.length, runChunks.length) : null,
            ]
              .filter(Boolean)
              .join(" ") || null;
          if (closing) {
            console.warn(`[generation] job ${jobId} closed early with ${chunks.length} sections unwritten`);
          }
        }
      }

      // Selection-scoped cards were already pushed above.
      if (!scopeText) {
        for (let index = 0; index < cards.length; index += 1) {
          const row = toCardRow(cards[index]!, index);
          if (row && !isRepeat(cards[index]!)) textRows.push(row);
        }
      }
    }

    // A stop that lands during a single model call drops that call's cards.
    const rows = (await isStopRequested()) ? [] : textRows;
    const rowsToInsert = prependSortOrders(rows, existingMin);
    const newCardCount = priorSaved + savedCards.length + rowsToInsert.length;

    const occlusionResult = occlusion ? await (occlusion as SourceOcclusionRun).done : null;
    if (occlusionResult) {
      occlusionCards = occlusionResult.cards;
      occlusionNote = occlusionResult.note;
    }

    if (newCardCount === 0 && occlusionCards === 0 && !stopRequested && repeatsSkipped === 0) {
      const detail = generationDetail ? ` ${generationDetail}` : "";
      throw new Error(
        `No valid ${textCardMixLabel(settings.cardTypes)} cards were generated from this source.${detail}`,
      );
    }

    if (rowsToInsert.length > 0) await insertCardRows(supabase, rowsToInsert);

    if (hasCreditReservation && creditOwnerId && creditIdempotencyKey) {
      try {
        if (USE_MOCK_LLM || !process.env.OPENAI_API_KEY || newCardCount === 0) {
          await releaseAiCredits({
            userId: creditOwnerId,
            idempotencyKey: creditIdempotencyKey,
          });
        } else {
          await settleAiCredits({
            userId: creditOwnerId,
            idempotencyKey: creditIdempotencyKey,
            chargedCredits: creditsForCards(newCardCount, chargeLevel),
          });
        }
      } catch (settlementError) {
        // The rollback deletes every card of this job, the chunk-saved ones too,
        // so the failure path below must not charge for them.
        cardsRolledBack = true;
        await rollbackPersistedCards(supabase, jobId, settlementError);
      }
    }
    await (occlusion as SourceOcclusionRun | null)?.close(true);

    terminal = true;
    // A finished job's `error` carries the note about sections the model failed
    // on; readers only treat it as a failure on a failed job. A stopped run
    // was cut short on purpose, so it has nothing to explain.
    const note = stopRequested
      ? null
      : [coverageNote, occlusionNote].filter(Boolean).join(" ") || null;
    if (note) console.warn(`[generation] job ${jobId} finished with gaps: ${note}`);
    await updateJob("ready", { progress: 100, token_usage: tokenUsage, error: note });
    return null;
  } catch (error) {
    // The diagram step winds down with the run; its cards share the text cards' fate.
    const occlusionRun = occlusion as SourceOcclusionRun | null;
    if (occlusionRun) {
      occlusionRun.stop();
      occlusionCards = (await occlusionRun.done).cards;
      await occlusionRun.close(!cardsRolledBack);
    }
    // Cards saved before the failure stay in the deck, so they're charged as usual.
    const keptCards = cardsRolledBack ? 0 : priorSaved + savedCards.length;
    if (hasCreditReservation && creditOwnerId && creditIdempotencyKey) {
      try {
        if (keptCards > 0) {
          await settleAiCredits({
            userId: creditOwnerId,
            idempotencyKey: creditIdempotencyKey,
            chargedCredits: creditsForCards(keptCards, chargeLevel),
          });
        } else {
          await releaseAiCredits({
            userId: creditOwnerId,
            idempotencyKey: creditIdempotencyKey,
          });
        }
      } catch (creditError) {
        console.error("[generation credits] failed to close reservation", creditError);
      }
    }
    terminal = true;
    const message = error instanceof Error ? error.message : "Generation failed";
    await updateJob("failed", {
      error:
        keptCards + (cardsRolledBack ? 0 : occlusionCards) > 0
          ? `${message} ${savedCardsNote(keptCards + (cardsRolledBack ? 0 : occlusionCards))}`
          : message,
      progress: 100,
    });
    return null;
  }
}
