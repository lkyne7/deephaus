import { NextResponse } from "next/server";
import { isUuid, requireAdmin } from "@/lib/admin/access";
import { ADVANCED_STATS_RANGES, getAdvancedStats } from "@/lib/fsrs/advanced-stats";

type RouteContext = { params: Promise<{ id: string }> };

/**
 *   GET /api/admin/users/{id}/stats?range=7|30|365
 *
 * One account's study statistics, from the same loader as their own Insights
 * page, so both show the same numbers. Counts and deck names only, never what
 * is on a card.
 */
export async function GET(request: Request, context: RouteContext) {
  const { service, response } = await requireAdmin();
  if (response) return response;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const asked = Number(new URL(request.url).searchParams.get("range"));
  const range = ADVANCED_STATS_RANGES.find((days) => days === asked) ?? 30;
  try {
    return NextResponse.json(await getAdvancedStats(service, id, null, range));
  } catch {
    return NextResponse.json({ error: "Could not load this account's statistics" }, { status: 503 });
  }
}
