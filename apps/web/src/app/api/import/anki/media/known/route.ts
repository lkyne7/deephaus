import { NextResponse } from "next/server";
import { lookupAnkiMedia } from "@deephaus/anki-import";
import { ANKI_MEDIA_KNOWN_BATCH, isAnkiMediaKey } from "@deephaus/shared";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

/**
 * Which of these media files does the server already have for the signed-in
 * user? The browser asks before uploading a large Anki package, and leaves
 * the known files out of the upload.
 *
 *   POST /api/import/anki/media/known   { "keys": ["<sha256>.<ext>", ...] }
 *   →                                   { "known": ["<sha256>.<ext>", ...] }
 *
 * Only the user's own stored files and the shared pool (decks that are
 * already public) are consulted, never another user's files.
 */
export const POST = withApiTiming(async function POST(request: Request) {
  try {
    const { user, response } = await requireUser();
    if (response) return response;

    let body: { keys?: unknown };
    try {
      body = (await request.json()) as { keys?: unknown };
    } catch {
      return jsonError("Invalid request body.", 400);
    }
    const keys = body.keys;
    if (!Array.isArray(keys) || keys.length > ANKI_MEDIA_KNOWN_BATCH) {
      return jsonError(`keys must be a list of at most ${ANKI_MEDIA_KNOWN_BATCH} items.`, 400);
    }
    if (!keys.every(isAnkiMediaKey)) return jsonError("keys holds an invalid item.", 400);

    const known = await lookupAnkiMedia(createServiceClient(), user!.id, [...new Set(keys)]);
    return NextResponse.json({ known: [...known.keys()] });
  } catch (error) {
    console.error("[POST /api/import/anki/media/known]", error);
    return jsonError("Could not check stored media.", 500);
  }
}, "POST /api/import/anki/media/known");
