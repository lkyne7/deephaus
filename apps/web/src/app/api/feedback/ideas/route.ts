import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { loadIdeas } from "@/lib/feedback/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { createServiceClient } from "@/lib/supabase/server";

/**
 *   GET /api/feedback/ideas
 *
 * The feature requests the team has made public, most votes first.
 */
export const GET = withApiTiming(async function GET() {
  const { user, response } = await requireUser();
  if (response) return response;
  try {
    return NextResponse.json({ ideas: await loadIdeas(createServiceClient(), user!.id) });
  } catch {
    return NextResponse.json({ error: "Could not load ideas" }, { status: 503 });
  }
}, "GET /api/feedback/ideas");
