import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

/** Rows the sidebar lists; a few more than it shows, so a hidden deck can still be found. */
const RECENT_LIMIT = 12;

/**
 * GET /api/create/recents — the decks most recently worked on in Create, like
 * Claude's recent chats: every deck with a saved Create conversation, newest
 * activity first. Row-level security limits it to the user's own decks.
 */
export const GET = withApiTiming(async function GET() {
  const { response } = await requireUser();
  if (response) return response;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("deck_conversations")
    .select("project_id, updated_at, projects!inner(name, deck_name)")
    .order("updated_at", { ascending: false })
    .limit(RECENT_LIMIT);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  type Row = {
    project_id: string;
    updated_at: string;
    projects: { name: string | null; deck_name: string | null } | Array<{ name: string | null; deck_name: string | null }>;
  };
  const decks = ((data ?? []) as Row[]).map((row) => {
    const project = Array.isArray(row.projects) ? row.projects[0] : row.projects;
    return {
      id: row.project_id,
      name: project?.deck_name || project?.name || "Untitled deck",
      updatedAt: row.updated_at,
    };
  });
  return NextResponse.json({ decks }, { headers: { "Cache-Control": "private, no-store" } });
}, "GET /api/create/recents");
