import { listDeckWithRun } from "@/lib/create-agent/recent-decks";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  MAX_CARDS_PER_JOB,
  cardTargetForText,
  creditsForCards,
  formatTopicSourceText,
  isTopicSource,
  detailChoice,
  parseGenerationSettings,
  withOwnDetail,
  type GenerationSettings,
  type SourceType,
} from "@deephaus/shared";
import {
  releaseAiCredits,
  reserveAiCredits,
} from "@/lib/credits/service";
import { runGenerationSteps } from "@/lib/jobs/run-steps";
import { recordRunInstruction } from "@/lib/generation-style/service";
import { buildGenerationChunks, filterChunksByIndices } from "@/lib/sources/chunks";
import { titleFromText } from "@/lib/sources/text-title";
import { startGenerationRun } from "@/lib/jobs/start-generation-run";

export async function createTextSource(
  supabase: SupabaseClient,
  projectId: string,
  text: string,
) {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error("Text is required");
  }
  if (trimmed.length < 20) {
    throw new Error("Text is too short to generate useful flashcards (minimum 20 characters).");
  }

  const { data, error } = await supabase
    .from("sources")
    .insert({
      project_id: projectId,
      type: "text",
      title: titleFromText(trimmed) || null,
      raw_text: trimmed,
    })
    .select()
    .single();

  if (error) throw new Error(error.message);
  return data;
}

export async function createTopicSource(
  supabase: SupabaseClient,
  projectId: string,
  topic: string,
) {
  const trimmed = topic.trim();
  if (!trimmed) {
    throw new Error("Topic is required");
  }
  if (trimmed.length < 3) {
    throw new Error("Topic is too short (minimum 3 characters).");
  }

  const { data, error } = await supabase
    .from("sources")
    .insert({
      project_id: projectId,
      type: "topic",
      raw_text: trimmed,
    })
    .select()
    .single();

  if (error?.message?.includes("sources_type_check")) {
    const fallback = await supabase
      .from("sources")
      .insert({
        project_id: projectId,
        type: "text",
        raw_text: formatTopicSourceText(trimmed),
      })
      .select()
      .single();
    if (fallback.error) throw new Error(fallback.error.message);
    return fallback.data;
  }

  if (error) throw new Error(error.message);
  return data;
}

type GenerationRunOptions = {
  chunkIndices?: number[];
  scopeText?: string;
  /** The run carries on an earlier one over the sections it left (lib/jobs/continue-run.ts). */
  continued?: boolean;
  /**
   * When true, insert the job and write it in a workflow of its own so the
   * HTTP response can return immediately and the client can poll live
   * progress. Prefer this for interactive UI flows.
   */
  async?: boolean;
  /**
   * This job is one of a run over several sources: the sources still to run
   * after it, which the server starts in turn (lib/jobs/generation-chain.ts).
   */
  chain?: GenerationChain;
};

export type GenerationChain = {
  runId: string;
  queuedSourceIds: string[];
  /** The run's settings, so every source runs with the same ones. */
  settings?: Partial<GenerationSettings>;
};

const TOPIC_CREDITS = { low: 8, medium: 15, high: 25, extra: 40 } as const;
/**
 * The most cards a source run is charged for, as a multiple of the prompt's
 * target (cardTargetForText, which is higher for dense material): models write
 * close to double it, and a run is charged for the cards it wrote, so this
 * only stops a runaway run.
 */
const SOURCE_CARDS_OVER_TARGET = 2;

/** Credits to hold for a run: its expected card count at its quality level's rate. */
export function estimateGenerationCredits(input: {
  source: { type: string; raw_text?: string | null };
  settings: GenerationSettings;
  scopeText?: string;
  chunkIndices?: number[];
}): number {
  return Math.max(1, creditsForCards(estimateGenerationCards(input), input.settings.qualityLevel));
}

function estimateGenerationCards(input: {
  source: { type: string; raw_text?: string | null };
  settings: GenerationSettings;
  scopeText?: string;
  chunkIndices?: number[];
}): number {
  if (isTopicSource(input.source)) {
    return TOPIC_CREDITS[detailChoice(input.settings)];
  }

  // Section by section, as the run reads it: a dense section gets more cards than its length alone would.
  const target = sectionTexts(input).reduce(
    (total, text) => total + cardTargetForText(text, detailChoice(input.settings)),
    0,
  );
  return Math.min(MAX_CARDS_PER_JOB, Math.max(1, Math.ceil(target * SOURCE_CARDS_OVER_TARGET)));
}

/** The texts a run writes cards from: the selection, or the source's sections (all, or the ones chosen). */
function sectionTexts(input: {
  source: { type: string; raw_text?: string | null };
  scopeText?: string;
  chunkIndices?: number[];
}): string[] {
  const scope = input.scopeText?.trim();
  if (scope) return [scope];
  const whole = input.source.raw_text?.trim() || "";
  if (!whole) return [];
  const chunks = buildGenerationChunks(input.source.type as SourceType, whole);
  // Throws for a selection that matches no section, as the run itself would.
  return (input.chunkIndices?.length ? filterChunksByIndices(chunks, input.chunkIndices) : chunks).map(
    (chunk) => chunk.text,
  );
}

function firstRelated<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

