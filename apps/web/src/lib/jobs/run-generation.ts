import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";
import {
  MAX_CARDS_PER_JOB,
  creditsForCards,
  formatTopicSourceText,
  isTopicSource,
  parseGenerationSettings,
  type GenerationSettings,
} from "@deephaus/shared";
import {
  releaseAiCredits,
  reserveAiCredits,
} from "@/lib/credits/service";
import { runGenerationSteps, selfOrigin } from "@/lib/jobs/run-steps";
import { recordRunInstruction } from "@/lib/generation-style/service";
import { titleFromText } from "@/lib/sources/text-title";
import { runJobThenContinueChain } from "@/lib/jobs/generation-chain";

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
  /**
   * When true, insert the job and process it via `after()` so the HTTP response
   * can return immediately and the client can poll live progress. Prefer this
   * for interactive UI flows.
   */
  async?: boolean;
  /**
   * This job is one of a run over several sources: the sources still to run
   * after it, which the server starts in turn (lib/jobs/generation-chain.ts).
   */
  chain?: GenerationChain;
  /** Where this server can be reached, for starting the next job of a chain. */
  origin?: string;
};

export type GenerationChain = {
  runId: string;
  queuedSourceIds: string[];
  /** The run's settings, so every source runs with the same ones. */
  settings?: Partial<GenerationSettings>;
};

const TOPIC_CREDITS = { low: 8, medium: 15, high: 25 } as const;
/**
 * The most cards a source run is charged for, per 1,000 words, by detail
 * level. Twice the prompt's target (DETAIL_LEVEL_CARDS_PER_1K): models write
 * close to double it, and a run is charged for the cards it wrote, so this
 * only stops a runaway run.
 */
const SOURCE_CREDITS_PER_1K_WORDS = { low: 4, medium: 10, high: 20 } as const;

/** Credits to hold for a run: its expected card count at its quality level's rate. */
export function estimateGenerationCredits(input: {
  source: { type: string; raw_text?: string | null };
  settings: GenerationSettings;
  scopeText?: string;
}): number {
  return Math.max(1, creditsForCards(estimateGenerationCards(input), input.settings.qualityLevel));
}

function estimateGenerationCards(input: {
  source: { type: string; raw_text?: string | null };
  settings: GenerationSettings;
  scopeText?: string;
}): number {
  if (isTopicSource(input.source)) {
    return TOPIC_CREDITS[input.settings.detailLevel];
  }

  const text = input.scopeText?.trim() || input.source.raw_text?.trim() || "";
  const words = text ? text.split(/\s+/).length : 0;
  const estimated = Math.max(
    1,
    Math.ceil(
      (words / 1000) * SOURCE_CREDITS_PER_1K_WORDS[input.settings.detailLevel],
    ),
  );
  return Math.min(MAX_CARDS_PER_JOB, estimated);
}

function firstRelated<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

export async function insertGenerationJob(
  supabase: SupabaseClient,
  sourceId: string,
  settings?: Partial<GenerationSettings>,
  options?: Pick<GenerationRunOptions, "chunkIndices" | "scopeText" | "chain">,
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
    ...runSettings,
    // Typed instructions belong to one run: never inherit a previous run's.
    customInstructions: settings?.customInstructions,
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
  });

  const creditTransaction = mock
    ? null
    : await reserveAiCredits({
        userId: project.user_id,
        idempotencyKey,
        action: "generation",
        reservedCredits,
        resourceType: "generation_job",
        resourceId: jobId,
        metadata: {
          source_id: sourceId,
          detail_level: resolvedSettings.detailLevel,
          quality_level: resolvedSettings.qualityLevel,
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
  return job;
}

/** The host the current request named, when there is a request. */
async function requestHost(): Promise<string | null> {
  try {
    const { headers } = await import("next/headers");
    const list = await headers();
    return list.get("x-forwarded-host") ?? list.get("host");
  } catch {
    return null;
  }
}

/**
 * Create a generation job and process it. With `{ async: true }` the job is
 * processed in the background (Next.js `after`) and this returns immediately
 * with `cards: []` so the client can poll `/api/jobs/:id` for progress.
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
  };

  if (options?.async) {
    const jobId = job.id as string;
    // A long source is written in steps, each in its own server call; whichever
    // call ends the job goes on to the next source of a run over several.
    const stepOrigin = selfOrigin(await requestHost());
    after(() => runJobThenContinueChain(jobId, processOptions, stepOrigin, options.origin));
    return { job, cards: [] as unknown[] };
  }

  await runGenerationSteps(job.id, supabase, processOptions, null);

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
