import { timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { processGenerationJob } from "@/lib/jobs/processor";
import type { GenerationRunState } from "@/lib/jobs/run-state";

export type StepOptions = {
  chunkIndices?: number[];
  scopeText?: string;
  /** The run carries on an earlier one over the sections it left (see lib/jobs/continue-run.ts). */
  continued?: boolean;
};

type Env = Record<string, string | undefined>;

/** Whether a request carries the secret the app's own services share. */
export function internalRequestAuthorized(request: Request, env: Env = process.env): boolean {
  const configured = env.EXTRACTION_WORKER_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!configured || !supplied) return false;
  const expected = Buffer.from(configured);
  const actual = Buffer.from(supplied);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * Run a job step by step until it is finished, every step in this call: for
 * short work that waits for its cards (onboarding) and for tests. Card runs
 * started from the app are written by a workflow instead
 * (workflows/generation-run.ts), one step per call.
 */
export async function runGenerationSteps(
  jobId: string,
  supabase: SupabaseClient,
  options: StepOptions,
  resume?: GenerationRunState | null,
): Promise<void> {
  let state = await processGenerationJob(jobId, supabase, { ...options, resume });
  while (state) state = await processGenerationJob(jobId, supabase, { ...options, resume: state });
}