export async function insertGenerationJob(
  supabase: SupabaseClient,
  sourceId: string,
  settings?: Partial<GenerationSettings>,
  options?: Pick<GenerationRunOptions, "chunkIndices" | "scopeText" | "chain" | "continued">,
) {
  const { data: source, error: sourceError } = await supabase
    .from("sources")
    .select("id, project_id, type, raw_text, projects!inner(user_id, settings)")
    .eq("id", sourceId)
    .single();

  if (sourceError || !source) throw new Error("Source not found");

  const project = firstRelated(
    source.projects as
      | { user_id: string; settings: unknown }
      | Array<{ user_id: string; settings: unknown }>
      | null,
  );
  if (!project) throw new Error("Source owner not found");

  const storedSettings = (project.settings as Record<string, unknown> | null) ?? {};
  // A run steers how cards are made, never how the deck is studied. Callers pass
  // settings already filled with defaults, so their retention and daily limit
  // would otherwise replace the deck's own (an imported Anki preset, say).
  const {
    desiredRetention: _desiredRetention,
    newCardsPerDay: _newCardsPerDay,
    fsrsParams: _fsrsParams,
    useGlobalFsrsSettings: _useGlobalFsrsSettings,
    ...runSettings
  } = settings ?? {};
  const resolvedSettings = parseGenerationSettings({
    ...storedSettings,
    ...withOwnDetail(runSettings),
    // Typed instructions belong to one run: never inherit a previous run's.
    // A continued run is the same run, so it keeps the ones it began with.
    customInstructions: options?.continued
      ? (settings?.customInstructions ?? (storedSettings.customInstructions as string | undefined))
      : settings?.customInstructions,
  });

  // The processor reads settings back from the project, so a stale stored
  // instruction has to be cleared even when this run sends no settings.
  if (settings || storedSettings.customInstructions != null) {
    const { error: settingsError } = await supabase
      .from("projects")
      .update({ settings: resolvedSettings, updated_at: new Date().toISOString() })
      .eq("id", source.project_id);
    if (settingsError) throw new Error(settingsError.message);
  }

  // What a person asks for run after run is a preference adaptive generation can learn.
  await recordRunInstruction(supabase, {
    userId: project.user_id,
    projectId: source.project_id as string,
    instruction: resolvedSettings.customInstructions,
  });

  // Mock cards are for local development. A hosted deployment without a key would
  // otherwise "succeed" with placeholder cards, which is how staging silently broke.
  if (
    process.env.VERCEL_ENV &&
    !process.env.OPENAI_API_KEY &&
    process.env.DEEPHAUS_USE_MOCK_LLM !== "true"
  ) {
    throw new Error("AI card generation isn't configured on this server.");
  }

  const jobId = crypto.randomUUID();
  const idempotencyKey = `generation:${jobId}`;
  const mock =
    process.env.DEEPHAUS_USE_MOCK_LLM === "true" || !process.env.OPENAI_API_KEY;
  const reservedCredits = estimateGenerationCredits({
    source,
    settings: resolvedSettings,
    scopeText: options?.scopeText,
    chunkIndices: options?.chunkIndices,
  });

  // A source run starts with whatever is left of the usage limit and stops
  // writing when it has used that up (processor.ts). A topic or a selection is
  // written in one call that can't stop part way, so it needs its whole hold.
  const canStopAtLimit = !isTopicSource(source) && !options?.scopeText?.trim();
  const creditTransaction = mock
    ? null
    : await reserveAiCredits({
        userId: project.user_id,
        idempotencyKey,
        action: "generation",
        reservedCredits,
        resourceType: "generation_job",
        resourceId: jobId,
        allowPartial: canStopAtLimit,
        metadata: {
          source_id: sourceId,
          detail_level: detailChoice(resolvedSettings),
          quality_level: resolvedSettings.qualityLevel,
          requested_credits: reservedCredits,
        },
      });

  const { data: job, error } = await supabase
    .from("generation_jobs")
    .insert({
      id: jobId,
      source_id: sourceId,
      status: "pending",
      progress: 0,
      ...(options?.chain
        ? {
            run_id: options.chain.runId,
            queued_source_ids: options.chain.queuedSourceIds,
            queued_settings: options.chain.settings ?? null,
          }
        : {}),
    })
    .select()
    .single();

  if (error) {
    if (creditTransaction) {
      await releaseAiCredits({
        userId: project.user_id,
        idempotencyKey,
      });
    }
    throw new Error(error.message);
  }
  await listDeckWithRun(supabase, project.user_id, source.project_id as string);
  return job;
}

/** The host the current request named, when there is a request. */
/**
 * Create a generation job and process it. With `{ async: true }` the job is
 * written by a workflow (workflows/generation-run.ts) and this returns as soon
 * as that has started, with `cards: []`, so the client can poll
 * `/api/jobs/:id` for progress.
 */
export async function runGenerationJob(
  supabase: SupabaseClient,
  sourceId: string,
  settings?: Partial<GenerationSettings>,
  options?: GenerationRunOptions,
) {
  const job = await insertGenerationJob(supabase, sourceId, settings, options);
  if (options?.chain && !options.async) {
    throw new Error("A run over several sources is processed in the background.");
  }

  const processOptions = {
    chunkIndices: options?.chunkIndices,
    scopeText: options?.scopeText,
    continued: options?.continued,
  };

  if (options?.async) {
    // A long source is written in steps, each a durable unit of its own; the
    // same run goes on to the next source of a run over several.
    await startGenerationRun({ jobId: job.id as string, ...processOptions });
    return { job, cards: [] as unknown[] };
  }

  await runGenerationSteps(job.id, supabase, processOptions);

  const { data: updatedJob } = await supabase
    .from("generation_jobs")
    .select()
    .eq("id", job.id)
    .single();

  const finalJob = updatedJob ?? job;

  const { data: cards } = await supabase
    .from("cards")
    .select("*")
    .eq("job_id", finalJob.id)
    .order("sort_order", { ascending: true });

  return { job: finalJob, cards: cards ?? [] };
}
