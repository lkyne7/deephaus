import type { CreateRecentDeck } from "@deephaus/shared";
import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { readDeckWork, RECENT_WORK_MS } from "@/lib/create-agent/recent-work";
import { createClient } from "@/lib/supabase/server";

/** The most decks listed, besides the pinned ones. */
const RECENT_LIMIT = 100;

const COLUMNS =
  "project_id, last_active_at, pinned_at, projects!inner(name, deck_name, updated_at, deck_conversations(updated_at))";

type One<T> = T | T[] | null;
type Row = {
  project_id: string;
  last_active_at: string | null;
  pinned_at: string | null;
  projects: One<{
    name: string | null;
    deck_name: string | null;
    updated_at: string;
    deck_conversations: One<{ updated_at: string }>;
  }>;
};

const one = <T>(value: One<T>): T | null => (Array.isArray(value) ? (value[0] ?? null) : value);

/**
 * GET /api/create/recents — the decks worked on in Create, like Claude's
 * recent chats: the one last asked for something or edited there first, with
 * how each one's replies and card runs are going. Pinned decks are in the same
 * order, marked; the apps show them apart.
 */
export const GET = withApiTiming(async function GET() {
  const { user, response } = await requireUser();
  if (response) return response;

  const supabase = await createClient();
  const list = () => supabase.from("create_recents").select(COLUMNS).eq("user_id", user!.id);
  const [pinned, recent] = await Promise.all([
    list().not("pinned_at", "is", null),
    list()
      .is("pinned_at", null)
      .not("last_active_at", "is", null)
      .order("last_active_at", { ascending: false })
      .limit(RECENT_LIMIT),
  ]);
  const error = pinned.error ?? recent.error;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const activeAt = (row: Row) => (row.last_active_at ? Date.parse(row.last_active_at) : 0);
  const rows = ([...(pinned.data ?? []), ...(recent.data ?? [])] as unknown as Row[]).sort(
    (a, b) => activeAt(b) - activeAt(a),
  );
  // Work starts with a request, so only decks asked for something lately can have any to report.
  const since = Date.now() - RECENT_WORK_MS;
  const work = await readDeckWork(
    supabase,
    rows.filter((row) => activeAt(row) >= since).map((row) => row.project_id),
  );
  const decks = rows.map((row): CreateRecentDeck => {
    const project = one(row.projects);
    return {
      id: row.project_id,
      name: project?.deck_name || project?.name || "Untitled deck",
      updatedAt: one(project?.deck_conversations ?? null)?.updated_at ?? row.last_active_at ?? project?.updated_at ?? "",
      activeAt: row.last_active_at,
      pinnedAt: row.pinned_at,
      ...(work ? { work: work.get(row.project_id) ?? null } : {}),
    };
  });
  return NextResponse.json({ decks }, { headers: { "Cache-Control": "private, no-store" } });
}, "GET /api/create/recents");
