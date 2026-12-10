import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import {
  aiCreditsExhaustedResponse,
  isAiCreditsExhaustedError,
} from "@/lib/credits/service";
import { claimUnfinishedRun, loadUnfinishedRun, restoreUnfinishedRun } from "@/lib/jobs/continue-run";
import { runGenerationJob } from "@/lib/jobs/run-generation";
import { MAX_ACTIVE_JOBS_PER_USER, TERMINAL_JOB_STATUSES, isJobTerminal } from "@/lib/jobs/limits";
import { reconcileStuckJobs } from "@/lib/jobs/reconcile";
import { createClient } from "@/lib/supabase/server";

export const maxDuration = 300;

export const POST = withApiTiming(async function POST(request: Request) {
  const { user, response } = await requireUser({ rateLimit: "costly" });
  if (response) return response;

  const body = await request.json();
  const supabase = await createClient();

  // Carrying on a run that ended early: the same source, only the sections it left.
  const continueJobId = typeof body.continue_job_id === "string" ? body.continue_job_id : null;
  const found = continueJobId ? await loadUnfinishedRun(supabase, user!.id, continueJobId) : null;
  if (found === "running") {
    return NextResponse.json(
      { error: "This run is still finishing. Try again in a moment.", code: "RUN_STILL_ENDING" },
      { status: 409 },
    );
  }
  const unfinished = found;
  if (continueJobId && !unfinished) {
    return NextResponse.json({ error: "This run has nothing left to continue." }, { status: 409 });
  }
  const sourceId = unfinished?.sourceId ?? body.source_id;

  const { data: source } = await supabase
    .from("sources")
    .select("id, project_id, projects!inner(user_id)")
    .eq("id", sourceId)
    .eq("projects.user_id", user!.id)
    .single();

  if (!source) {
    return NextResponse.json({ error: "Source not found" }, { status: 404 });
  }

  await reconcileStuckJobs(supabase, user!.id);

  const { data: activeJobs } = await supabase
    .from("generation_jobs")
    .select("id, status, sources!inner(projects!inner(user_id))")
    .eq("sources.projects.user_id", user!.id)
    .not("status", "in", TERMINAL_JOB_STATUSES);

  const runningCount =
    activeJobs?.filter((j) => !isJobTerminal(j.status as string)).length ?? 0;

  if (runningCount >= MAX_ACTIVE_JOBS_PER_USER) {
    return NextResponse.json(
      { error: `Maximum ${MAX_ACTIVE_JOBS_PER_USER} active generation jobs allowed.` },
      { status: 429 },
    );
  }

  if (unfinished && !(await claimUnfinishedRun(supabase, unfinished.jobId))) {
    return NextResponse.json({ error: "This run is already being continued." }, { status: 409 });
  }

  try {
    if (unfinished) {
      const { job } = await runGenerationJob(supabase, sourceId, undefined, {
        chunkIndices: unfinished.chunkIndices,
        continued: true,
        async: true,
      });
      return NextResponse.json({ job, cards: [] }, { status: 202 });
    }

    const scopeText =
      typeof body.scope_text === "string" ? body.scope_text.trim() : undefined;
    if (scopeText && scopeText.length < 20) {
      return NextResponse.json(
        {
          error:
            "Highlighted text is too short to generate useful flashcards (minimum 20 characters).",
        },
        { status: 400 },
      );
    }

    const { job, cards } = await runGenerationJob(supabase, body.source_id, body.settings, {
      chunkIndices: body.chunk_indices,
      scopeText: scopeText || undefined,
      async: true,
    });

    if (job.status === "failed") {
      return NextResponse.json({ error: job.error ?? "Generation failed", job }, { status: 422 });
    }

    return NextResponse.json({ job, cards }, { status: 202 });
  } catch (error) {
    // The run did not start, so it can still be continued later.
    if (unfinished) await restoreUnfinishedRun(supabase, unfinished);
    if (isAiCreditsExhaustedError(error)) {
      return aiCreditsExhaustedResponse(error);
    }
    const message = error instanceof Error ? error.message : "Generation failed";
    return NextResponse.json({ error: message }, { status: 422 });
  }
}, "POST /api/generate");
