import { gzipSync } from "node:zlib";
import { NextResponse } from "next/server";
import { loadExportCards, resolveExportTarget } from "@deephaus/anki-export";
import { buildQuizletExport, quizletExportFilename } from "@deephaus/shared";
import type { QuizletExportResponse } from "@deephaus/api-client";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export const maxDuration = 120;


/**
 * A deck as Quizlet import text (tab between term and definition, one card
 * per line). Words only: Quizlet can't take review history or pictures.
 *
 *   GET /api/export/quizlet?project_id=…  → QuizletExportResponse
 *
 * Large decks run past Vercel's 4.5 MB response limit as plain JSON, so the
 * body is gzipped here when the client accepts it (browsers and the phone do).
 */
export const GET = withApiTiming(async function GET(request: Request) {
  const { user, response } = await requireUser();
  if (response) return response;

  const projectId = new URL(request.url).searchParams.get("project_id")?.trim() ?? "";
  if (!projectId) return NextResponse.json({ error: "project_id is required" }, { status: 400 });

  const supabase = await createClient();
  const target = await resolveExportTarget(supabase, user!.id, projectId, null);
  if (!target) return NextResponse.json({ error: "Deck not found" }, { status: 404 });

  let cards: Awaited<ReturnType<typeof loadExportCards>> = [];
  try {
    if (target.jobIds.length > 0) cards = await loadExportCards(supabase, target.jobIds);
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  }
  if (!cards.length) return NextResponse.json({ error: "No cards to export" }, { status: 400 });

  const result = buildQuizletExport(cards);
  const payload: QuizletExportResponse = {
    deckName: target.deckName,
    filename: quizletExportFilename(target.deckName),
    ...result,
  };
  const json = JSON.stringify(payload);
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store",
  };
  if (/\bgzip\b/i.test(request.headers.get("accept-encoding") ?? "")) {
    return new NextResponse(new Uint8Array(gzipSync(json)), {
      headers: { ...headers, "Content-Encoding": "gzip", Vary: "Accept-Encoding" },
    });
  }
  return new NextResponse(json, { headers });
}, "GET /api/export/quizlet");
