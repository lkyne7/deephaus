import { after, NextResponse } from "next/server";
import { z } from "zod";
import { isJobTerminal } from "@/lib/jobs/limits";
import { generationRunStateSchema } from "@/lib/jobs/run-state";
import { runJobThenContinueChain } from "@/lib/jobs/generation-chain";
import { internalRequestAuthorized, selfOrigin } from "@/lib/jobs/run-steps";
import { requestOrigin } from "@/lib/notion/request-origin";
import { createServiceClient } from "@/lib/supabase/server";

// One step of a long generation run; the run asks for its next step here
// before its own server call runs out of time.
export const maxDuration = 300;

const bodySchema = z.object({
  job_id: z.string().uuid(),
  chunk_indices: z.array(z.number().int().min(0)).optional(),
  state: generationRunStateSchema,
});

export async function POST(request: Request) {
  if (!internalRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid step." }, { status: 400 });
  }
  const { job_id: jobId, chunk_indices: chunkIndices, state } = parsed.data;

  const { data: job } = await createServiceClient()
    .from("generation_jobs")
    .select("id, status")
    .eq("id", jobId)
    .maybeSingle();
  if (!job) return NextResponse.json({ error: "Job not found." }, { status: 404 });
  // A run that already ended (failed, or marked stuck) is not picked up again.
  if (isJobTerminal(job.status as string)) {
    return NextResponse.json({ error: "Job already finished." }, { status: 409 });
  }

  const origin = selfOrigin(request.headers.get("x-forwarded-host") ?? request.headers.get("host"));
  // The step that ends the job also starts the next source of a run over several.
  const chainOrigin = requestOrigin(request);
  after(() => runJobThenContinueChain(jobId, { chunkIndices }, origin, chainOrigin, state));
  return NextResponse.json({ accepted: true }, { status: 202 });
}
