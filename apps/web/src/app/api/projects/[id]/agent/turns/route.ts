import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { turnStatus } from "@/lib/create-agent/turns";

/** How far back a deck's turns are listed. */
const RECENT_MS = 15 * 60 * 1000;

/**
 * GET /api/projects/:id/agent/turns — the deck's assistant turns from the
 * last few minutes, newest first, so a page that opens (on any device) can
 * show a reply that is still being written even if its saved conversation
 * never recorded the message.
 */
export const GET = withApiTiming(async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { response } = await requireUser();
  if (response) return response;

  const { id } = await params;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("agent_turns")
    .select("id, status, message, created_at, updated_at")
    .eq("project_id", id)
    .gte("created_at", new Date(Date.now() - RECENT_MS).toISOString())
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({
    turns: (data ?? []).map((row) => ({
      id: row.id as string,
      status: turnStatus(row as { status: string; updated_at: string }),
      message: (row.message as string) ?? "",
      createdAt: row.created_at as string,
    })),
  });
}, "GET /api/projects/[id]/agent/turns");
