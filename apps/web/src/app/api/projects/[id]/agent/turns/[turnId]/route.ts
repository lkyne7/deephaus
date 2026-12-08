import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { readTurn } from "@/lib/create-agent/turns";

/**
 * GET /api/projects/:id/agent/turns/:turnId?after=N — a saved assistant turn:
 * its status and the events after the Nth, for a client picking a reply back
 * up after its connection went (closed app, background, network). Poll until
 * the status isn't "running" and `more` is false.
 */
export const GET = withApiTiming(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; turnId: string }> },
) {
  const { response } = await requireUser();
  if (response) return response;

  const { id, turnId } = await params;
  const after = Math.max(0, Number.parseInt(new URL(request.url).searchParams.get("after") ?? "0", 10) || 0);
  const supabase = await createClient();
  const turn = await readTurn(supabase, id, turnId, after);
  if (!turn) return NextResponse.json({ error: "Turn not found" }, { status: 404 });
  return NextResponse.json(turn, { headers: { "Cache-Control": "no-store" } });
}, "GET /api/projects/[id]/agent/turns/[turnId]");
