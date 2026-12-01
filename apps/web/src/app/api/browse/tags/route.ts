import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { searchBrowseTags } from "@/lib/browse/cards";
import { createClient } from "@/lib/supabase/server";

/**
 * Tags for the Cards page's Tag filter: those containing `q`, with how many
 * cards carry each, most used first (an exact match, then tags starting with
 * `q`, lead). A big collection has tens of thousands, so the menu searches
 * here rather than listing them all.
 */
export const GET = withApiTiming(async function GET(request: Request) {
  const { user, response } = await requireUser();
  if (response) return response;

  const url = new URL(request.url);
  const deckId = url.searchParams.get("deck_id");
  const query = url.searchParams.get("q");
  const limit = Number.parseInt(url.searchParams.get("limit") ?? "", 10);

  const supabase = await createClient();
  try {
    const result = await searchBrowseTags(supabase, user!.id, {
      deckId,
      query,
      limit: Number.isFinite(limit) ? limit : undefined,
    });
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load tags";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}, "GET /api/browse/tags");
