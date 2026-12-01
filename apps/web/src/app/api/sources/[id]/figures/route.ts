import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { getSourceFigures, scanSourceFigures, type SourceFiguresResult } from "@/lib/occlusion/figure-finder";
import { createSharedScans } from "@/lib/occlusion/shared-scan";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const maxDuration = 120;

/** One scan request reads pictures for about this long, then reports back. */
const SCAN_BUDGET_MS = 40_000;
const MAX_PREFER = 50;

/** Requests for a source that is already being scanned join that scan (per server instance). */
const joinScan = createSharedScans<SourceFiguresResult | null>();

/**
 * Labelled diagrams in a source, for image occlusion suggestions.
 *
 * GET  /api/sources/[id]/figures — what the finder knows so far.
 * POST /api/sources/[id]/figures — read more pictures (body: { prefer?: string[] },
 *      the pictures on screen first). Free: local OCR only, no AI credits.
 */
export const GET = withApiTiming(async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, response } = await requireUser();
  if (response) return response;
  const { id } = await params;
  const result = await getSourceFigures(await createClient(), id, user!.id);
  if (!result) return NextResponse.json({ error: "Source not found" }, { status: 404 });
  return NextResponse.json(result);
}, "GET /api/sources/[id]/figures");

export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, response } = await requireUser({ rateLimit: "costly" });
  if (response) return response;

  let prefer: string[] = [];
  try {
    const body = (await request.json().catch(() => ({}))) as { prefer?: unknown };
    if (Array.isArray(body.prefer)) {
      prefer = body.prefer.filter((url): url is string => typeof url === "string").slice(0, MAX_PREFER);
    }
  } catch {
    prefer = [];
  }

  const { id } = await params;
  try {
    const supabase = await createClient();
    const result = await joinScan(
      `${user!.id}:${id}`,
      (signal) =>
        scanSourceFigures(supabase, id, user!.id, {
          budgetMs: SCAN_BUDGET_MS,
          prefer,
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL!,
          signal,
        }),
      request.signal,
    );
    if (!result) return NextResponse.json({ error: "Source not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (error) {
    console.error("[sources/figures] scan failed:", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Could not look for diagrams." }, { status: 500 });
  }
}, "POST /api/sources/[id]/figures");
