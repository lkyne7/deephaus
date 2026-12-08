import { after, NextResponse } from "next/server";
import { z } from "zod";
import { processClaimedJob, verifyJobRunSignature } from "@/lib/jobs/generation-chain";
import { requestOrigin } from "@/lib/notion/request-origin";

export const maxDuration = 300;

const bodySchema = z.object({ job_id: z.string().uuid() });

/**
 * POST /api/internal/generation/run — this server asking itself to process a
 * waiting generation job in a call of its own: the next source of a run over
 * several sources, or a run an assistant turn started after its page closed.
 * Signed per job (lib/jobs/generation-chain.ts); answers at once and works
 * after the response.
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
  const origin = requestOrigin(request);
  after(() => processClaimedJob(jobId, origin));
  return NextResponse.json({ accepted: true }, { status: 202 });
}
