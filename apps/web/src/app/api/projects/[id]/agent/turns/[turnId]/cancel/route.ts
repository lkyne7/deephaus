import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

/**
 * POST /api/projects/:id/agent/turns/:turnId/cancel — Stop. A saved turn
 * doesn't end when its connection does, so stopping it is a request the
 * turn picks up within a couple of seconds, whichever device asked.
 */
export const POST = withApiTiming(async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string; turnId: string }> },
) {
  const { response } = await requireUser();
  if (response) return response;

  const { id, turnId } = await params;
  const supabase = await createClient();
  // Row-level security only admits the person's own turns.
  const { data, error } = await supabase
    .from("agent_turns")
    .update({ cancel_requested_at: new Date().toISOString() })
    .eq("id", turnId)
    .eq("project_id", id)
    .eq("status", "running")
    .select("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ stopping: (data ?? []).length > 0 });
}, "POST /api/projects/[id]/agent/turns/[turnId]/cancel");
