import {
  CardQuestionIndex,
  GENERATION_WRITING_SPAN,
  GENERATION_WRITING_START,
  MAX_CARDS_PER_JOB,
  cardQuestionKey,
  cardsForCredits,
  creditsForCards,
  isTopicSource,
  detailChoice,
  parseGenerationSettings,
  qualityLevelSchema,
  topicQueryFromSource,
  type GeneratedCard,
  type QualityLevel,
  type SourceType,
  createTagSpeller,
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
  AiCreditIdempotencyError,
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
import { drawCardStructures, structureStore } from "@/lib/structures/cards";
import { createServiceClient } from "@/lib/supabase/server";
import { loadGenerationStyle } from "@/lib/generation-style/service";
import type { SourceOcclusionRun } from "@/lib/jobs/source-occlusion";
import { unfinishedSections } from "@/lib/jobs/continue-run";
import { isJobTerminal } from "@/lib/jobs/limits";
import {
  occlusionCreditKey,
  stepClock,
  stepOutcome,
  stepWorkMs,
  type GenerationRunState,
} from "@/lib/jobs/run-state";

const USE_MOCK_LLM = process.env.DEEPHAUS_USE_MOCK_LLM === "true";

/** The text fields of a card row that can hold a structure marker. */
const STRUCTURE_FIELDS = ["front", "back", "cloze_text", "extra"] as const;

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
/**
 * Existing questions read per step, newest first. A whole book writes up to
 * 5,000 cards, so anything smaller would leave the run checking new cards
 * against its own cards alone and let the deck's older ones be repeated.
 */
const MAX_EXISTING_QUESTIONS = 20_000;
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
  return cardQuestionKey(card).replace(/<[a-z/!][^>]*>/gi, " ").slice(0, MAX_AVOID_QUESTION_CHARS).trim();
}

