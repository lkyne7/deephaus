import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireAuth } from "@/lib/auth";
import { isCardSort } from "@deephaus/shared";
import { loadBrowseCards, loadBrowseFilters, loadBrowseSelectAll } from "@/lib/browse/cards";

export const GET = withApiTiming(async function GET(request: Request) {
  const { user, supabase, response } = await requireAuth();
  if (response) return response;

  const url = new URL(request.url);
  const deckId = url.searchParams.get("deck_id");
  const tag = url.searchParams.get("tag");
  const search = url.searchParams.get("q");
  const stateParam = url.searchParams.get("state");
  const state = stateParam === "active" || stateParam === "suspended" ? stateParam : null;
  const sortParam = url.searchParams.get("sort");
  const sort = isCardSort(sortParam) ? sortParam : null;
  const limit = clampInt(url.searchParams.get("limit"), 50, 1, 200);
  const offset = clampInt(url.searchParams.get("offset"), 0, 0, 100_000);
  const includeFilters = url.searchParams.get("filters") === "1";
  const sourceId = uuidOrNull(url.searchParams.get("source_id"));
  const jobIds = (url.searchParams.get("job_ids") ?? "")
    .split(",")
    .map((id) => uuidOrNull(id.trim()))
    .filter((id): id is string => Boolean(id))
    .slice(0, MAX_JOB_IDS);
  const cardIds = (url.searchParams.get("card_ids") ?? "")
    .split(",")
    .map((id) => uuidOrNull(id.trim()))
    .filter((id): id is string => Boolean(id))
    .slice(0, MAX_CARD_IDS);
  const origin = url.searchParams.get("origin") === "1";

  // `?select_all=1`: every matching card's id, with what bulk actions need, for "Select all".
  if (url.searchParams.get("select_all") === "1") {
    try {
      const result = await loadBrowseSelectAll(supabase, user!.id, {
        deckId,
        tag,
        search,
        state,
        // The Create page's list can be one source, or its new cards.
        sourceId,
        jobIds,
        cardIds,
      });
      return NextResponse.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to select cards";
      return NextResponse.json({ error: message }, { status: 500 });
    }
  }

  try {
    const [result, filters] = await Promise.all([
      loadBrowseCards(supabase, user!.id, {
        deckId,
        tag,
        search,
        state,
        sort,
        limit,
        offset,
        sourceId,
        jobIds,
        cardIds,
        origin,
        updatedAt: true,
      }),
      includeFilters
        ? loadBrowseFilters(supabase, user!.id, deckId)
        : Promise.resolve(null),
    ]);

    return NextResponse.json({ ...result, filters });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load cards";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}, "GET /api/browse/cards");

/** Most generation runs one request can filter by (the Create page's new-card batches). */
const MAX_JOB_IDS = 50;
/** Most single cards one request can ask for (new cards the card assistant wrote). */
const MAX_CARD_IDS = 200;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidOrNull(value: string | null): string | null {
  return value && UUID_PATTERN.test(value) ? value : null;
}

function clampInt(value: string | null, fallback: number, min: number, max: number) {
  if (value == null) return fallback;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
