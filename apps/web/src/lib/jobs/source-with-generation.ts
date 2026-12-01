import {
  generationSettingsPartialSchema,
  LOCAL_AI_ENGINES,
  mergeGenerationSettingsPatch,
  parseLocalAiEngine,
  type GenerationSettings,
  type LocalAiEngine,
} from "@deephaus/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { MAX_ACTIVE_JOBS_PER_USER, TERMINAL_JOB_STATUSES, isJobTerminal } from "@/lib/jobs/limits";
import { runGenerationJob } from "@/lib/jobs/run-generation";
import { reconcileStuckJobs } from "@/lib/jobs/reconcile";

export type SourceGenerationOptions = {
  settings?: Partial<GenerationSettings>;
  chunkIndices?: number[];
  localEngine?: LocalAiEngine;
};

/** Route body schemas drop unknown keys, so each one has to declare this. */
export const localEngineField = z.enum(LOCAL_AI_ENGINES).optional();

export class GenerationCapacityError extends Error {
  constructor() {
    super(`Maximum ${MAX_ACTIVE_JOBS_PER_USER} active generation jobs allowed.`);
    this.name = "GenerationCapacityError";
  }
}

export async function assertCanStartGeneration(
  supabase: SupabaseClient,
  userId: string,
): Promise<void> {
  await reconcileStuckJobs(supabase, userId);
  const { data: activeJobs } = await supabase
    .from("generation_jobs")
    .select("id, status, sources!inner(projects!inner(user_id))")
    .eq("sources.projects.user_id", userId)
    .not("status", "in", TERMINAL_JOB_STATUSES);

  const runningCount =
    activeJobs?.filter((job) => !isJobTerminal(job.status as string)).length ?? 0;

  if (runningCount >= MAX_ACTIVE_JOBS_PER_USER) {
    throw new GenerationCapacityError();
  }
}

export function parseGenerationOptionsFromForm(form: FormData): {
  generate: boolean;
  options: SourceGenerationOptions;
} {
  const generate = form.get("generate") === "true";
  const settingsRaw = form.get("settings");
  let settings: Partial<GenerationSettings> | undefined;
  if (typeof settingsRaw === "string" && settingsRaw.trim()) {
    settings = mergeGenerationSettingsPatch(
      generationSettingsPartialSchema.parse(JSON.parse(settingsRaw)),
    );
  }

  const chunkRaw = form.get("chunk_indices");
  let chunkIndices: number[] | undefined;
  if (typeof chunkRaw === "string" && chunkRaw.trim()) {
    chunkIndices = z.array(z.number().int().min(0)).parse(JSON.parse(chunkRaw));
  }

  return {
    generate,
    options: {
      settings,
      chunkIndices,
      localEngine: parseLocalAiEngine(form.get("local_engine")),
    },
  };
}

const jsonGenerationBodySchema = z.object({
  generate: z.boolean().optional(),
  settings: generationSettingsPartialSchema.optional(),
  chunk_indices: z.array(z.number().int().min(0)).optional(),
  local_engine: localEngineField,
});

export function parseGenerationOptionsFromJson(body: Record<string, unknown>): {
  generate: boolean;
  options: SourceGenerationOptions;
} {
  const parsed = jsonGenerationBodySchema.parse(body);
  return {
    generate: parsed.generate === true,
    options: {
      settings: parsed.settings
        ? mergeGenerationSettingsPatch(parsed.settings)
        : undefined,
      chunkIndices: parsed.chunk_indices,
      localEngine: parsed.local_engine,
    },
  };
}

export async function runSourceGeneration(
  supabase: SupabaseClient,
  userId: string,
  sourceId: string,
  options: SourceGenerationOptions,
  internal?: { allowProcessingExtraction?: boolean },
) {
  const { data: extractionJob } = await supabase
    .from("source_extraction_jobs")
    .select("status, error")
    .eq("source_id", sourceId)
    .eq("kind", "extract")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (extractionJob && extractionJob.status !== "ready") {
    if (
      extractionJob.status === "processing" &&
      internal?.allowProcessingExtraction
    ) {
      // The extraction worker has already finalized raw_text and is invoking
      // the private completion endpoint before it marks the job ready.
    } else if (extractionJob.status === "failed") {
      throw new Error(extractionJob.error ?? "Source extraction failed.");
    } else {
      throw new Error("Source extraction must finish before card generation starts.");
    }
  }
  await assertCanStartGeneration(supabase, userId);
  // Async so the upload/source API can return a job id immediately and the
  // background-tasks banner can poll chunking and generation progress.
  const { job, cards } = await runGenerationJob(supabase, sourceId, options.settings, {
    chunkIndices: options.chunkIndices,
    localEngine: options.localEngine,
    async: true,
  });
  if (job.status === "failed") {
    throw new Error(job.error ?? "Generation failed");
  }
  return { job, cards };
}
