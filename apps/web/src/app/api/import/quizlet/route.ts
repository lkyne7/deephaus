import { gunzipSync } from "node:zlib";
import { NextResponse } from "next/server";
import { z } from "zod";
import { parseGenerationSettings } from "@deephaus/shared";
import { requireAuth } from "@/lib/auth";
import { loadGlobalStudySettings } from "@/lib/fsrs/user-study-settings";
import {
  MAX_QUIZLET_IMPORT_BYTES,
  MAX_QUIZLET_IMPORT_CARDS,
  QUIZLET_GZIP_CONTENT_TYPE,
  describeSkippedRows,
  parseQuizletImport,
} from "@/lib/import/quizlet";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { deckNameSchema } from "@/lib/projects/deck-name";

export const runtime = "nodejs";
export const maxDuration = 60;

const CARD_INSERT_CHUNK = 500;

const importSchema = z.object({
  content: z.string().min(1),
  deck_name: deckNameSchema.optional(),
  // Clients set this after showing the user which rows will be left out.
  skip_incomplete_rows: z.boolean().optional(),
});

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

const TOO_LARGE = "Quizlet exports must be 5 MB or smaller.";

/**
 * Room for the JSON around the export: escaping turns each tab and line break
 * into two bytes, so the decompressed body may be up to twice the content.
 */
const MAX_DECOMPRESSED_BODY_BYTES = 2 * MAX_QUIZLET_IMPORT_BYTES + 64 * 1024;

class BodyTooLargeError extends Error {}

/** The JSON body, gunzipped first when the client compressed it. */
async function readImportBody(request: Request): Promise<unknown> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith(QUIZLET_GZIP_CONTENT_TYPE)) return request.json();
  const compressed = Buffer.from(await request.arrayBuffer());
  let json: string;
  try {
    json = gunzipSync(compressed, { maxOutputLength: MAX_DECOMPRESSED_BODY_BYTES }).toString("utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") throw new BodyTooLargeError();
    throw error;
  }
  return JSON.parse(json);
}

function richText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replace(/\r?\n/g, "<br>");
}

export const POST = withApiTiming(async function POST(request: Request) {
  // Creates a deck and its cards, so a study-only token must not reach it.
  const { user, supabase, response } = await requireAuth({ rateLimit: "costly", patScope: "write" });
  if (response) return response;

  let body: z.infer<typeof importSchema>;
  try {
    body = importSchema.parse(await readImportBody(request));
  } catch (error) {
    if (error instanceof BodyTooLargeError) return jsonError(TOO_LARGE, 413);
    return jsonError("Provide a Quizlet export and an optional deck name.", 400);
  }

  if (Buffer.byteLength(body.content, "utf8") > MAX_QUIZLET_IMPORT_BYTES) {
    return jsonError(TOO_LARGE, 413);
  }

  const { cards, skipped } = parseQuizletImport(body.content);
  if (cards.length === 0) {
    return jsonError(
      "No cards found. Export from Quizlet with a tab between each term and definition and a new line between cards.",
      422,
    );
  }
  if (cards.length > MAX_QUIZLET_IMPORT_CARDS) {
    return jsonError(`Quizlet imports are limited to ${MAX_QUIZLET_IMPORT_CARDS.toLocaleString()} cards.`, 413);
  }
  if (skipped.length > 0 && !body.skip_incomplete_rows) {
    return NextResponse.json(
      {
        error: describeSkippedRows(skipped),
        code: "incomplete_rows",
        cardsFound: cards.length,
        skippedRows: skipped,
      },
      { status: 422 },
    );
  }

  const deckName = body.deck_name || "Quizlet import";
  let projectId: string | null = null;

  try {
    const globalDefaults = await loadGlobalStudySettings(supabase, user!.id);
    const settings = parseGenerationSettings({
      cardMix: "basic",
      detailLevel: "medium",
      desiredRetention: globalDefaults.desiredRetention,
      newCardsPerDay: globalDefaults.newCardsPerDay,
      useGlobalFsrsSettings: true,
    });

    const { data: project, error: projectError } = await supabase
      .from("projects")
      .insert({
        user_id: user!.id,
        name: deckName,
        deck_name: deckName,
        settings,
      })
      .select("id")
      .single();
    if (projectError || !project) {
      throw new Error(projectError?.message ?? "Could not create the deck.");
    }
    projectId = project.id;

    const { data: source, error: sourceError } = await supabase
      .from("sources")
      .insert({
        project_id: project.id,
        type: "text",
        raw_text: "Imported from Quizlet",
      })
      .select("id")
      .single();
    if (sourceError || !source) {
      throw new Error(sourceError?.message ?? "Could not create the Quizlet source.");
    }

    const { data: job, error: jobError } = await supabase
      .from("generation_jobs")
      .insert({ source_id: source.id, status: "ready", progress: 100 })
      .select("id")
      .single();
    if (jobError || !job) {
      throw new Error(jobError?.message ?? "Could not create the import job.");
    }

    for (let offset = 0; offset < cards.length; offset += CARD_INSERT_CHUNK) {
      const rows = cards.slice(offset, offset + CARD_INSERT_CHUNK).map((card, index) => ({
        job_id: job.id,
        type: "basic" as const,
        front: richText(card.term),
        back: richText(card.definition),
        cloze_text: null,
        extra: null,
        tags: [],
        sort_order: offset + index,
      }));
      const { error } = await supabase.from("cards").insert(rows);
      if (error) throw new Error(error.message);
    }

    return NextResponse.json(
      {
        decks: [{ id: project.id, name: deckName, cardCount: cards.length }],
        cardsImported: cards.length,
        scheduledImported: 0,
        suspendedImported: 0,
        reviewLogsImported: 0,
        mediaImported: 0,
        mediaSkipped: 0,
        fsrsPresetsApplied: 0,
        skippedRows: skipped,
      },
      { status: 201 },
    );
  } catch (error) {
    if (projectId) {
      await supabase.from("projects").delete().eq("id", projectId).eq("user_id", user!.id);
    }
    console.error("[POST /api/import/quizlet]", error);
    return jsonError("Quizlet import failed. Try again.", 500);
  }
}, "POST /api/import/quizlet");
