import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { jsonWithPrivateCache } from "@/lib/api/cache-headers";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import {
  LEADERBOARD_CATEGORIES,
  LEADERBOARD_PERIODS,
  RETENTION_MIN_REVIEWS,
  buildLeaderboard,
  fromLegacyRows,
  periodStartFor,
  type LeaderboardCategory,
  type LeaderboardPeriod,
  type LeaderboardRpcRow,
  type LegacyLeaderboardRpcRow,
} from "@/lib/stats/leaderboard";

const MAX_ROWS = 10;
/** Phone builds that send no category show a longer plain list. */
const LEGACY_MAX_ROWS = 25;
/** Rows either side of the caller, so they can see who to pass and who is close behind. */
const NEIGHBORS = 2;

/** PostgREST: the function is not in the schema cache (migration not applied yet). */
function isMissingFunction(error: { code?: string; message?: string }): boolean {
  return error.code === "PGRST202" || /could not find the function/i.test(error.message ?? "");
}

/** GET /api/stats/leaderboard?period=week|month|all&category=reviews|streak|retention|learned */
export const GET = withApiTiming(async function GET(request: Request) {
  const { user, response } = await requireUser();
  if (response) return response;

  const url = new URL(request.url);
  const period = (url.searchParams.get("period") ?? "week") as LeaderboardPeriod;
  if (!LEADERBOARD_PERIODS.includes(period)) {
    return NextResponse.json({ error: "Invalid period" }, { status: 400 });
  }
  const category = (url.searchParams.get("category") ?? "reviews") as LeaderboardCategory;
  if (!LEADERBOARD_CATEGORIES.includes(category)) {
    return NextResponse.json({ error: "Invalid category" }, { status: 400 });
  }
  const maxRows = url.searchParams.has("category") ? MAX_ROWS : LEGACY_MAX_ROWS;

  // Ranking spans every user, which RLS (correctly) forbids for the session
  // client — go through the service role and let buildLeaderboard strip
  // anything private before it leaves the server.
  const service = createServiceClient();
  const periodStart = periodStartFor(period)?.toISOString() ?? null;
  const { data, error } = await service.rpc("get_leaderboard", {
    p_category: category,
    p_period_start: periodStart,
    p_max_rows: maxRows,
    p_user_id: user!.id,
    p_neighbors: NEIGHBORS,
    p_min_reviews: RETENTION_MIN_REVIEWS,
  });

  if (error && isMissingFunction(error) && category === "reviews") {
    // Database without the categories migration: the older reviews ranking.
    const legacy = await service.rpc("get_review_leaderboard", {
      period_start: periodStart,
      max_rows: maxRows,
      include_user_id: user!.id,
    });
    if (!legacy.error) {
      return jsonWithPrivateCache(
        buildLeaderboard(
          fromLegacyRows((legacy.data ?? []) as LegacyLeaderboardRpcRow[]),
          user!.id,
          period,
          maxRows,
          category,
        ),
      );
    }
  }

  if (error) {
    console.error("Leaderboard query failed:", error.message);
    return NextResponse.json({ error: "Failed to load leaderboard" }, { status: 500 });
  }

  return jsonWithPrivateCache(
    buildLeaderboard((data ?? []) as LeaderboardRpcRow[], user!.id, period, maxRows, category),
  );
}, "GET /api/stats/leaderboard");