/** What the deck already holds: an index to reject repeats, questions per source chunk, and how it spells its tags. */
export async function loadDeckQuestions(supabase: SupabaseClient, projectId: string) {
  // The API returns at most 1,000 rows per request, so page up to the cap;
  // otherwise a large deck is only checked against its newest 1,000 cards.
  const data: unknown[] = [];
  for (let offset = 0; offset < MAX_EXISTING_QUESTIONS; offset += 1000) {
    const { data: page, error } = await supabase
      .from("cards")
      .select(
        "type, front, back, cloze_text, tags, source_chunk_id, generation_jobs!inner(sources!inner(project_id))",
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
  const tags: string[] = [];
  for (const card of data as Array<{
    type: string;
    front: string | null;
    back: string | null;
    cloze_text: string | null;
    tags?: string[] | null;
    source_chunk_id: string | null;
  }>) {
    index.add(card);
    tags.push(...(card.tags ?? []));
    if (!card.source_chunk_id) continue;
    const questions = byChunkId.get(card.source_chunk_id) ?? [];
    if (questions.length < MAX_AVOID_QUESTIONS_PER_CHUNK) questions.push(avoidQuestionText(card));
    byChunkId.set(card.source_chunk_id, questions);
  }
  return { index, byChunkId, spellTags: createTagSpeller(tags) };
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
/**
 * Saves generated cards. With the deck owner's id, structure markers the
 * writer left in the text (organic chemistry) are drawn and stored first.
 */
export async function insertCardRows(supabase: SupabaseClient, rows: CardRow[], ownerId?: string) {
  if (ownerId) rows = await drawCardStructures(rows, STRUCTURE_FIELDS, structureStore(supabase, ownerId));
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
  const rows = await loadJobTextCards(supabase, jobId);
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
  await deleteJobCards(supabase, dropped);
  return rows.length - dropped.length;
}

/**
 * Cut a run to the cards the person's usage limit pays for, in source order:
 * sections written side by side can overshoot it. Unlike a run at the card
 * cap, this one can be continued, so it says which sections lost cards (they
 * are still owed) instead of leaving every section a card or two.
 */
export async function cutJobCardsAtUsageLimit(
  supabase: SupabaseClient,
  jobId: string,
  limit: number,
): Promise<{ kept: number; cutChunkIds: Set<string> }> {
  const rows = await loadJobTextCards(supabase, jobId);
  const dropped = rows.slice(limit);
  await deleteJobCards(supabase, dropped);
  return {
    kept: rows.length - dropped.length,
    cutChunkIds: new Set(dropped.flatMap((row) => (row.source_chunk_id ? [row.source_chunk_id] : []))),
  };
}

type JobTextCard = { id: string; source_chunk_id: string | null };

/** A run's text cards, in source order. */
async function loadJobTextCards(supabase: SupabaseClient, jobId: string): Promise<JobTextCard[]> {
  const rows: JobTextCard[] = [];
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
  return rows;
}

async function deleteJobCards(supabase: SupabaseClient, dropped: JobTextCard[]): Promise<void> {
  for (let i = 0; i < dropped.length; i += 200) {
    const { error } = await supabase
      .from("cards")
      .delete()
      .in("id", dropped.slice(i, i + 200).map((row) => row.id));
    if (error) throw error;
  }
}

/**
 * What a finished run says when the model failed on some of the source's
 * sections (rate limit, timeout, refusal), so the gap isn't taken for full
 * coverage. The run keeps those sections, and Continue writes just them.
 */
export function failedSectionsNote(failed: number, total: number): string | null {
  if (failed <= 0) return null;
  return `${failed} of ${total} ${total === 1 ? "section" : "sections"} could not be read.`;
}

/** Sections a run had to leave when it could not reach its next step. */
export function unreachedSectionsNote(unreached: number, total: number): string | null {
  if (unreached <= 0) return null;
  return `The run stopped before ${unreached} of ${total} ${total === 1 ? "section" : "sections"}.`;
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

/**
 * What a run's credit reservation allows: the quality level it was started at,
 * and how many cards it may keep. A run that started with less than its whole
 * hold (the rest of the usage limit) keeps only the cards that pays for.
 */
export async function reservedRunTerms(
  supabase: SupabaseClient,
  transactionId: string,
  fallback: QualityLevel,
): Promise<{ qualityLevel: QualityLevel; cardLimit: number; usageLimited: boolean }> {
  const { data } = await supabase
    .from("ai_credit_transactions")
    .select("metadata, reserved_credits")
    .eq("id", transactionId)
    .maybeSingle();
  const metadata = (data?.metadata as Record<string, unknown> | null) ?? {};
  const parsed = qualityLevelSchema.safeParse(metadata.quality_level);
  const qualityLevel = parsed.success ? parsed.data : fallback;
  const reserved = Number(data?.reserved_credits);
  const requested = Number(metadata.requested_credits);
  const usageLimited =
    Number.isFinite(reserved) && Number.isFinite(requested) && reserved > 0 && reserved < requested;
  return {
    qualityLevel,
    cardLimit: usageLimited
      ? Math.min(MAX_CARDS_PER_JOB, Math.max(1, cardsForCredits(reserved, qualityLevel)))
      : MAX_CARDS_PER_JOB,
    usageLimited,
  };
}

/**
 * The text cards a run has saved so far, and the sections they came from. A
 * step that was cut off (its server was lost) is tried again from the same
 * hand-off, so without this its sections would be written a second time.
 */
export async function loadJobProgress(
  supabase: SupabaseClient,
  jobId: string,
  knownSaved: number,
): Promise<{ saved: number; chunkIds: Set<string> } | null> {
  const { count, error: countError } = await supabase
    .from("cards")
    .select("id", { count: "exact", head: true })
    .eq("job_id", jobId)
    .neq("type", "image-occlusion");
  // Nothing beyond what the hand-off counted: no earlier try got further.
  if (countError || (count ?? 0) <= knownSaved) return null;

  const chunkIds = new Set<string>();
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("cards")
      .select("source_chunk_id")
      .eq("job_id", jobId)
      .neq("type", "image-occlusion")
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (error) throw error;
    for (const row of data ?? []) {
      if (row.source_chunk_id) chunkIds.add(row.source_chunk_id as string);
    }
    if ((data?.length ?? 0) < 1000) break;
  }
  return { saved: count ?? 0, chunkIds };
}

/**
 * Whether a failed charge means the usage record was already closed: by a try
 * of this step that charged and was then cut off, or by the check that gives
 * up on a run that went quiet. The cards are then kept; deleting a whole
 * book's cards over a record that is already final would be far worse.
 */
export function usageRecordAlreadyClosed(error: unknown): boolean {
  return error instanceof AiCreditIdempotencyError;
}

/** Section indices, each once, in source order. */
function sectionList(indices: number[]): number[] {
  return [...new Set(indices)].sort((a, b) => a - b);
}

/** Sections a run left because the person reached their usage limit. */
export function usageLimitSectionsNote(unwritten: number, total: number): string | null {
  if (unwritten <= 0) return null;
  return `You reached your usage limit with ${unwritten} of ${total} ${total === 1 ? "section" : "sections"} still to write.`;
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
    /** The run carries on an earlier one over the sections it left. */
    continued?: boolean;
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
  /** The most text cards this run keeps: the cap, or what its hold pays for. */
  let cardLimit = MAX_CARDS_PER_JOB;
  let usageLimited = false;
  /** Cards saved by this step, chunk by chunk. */
  const savedCards: Array<{ id: string; key: string }> = [];
  let cardsRolledBack = false;
  /**
   * Sections this run has still to write, kept on the job so a run that ends
   * early (stopped, at the usage limit, cut off) can be continued over them.
   */
  let runSections: number[] | null = null;
  /** Of those, the ones this step set out with, and the ones it has written. */
  let stepSections: number[] | null = null;
  const writtenThisStep = new Set<number>();
  /** Sections the run ends without: what a continued run writes. */
  let leftSections: number[] = [];
  /** Image-occlusion cards made beside the text cards, when the deck asks for them. */
  let occlusion: SourceOcclusionRun | null = null;
  let occlusionCards = resume?.occlusionCards ?? 0;

  /** The source this run writes from, as its first step found it. */
  let runSourceId: string | undefined = resume?.sourceId;
  /**
   * Section numbers for the job row, or none once the source was deleted: the
   * job then belongs to another source, where they would name other text.
   */
  const stillOwed = async (sections: number[]): Promise<number[] | null> => {
    if (sections.length === 0) return null;
    const { data } = await supabase.from("generation_jobs").select("source_id").eq("id", jobId).maybeSingle();
    return data && data.source_id !== runSourceId ? null : sections;
  };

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
    const terms = hasCreditReservation
      ? await reservedRunTerms(supabase, job.credit_transaction_id, storedSettings.qualityLevel)
      : null;
    cardLimit = terms?.cardLimit ?? MAX_CARDS_PER_JOB;
    usageLimited = terms?.usageLimited ?? false;
    const settings = {
      ...storedSettings,
      qualityLevel: terms?.qualityLevel ?? storedSettings.qualityLevel,
    };
    chargeLevel = settings.qualityLevel;

    // Its source was deleted between two steps: the run ends with the cards it
    // has, rather than carrying on through another source's sections.
    runSourceId ??= source.id as string;
    if (resume && runSourceId !== source.id) {
      priorSaved = (await loadJobProgress(supabase, jobId, priorSaved))?.saved ?? priorSaved;
      if (hasCreditReservation) {
        const hold = { userId: creditOwnerId, idempotencyKey: creditIdempotencyKey };
        try {
          if (priorSaved > 0) await settleAiCredits({ ...hold, chargedCredits: creditsForCards(priorSaved, chargeLevel) });
          else await releaseAiCredits(hold);
        } catch (creditError) {
          if (!usageRecordAlreadyClosed(creditError)) throw creditError;
        }
      }
      terminal = true;
      await updateJob("ready", { progress: 100, token_usage: resume.tokenUsage, error: null, unfinished_chunks: null });
      return null;
    }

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
      generatedCardRow({ ...card, tags: deckQuestions.spellTags(card.tags) }, sortOrder, {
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

      // A topic or a highlighted passage is one section; a source's sections are counted below.
      const oneSection = isTopic || Boolean(scopeText);
      if (!resume) {
        await updateJob("generating", {
          progress: GENERATION_WRITING_START,
          ...(oneSection ? { sections_total: 1, sections_done: 0 } : {}),
        });
      }

      let cards: GeneratedCard[];
      const textProgressSpan = GENERATION_WRITING_SPAN;

      if (isTopic) {
        if (USE_MOCK_LLM || !process.env.OPENAI_API_KEY) {
          const sourceRef = `Topic::${text.slice(0, 40)}`;
          cards = settings.cardTypes.flatMap((type) => createMockCards(sourceRef, type));
        } else {
          const result = await generateCardsFromTopic(text, settings, generationConfig(), { style, structures: true });
          cards = result.cards;
          tokenUsage = result.tokenUsage;
          generationDetail = result.detail;
          void updateJob("generating", { progress: GENERATION_WRITING_START + textProgressSpan, sections_done: 1 });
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
              const progress = GENERATION_WRITING_START + Math.round((completed / total) * textProgressSpan);
              void updateJob("generating", { progress, sections_done: completed >= total ? 1 : 0 });
            },
            { style, structures: true },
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
            tags: settings.autoTags ? deckQuestions.spellTags(card.tags) : [],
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
        let chunks = pending ? runChunks.filter((chunk) => pending.has(chunk.index)) : runChunks;
        // An earlier try of this step may have saved some of its sections before it was cut off.
        const earlier = await loadJobProgress(supabase, jobId, priorSaved);
        if (earlier) {
          const indexById = new Map(persistedChunks.map((chunk) => [chunk.id, chunk.chunk_index]));
          const done = new Set([...earlier.chunkIds].map((id) => indexById.get(id)));
          const before = chunks.length;
          chunks = chunks.filter((chunk) => !done.has(chunk.index));
          priorSaved = earlier.saved;
          console.warn(
            `[generation] job ${jobId}: an earlier try saved ${earlier.saved} cards; ${before - chunks.length} of its sections are not written again`,
          );
        }
        const failedBefore = resume?.failed ?? [];
        runSections = runChunks.map((chunk) => chunk.index);
        stepSections = sectionList([...chunks.map((chunk) => chunk.index), ...failedBefore]);
        // From the first moment the job says what it owes, so a run that dies
        // before its first hand-off can still be continued.
        if (!resume) await updateJob("generating", { unfinished_chunks: stepSections });
        /** Sections whose cards a stop arrived too late to save. */
        const droppedOnStop: number[] = [];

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

          const reachedCardLimit = () => usageLimited && priorSaved + savedCards.length >= cardLimit;

          // One server call cannot write a whole book: after a while the step takes
          // no new sections, and whatever is left goes to the next step.
          const clock = stepClock({
            stepStarted,
            writeStarted: Date.now(),
            workMs: stepWorkMs(),
            longSections: detailChoice(settings) === "extra",
          });
          const doneBefore = runChunks.length - chunks.length;
          const closing = Boolean(options?.finish && resume);
          // Real counts for the apps' time-left estimate.
          await updateJob("generating", { sections_total: runChunks.length, sections_done: doneBefore });
          const result = closing
            ? { tokenUsage: 0, failedChunks: 0, failed: [] as number[], unfinished: [] as number[], detail: undefined }
            : await generateCardsFromChunks(
            chunks,
            settings,
            generationConfig(),
            (completed) => {
              if (terminal) return;
              const progress =
                GENERATION_WRITING_START + Math.round(((doneBefore + completed) / runChunks.length) * textProgressSpan);
              void updateJob("generating", { progress, sections_done: doneBefore + completed });
            },
            {
              avoidByChunk,
              style,
              structures: true,
              // At the usage limit the run takes no new sections, as a stop does.
              shouldStop: async () => reachedCardLimit() || (await isStopRequested()),
              shouldPause: () => Date.now() > clock.pauseAt,
              deadline: AbortSignal.timeout(Math.max(1000, clock.deadlineAt - Date.now())),
              // The card budget is the whole run's, whichever step writes a section.
              // A continued run keeps the whole book's scale, not that of what is left.
              passes: chunkGenerationPasses(options?.continued ? allChunks : runChunks, settings),
              // Save each chunk as it finishes so cards reach the learner during the run.
              onChunkCards: async (chunkIndex, chunkCards) => {
                if (await isStopRequested()) {
                  droppedOnStop.push(chunkIndex);
                  return;
                }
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
                if (rows.length > 0) {
                  for (const row of await insertCardRows(supabase, rows, project.user_id as string)) {
                    savedCards.push({ id: row.id, key: cardQuestionKey(row) });
                  }
                }
                // Only once its cards are in the deck: a section whose save failed is still owed.
                writtenThisStep.add(chunkIndex);
              },
            },
          );
          tokenUsage = (resume?.tokenUsage ?? 0) + result.tokenUsage;
          let failedChunks = (resume?.failedChunks ?? 0) + (result.failedChunks ?? 0);
          const failed = sectionList([...failedBefore, ...(result.failed ?? [])]);
          const unfinished = result.unfinished ?? [];
          const limitReached = !closing && reachedCardLimit();
          const outcome = closing
            ? ({ next: "finish", abandoned: 0 } as const)
            : stepOutcome({
                step: resume?.step ?? 0,
                attempted: chunks.length,
                unfinished: unfinished.length,
                stopRequested: limitReached || (await isStopRequested()),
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
            await updateJob("generating", { unfinished_chunks: await stillOwed(sectionList([...unfinished, ...failed])) });
            return {
              step: outcome.step,
              pending: unfinished,
              existingMin,
              tokenUsage,
              failedChunks,
              failed,
              savedCards: priorSaved + savedCards.length,
              occlusionCards,
              occlusionNote,
              sourceId: runSourceId,
            };
          }
          failedChunks += outcome.abandoned;
          /** Sections written past the usage limit, whose cards it doesn't pay for. */
          let cutSections: number[] = [];
          if (priorSaved + savedCards.length > cardLimit) {
            if (usageLimited) {
              const cut = await cutJobCardsAtUsageLimit(supabase, jobId, cardLimit);
              priorSaved = cut.kept;
              cutSections = persistedChunks
                .filter((chunk) => cut.cutChunkIds.has(chunk.id))
                .map((chunk) => chunk.chunk_index);
            } else {
              // Chunks can overshoot the card cap; thin every section rather than cut the last ones.
              priorSaved = await trimJobCardsToLimit(supabase, jobId, cardLimit);
            }
            savedCards.length = 0;
          }
          leftSections = sectionList([
            ...(closing ? chunks.map((chunk) => chunk.index) : unfinished),
            ...droppedOnStop,
            ...failed,
            ...cutSections,
          ]);
          cards = [];
          generationDetail = result.detail;
          coverageNote =
            [
              failedSectionsNote(failedChunks, runChunks.length),
              closing ? unreachedSectionsNote(chunks.length, runChunks.length) : null,
              limitReached ? usageLimitSectionsNote(sectionList([...unfinished, ...cutSections]).length, runChunks.length) : null,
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

    if (rowsToInsert.length > 0) await insertCardRows(supabase, rowsToInsert, project.user_id as string);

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
        if (usageRecordAlreadyClosed(settlementError)) {
          console.warn(`[generation] job ${jobId}: its usage record was already closed; the cards are kept`, settlementError);
        } else {
          // The rollback deletes every card of this job, the chunk-saved ones too,
          // so the failure path below must not charge for them.
          cardsRolledBack = true;
          await rollbackPersistedCards(supabase, jobId, settlementError);
        }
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
    await updateJob("ready", {
      progress: 100,
      token_usage: tokenUsage,
      error: note,
      ...(runSections ? { unfinished_chunks: await stillOwed(leftSections) } : {}),
    });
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
    // What the run still owes: everything when its cards were removed, else
    // what this step had not written when it failed.
    const owed: number[] | null = cardsRolledBack
      ? runSections
      : (stepSections as number[] | null)?.filter((index) => !writtenThisStep.has(index)) ?? null;
    await updateJob("failed", {
      ...(owed ? { unfinished_chunks: await stillOwed(owed) } : {}),
      error:
        keptCards + (cardsRolledBack ? 0 : occlusionCards) > 0
          ? `${message} ${savedCardsNote(keptCards + (cardsRolledBack ? 0 : occlusionCards))}`
          : message,
      progress: 100,
    });
    return null;
  }
}

/**
 * End a run whose first step was cut off in every try (its server was lost),
 * so no hand-off says where it got to. Cards it saved stay and are charged
 * for, the rest of its usage hold goes back, and the sections without cards
 * are left for Continue. Nothing else frees the hold: the check for stuck
 * runs skips a run that has ended.
 */
export async function closeInterruptedJob(jobId: string, supabase: SupabaseClient): Promise<void> {
  const { data: job, error: jobError } = await supabase
    .from("generation_jobs")
    .select("status, source_id, credit_transaction_id, unfinished_chunks, sources(projects(user_id))")
    .eq("id", jobId)
    .maybeSingle();
  if (jobError) throw jobError;
  // Deleted with its deck, or ended by a try that was lost only afterwards.
  if (!job || isJobTerminal(job.status as string)) return;
  const userId = (job.sources as unknown as { projects: { user_id: string } }).projects.user_id;

  const progress = await loadJobProgress(supabase, jobId, 0);
  const saved = progress?.saved ?? 0;
  if (job.credit_transaction_id) {
    const idempotencyKey = `generation:${jobId}`;
    try {
      if (saved > 0) {
        const { qualityLevel } = await reservedRunTerms(supabase, job.credit_transaction_id as string, "medium");
        await settleAiCredits({ userId, idempotencyKey, chargedCredits: creditsForCards(saved, qualityLevel) });
      } else {
        await releaseAiCredits({ userId, idempotencyKey });
      }
    } catch (error) {
      // Already closed by a try that charged and was then cut off; anything else is tried again.
      if (!usageRecordAlreadyClosed(error)) throw error;
    }
  }
  // Most runs hold nothing for picture cards.
  await releaseAiCredits({ userId, idempotencyKey: occlusionCreditKey(jobId) }).catch(() => undefined);

  let owed = unfinishedSections(job.unfinished_chunks);
  if (progress?.chunkIds.size && owed.length > 0) {
    const written = new Set<number>();
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await supabase
        .from("source_chunks")
        .select("id, chunk_index")
        .eq("source_id", job.source_id)
        .order("chunk_index", { ascending: true })
        .range(offset, offset + 999);
      if (error) throw error;
      for (const chunk of data ?? []) {
        if (progress.chunkIds.has(chunk.id as string)) written.add(chunk.chunk_index as number);
      }
      if ((data?.length ?? 0) < 1000) break;
    }
    owed = owed.filter((index) => !written.has(index));
  }
  const { error } = await supabase
    .from("generation_jobs")
    .update({
      status: "failed",
      progress: 100,
      unfinished_chunks: owed.length > 0 ? owed : null,
      error:
        saved > 0
          ? `Generation was interrupted. ${savedCardsNote(saved)}`
          : "Generation was interrupted before any cards were written. Try again.",
      updated_at: new Date().toISOString(),
    })
    .eq("id", jobId);
  if (error) throw error;
}
