import { NextResponse } from "next/server";
import { transcribeImage } from "@deephaus/llm";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import {
  aiCreditsExhaustedResponse,
  creditIdempotencyKey,
  isAiCreditsExhaustedError,
  releaseAiCredits,
  reserveAiCredits,
  settleAiCredits,
} from "@/lib/credits/service";
import { MAX_SOURCE_IMAGE_BYTES, MAX_SOURCE_IMAGE_MB } from "@/lib/sources/file-types";
import { sniffImageMediaType } from "@/lib/sources/image-bytes";
import { imageForModel, type ModelImage } from "@/lib/sources/image-for-model";
import { titleFromText } from "@/lib/sources/text-title";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const maxDuration = 120;

/** One image through the vision model, whatever its size (repriced 2026-12-08 to cover its cost). */
const SOURCE_IMAGE_CREDITS = 3;
/** Shortest transcription worth storing; the same floor as pasted text. */
const MIN_TEXT_CHARS = 20;
const UNREADABLE_MESSAGE = "I couldn't read any text in that image.";

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

/**
 * Read a photo or screenshot into a text source: the image goes to a vision
 * model, and its transcription is stored exactly as pasted text is.
 *
 *   POST /api/sources/image  multipart { file, project_id }
 *   → 201 the new `sources` row (type "text"), as POST /api/sources/text returns
 */
export const POST = withApiTiming(async function POST(request: Request) {
  const { user, response } = await requireUser({ rateLimit: "costly" });
  if (response) return response;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError(`Could not read the upload. Photos must be under ${MAX_SOURCE_IMAGE_MB} MB.`, 400);
  }

  const projectId = form.get("project_id");
  const file = form.get("file");
  if (typeof projectId !== "string" || !projectId || !(file instanceof File)) {
    return jsonError("project_id and file are required", 400);
  }
  if (file.size === 0) return jsonError("That image is empty.", 400);
  if (file.size > MAX_SOURCE_IMAGE_BYTES) {
    return jsonError(`That image is too large. Photos must be under ${MAX_SOURCE_IMAGE_MB} MB.`, 413);
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const mediaType = sniffImageMediaType(bytes);
  if (!mediaType) return jsonError("Unsupported image. Use a PNG, JPEG, WebP, or GIF.", 415);

  const supabase = await createClient();
  const { data: project } = await supabase
    .from("projects")
    .select("id")
    .eq("id", projectId)
    .eq("user_id", user!.id)
    .single();
  if (!project) return jsonError("Project not found", 404);

  const keys = {
    openaiApiKey: process.env.OPENAI_API_KEY || undefined,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || undefined,
  };
  const useMock =
    process.env.DEEPHAUS_USE_MOCK_LLM === "true" || (!keys.openaiApiKey && !keys.anthropicApiKey);
  const idempotencyKey = creditIdempotencyKey(
    user!.id,
    "source-image",
    request.headers.get("idempotency-key"),
  );
  let reserved = false;
  const release = async () => {
    if (!reserved) return;
    reserved = false;
    await releaseAiCredits({ userId: user!.id, idempotencyKey }).catch((releaseError) =>
      console.error("[source image credits] failed to release reservation", releaseError),
    );
  };

  let image: ModelImage;
  try {
    image = await imageForModel(bytes, mediaType);
  } catch (err) {
    console.warn("[source image] could not prepare the image", err);
    return jsonError("Could not open that image. Try a smaller PNG or JPEG.", 422);
  }

  try {
    if (!useMock) {
      await reserveAiCredits({
        userId: user!.id,
        idempotencyKey,
        action: "source-image",
        reservedCredits: SOURCE_IMAGE_CREDITS,
        resourceType: "project",
        resourceId: projectId,
        metadata: { filename: file.name, bytes: bytes.length, media_type: mediaType },
      });
      reserved = true;
    }

    const transcription = await transcribeImage(image, { keys, mock: useMock });
    const text = transcription.text.trim();
    if (!transcription.legible || text.length < MIN_TEXT_CHARS) {
      // Nothing was made for the person, so nothing is charged.
      await release();
      return jsonError(UNREADABLE_MESSAGE, 422);
    }

    const { data, error } = await supabase
      .from("sources")
      .insert({
        project_id: projectId,
        type: "text",
        title: transcription.title || titleFromText(text) || null,
        raw_text: text,
      })
      .select()
      .single();
    if (error) {
      await release();
      return jsonError(error.message, 500);
    }

    if (reserved) {
      // The source is saved; a failed settle is logged, not turned into an error
      // that would hide the new source from the person who just added it.
      reserved = false;
      await settleAiCredits({
        userId: user!.id,
        idempotencyKey,
        chargedCredits: SOURCE_IMAGE_CREDITS,
      }).catch((settleError) => console.error("[source image credits] failed to settle", settleError));
    }
    return NextResponse.json(data, { status: 201 });
  } catch (err) {
    await release();
    if (isAiCreditsExhaustedError(err)) return aiCreditsExhaustedResponse(err);
    console.error("[source image] failed", err);
    return jsonError("Could not read that image. Try again.", 502);
  }
}, "POST /api/sources/image");
