import { NextResponse } from "next/server";
import { z } from "zod";
import { generationSettingsPartialSchema, mergeGenerationSettingsPatch } from "@deephaus/shared";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { aiCreditsExhaustedResponse, isAiCreditsExhaustedError } from "@/lib/credits/service";
import { startSourcesRun } from "@/lib/jobs/generation-chain";
import { GenerationCapacityError } from "@/lib/jobs/source-with-generation";
import { requestOrigin } from "@/lib/notion/request-origin";
import { createClient } from "@/lib/supabase/server";

export const maxDuration = 300;

const bodySchema = z.object({
  project_id: z.string().uuid(),
  source_ids: z.array(z.string().uuid()).min(1).max(100),
  settings: generationSettingsPartialSchema.optional(),
});

/**
 * POST /api/generate/sources — make cards from several of a deck's sources,
 * one after another. Answers with the first source's job; the server starts
 * each next source when the one before finishes (its job's `next_job_id`),
 * so the run goes on after the page that started it has closed.
 */
export const POST = withApiTiming(async function POST(request: Request) {
  const { user, response } = await requireUser({ rateLimit: "costly" });
  if (response) return response;

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  const supabase = await createClient();
  const wanted = [...new Set(body.source_ids)];
  const { data: owned } = await supabase
    .from("sources")
    .select("id, projects!inner(user_id)")
    .eq("project_id", body.project_id)
    .eq("projects.user_id", user!.id)
    .in("id", wanted);
  const ownedIds = new Set((owned ?? []).map((row) => row.id as string));
  // In the order asked for, so cards read in the order the sources were listed.
  const sourceIds = wanted.filter((id) => ownedIds.has(id));
  if (sourceIds.length === 0) return NextResponse.json({ error: "Source not found" }, { status: 404 });

  try {
    const { job, runId } = await startSourcesRun(
      supabase,
      user!.id,
      sourceIds,
      body.settings ? mergeGenerationSettingsPatch(body.settings) : undefined,
      { origin: requestOrigin(request) },
    );
    return NextResponse.json({ job, run_id: runId, cards: [] }, { status: 202 });
  } catch (error) {
    if (isAiCreditsExhaustedError(error)) return aiCreditsExhaustedResponse(error);
    if (error instanceof GenerationCapacityError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : "Generation failed" }, { status: 422 });
  }
}, "POST /api/generate/sources");
