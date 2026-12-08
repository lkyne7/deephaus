import { NextResponse } from "next/server";
import { z } from "zod";
import { launchGenerationJob, verifyJobRunSignature } from "@/lib/jobs/generation-chain";

const bodySchema = z.object({ job_id: z.string().uuid() });

/**
 * POST /api/internal/generation/run — where a server from before card runs
 * became workflows asks for a waiting job to be processed (the next source of
 * a run over several, or a run an assistant turn started). Signed per job
 * (lib/jobs/generation-chain.ts); the job is taken by a workflow, which only
 * writes it if it is still waiting.
 */
export async function POST(request: Request) {
  let jobId: string;
  try {
    jobId = bodySchema.parse(await request.json()).job_id;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const signature = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!verifyJobRunSignature(jobId, signature)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  await launchGenerationJob(jobId);
  return NextResponse.json({ accepted: true }, { status: 202 });
}
