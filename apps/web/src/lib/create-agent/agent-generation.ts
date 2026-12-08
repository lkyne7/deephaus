import {
  MAX_CUSTOM_INSTRUCTIONS_CHARS,
  generationSettingsPartialSchema,
  mergeGenerationSettingsPatch,
  type AgentStartedRun,
  type GenerationSettings,
} from "@deephaus/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isAiCreditsExhaustedError } from "@/lib/credits/service";
import { launchGenerationJob, startSourcesRun } from "@/lib/jobs/generation-chain";
import { insertGenerationJob, createTopicSource } from "@/lib/jobs/run-generation";
import { assertCanStartGeneration } from "@/lib/jobs/source-with-generation";

/**
 * The card run an assistant turn asked for, started by the server rather than
 * the page, so it happens even when nobody is following the turn any more.
 * Mirrors what the Create page did with a `generate` event: the chosen
 * sources (or every source the deck shows), or the instructions as a topic
 * when the deck has no sources, with the composer's settings.
 */

export type AgentGenerationRequest = { instructions: string; sourceIds: string[]; oneByOne?: boolean };

/** The composer's settings as sent, or none when they don't parse. */
export function parseRunSettings(raw: unknown): Partial<GenerationSettings> | undefined {
  const parsed = generationSettingsPartialSchema.safeParse(raw ?? undefined);
  return parsed.success && parsed.data ? mergeGenerationSettingsPatch(parsed.data) : undefined;
}

/** The settings a run goes with: the composer's, its instructions, and cloze joining the mix for one-by-one cards. */
export function agentRunSettings(
  base: Partial<GenerationSettings> | undefined,
  instructions: string,
  oneByOne: boolean | undefined,
  qualityLevel: GenerationSettings["qualityLevel"],
): Partial<GenerationSettings> {
  const settings: Partial<GenerationSettings> = {
    ...base,
    qualityLevel: base?.qualityLevel ?? qualityLevel,
    customInstructions: instructions.trim().slice(0, MAX_CUSTOM_INSTRUCTIONS_CHARS) || undefined,
  };
  if (oneByOne) {
    settings.clozeOneByOne = true;
    settings.cardTypes = [...new Set([...(base?.cardTypes ?? []), "cloze" as const])];
  }
  return settings;
}

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function startError(error: unknown): string {
  if (isAiCreditsExhaustedError(error)) return "You've reached your usage limit, so the cards couldn't be made.";
  return error instanceof Error ? error.message : "The card run couldn't start.";
}

export async function startAgentGeneration(input: {
  supabase: SupabaseClient;
  userId: string;
  deckId: string;
  request: AgentGenerationRequest;
  runSettings: Partial<GenerationSettings> | undefined;
  qualityLevel: GenerationSettings["qualityLevel"];
  origin: string | undefined;
}): Promise<{ runs: AgentStartedRun[]; failed: Array<{ label: string; error: string }>; launched: Promise<void>[] }> {
  const { supabase, userId, deckId, request } = input;
  // The sources the deck's Create page lists, newest first, as the page ran them.
  const { data: rows } = await supabase
    .from("sources")
    .select("id, title, type")
    .eq("project_id", deckId)
    .not("type", "in", "(topic,apkg)")
    .or("type.neq.text,raw_text.neq.")
    .order("created_at", { ascending: false });
  const deckSources = (rows ?? []) as Array<{ id: string; title: string | null; type: string }>;

  if (deckSources.length === 0) {
    const label = request.instructions.trim();
    try {
      await assertCanStartGeneration(supabase, userId);
      const source = await createTopicSource(supabase, deckId, label);
      const job = await insertGenerationJob(
        supabase,
        source.id as string,
        agentRunSettings(input.runSettings, "", request.oneByOne, input.qualityLevel),
      );
      return {
        runs: [{ jobId: job.id as string, label, sourceIds: [], topic: true }],
        failed: [],
        launched: [launchGenerationJob(job.id as string, input.origin)],
      };
    } catch (error) {
      return { runs: [], failed: [{ label, error: startError(error) }], launched: [] };
    }
  }

  const chosen = deckSources.filter((source) => request.sourceIds.includes(source.id));
  const targets = chosen.length > 0 ? chosen : deckSources;
  const label = targets.length === 1 ? targets[0]!.title?.trim() || "The deck's source" : plural(targets.length, "source");
  try {
    const { job, launched } = await startSourcesRun(
      supabase,
      userId,
      targets.map((source) => source.id),
      agentRunSettings(input.runSettings, request.instructions, request.oneByOne, input.qualityLevel),
      { origin: input.origin, launch: true },
    );
    return {
      runs: [{ jobId: job.id as string, label, sourceIds: targets.map((source) => source.id) }],
      failed: [],
      launched: launched ? [launched] : [],
    };
  } catch (error) {
    return { runs: [], failed: [{ label, error: startError(error) }], launched: [] };
  }
}
