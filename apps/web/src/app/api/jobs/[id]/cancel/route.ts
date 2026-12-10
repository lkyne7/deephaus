import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { unfinishedSections } from "@/lib/jobs/continue-run";
import { isJobTerminal } from "@/lib/jobs/limits";
import { createClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";

/** Jobs followed along a run over several sources, at most. */
const MAX_RUN_JOBS = 100;

/**
 * A run over several sources goes on to its next source on the server, so
 * Stop has to reach the rest of it: every later job already started is asked
 * to stop, and the job the run had reached is marked so no further source starts.
 */
async function stopRestOfRun(supabase: SupabaseClient, jobId: string): Promise<void> {
  const now = new Date().toISOString();
  let current: string | null = jobId;
  for (let step = 0; current && step < MAX_RUN_JOBS; step += 1) {
    const { data } = await supabase
      .from("generation_jobs")
      .select("id, queued_source_ids, next_job_id, cancel_requested_at")
      .eq("id", current)
      .maybeSingle();
    const row = data as {
      id: string;
      queued_source_ids: string[] | null;
      next_job_id: string | null;
      cancel_requested_at: string | null;
    } | null;
    if (!row) return;
    if (!row.cancel_requested_at && (row.queued_source_ids?.length || current !== jobId)) {
      await supabase.from("generation_jobs").update({ cancel_requested_at: now }).eq("id", row.id);
    }
    current = row.next_job_id;
  }
}

/**
 * POST /api/jobs/:id/cancel — ask a running generation to stop. The processor
 * sees the request before its next save, keeps the cards saved so far, and
 * settles credits for those alone. `nothing_left` says the job had already
 * written every section when Stop arrived, so there is nothing to continue.
 */
export const POST = withApiTiming(async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, response } = await requireUser();
  if (response) return response;

  const { id } = await params;
  const supabase = await createClient();

  const { data: job } = await supabase
    .from("generation_jobs")
    .select("id, status, unfinished_chunks, sources!inner(projects!inner(user_id))")
    .eq("id", id)
    .eq("sources.projects.user_id", user!.id)
    .single();

  if (!job) {
    return NextResponse.json({ error: "Job not found" }, { status: 404 });
  }

  const ended = isJobTerminal(job.status as string);
  if (!ended) {
    const { error } = await supabase
      .from("generation_jobs")
      .update({ cancel_requested_at: new Date().toISOString() })
      .eq("id", id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }
  await stopRestOfRun(supabase, id);

  const { count } = await supabase
    .from("cards")
    .select("id", { count: "exact", head: true })
    .eq("job_id", id);

  return NextResponse.json({
    card_count: count ?? 0,
    nothing_left: ended && unfinishedSections(job.unfinished_chunks).length === 0,
  });
}, "POST /api/jobs/[id]/cancel");
