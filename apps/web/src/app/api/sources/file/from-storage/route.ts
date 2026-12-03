import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { getEffectivePlan, getPlanUploadLimit } from "@/lib/billing/access";
import {
  aiCreditsExhaustedResponse,
  creditIdempotencyKey,
  isAiCreditsExhaustedError,
} from "@/lib/credits/service";
import {
  GenerationCapacityError,
  localEngineField,
  parseGenerationOptionsFromJson,
  runSourceGeneration,
} from "@/lib/jobs/source-with-generation";
import { persistStoredFileSource } from "@/lib/sources/persist-file-source";
import { detectSourceType, isAudioFile, maxBytesForSourceType } from "@/lib/sources/file-types";
import { enqueueSourcePreviewJob } from "@/lib/sources/preview";
import { createClient } from "@/lib/supabase/server";
import { MAX_TRANSCRIBE_VIDEO_BYTES } from "@/lib/video/limits";

const SOURCE_FILE_BUCKET = "pdfs";

const bodySchema = z.object({
  project_id: z.string().uuid(),
  storage_path: z.string().min(1),
  filename: z.string().min(1).max(500),
  mime_type: z.string().optional(),
  extract_images: z.boolean().optional(),
  generate: z.boolean().optional(),
  settings: z.record(z.unknown()).optional(),
  chunk_indices: z.array(z.number().int().min(0)).optional(),
  local_engine: localEngineField,
});

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export const maxDuration = 300;

/**
 * Persist a document or video already uploaded via resumable TUS (bypasses the
 * ~4.5 MB Vercel request-body limit that blocks multipart /api/sources/file
 * uploads).
 */
export const POST = withApiTiming(async function POST(request: Request) {
  const { user, response } = await requireUser();
  if (response) return response;

  try {
    const body = bodySchema.parse(await request.json());
    const expectedPrefix = `${user!.id}/${body.project_id}/`;
    if (!body.storage_path.startsWith(expectedPrefix) || body.storage_path.includes("..")) {
      return jsonError("Invalid storage path.", 400);
    }

    const sourceType = detectSourceType(body.filename, body.mime_type ?? "");
    // Videos come here too: every upload over ~4 MB takes the resumable path,
    // and refusing them left only clips under that size working.
    if (!sourceType || sourceType === "text") {
      return jsonError(
        "Unsupported file type. Use PDF, Word (.docx), PowerPoint (.pptx), Excel (.xlsx), or video.",
        400,
      );
    }

    const supabase = await createClient();
    const { data: project } = await supabase
      .from("projects")
      .select("id")
      .eq("id", body.project_id)
      .eq("user_id", user!.id)
      .single();
    if (!project) return jsonError("Project not found", 404);

    // Check the stored size before reading the file into memory: the bucket
    // accepts far more than a plan (or a transcription request) allows.
    const pathParts = body.storage_path.split("/");
    const objectName = pathParts.pop()!;
    const { data: objects } = await supabase.storage
      .from(SOURCE_FILE_BUCKET)
      .list(pathParts.join("/"), { search: objectName, limit: 10 });
    const stored = objects?.find((item) => item.name === objectName);
    const storedSize = Number(stored?.metadata?.size);
    if (!stored || !Number.isFinite(storedSize) || storedSize <= 0) {
      return jsonError("Uploaded file was not found in storage.", 409);
    }
    const plan = await getEffectivePlan(user!.id);
    const typeLimit =
      sourceType === "video" ? MAX_TRANSCRIBE_VIDEO_BYTES : maxBytesForSourceType(sourceType);
    if (storedSize > typeLimit) {
      return jsonError(
        sourceType === "video"
          ? isAudioFile(body.filename, body.mime_type ?? "")
            ? `Recordings must be under ${Math.round(typeLimit / (1024 * 1024))} MB. Trim or compress it.`
            : `Videos must be under ${Math.round(typeLimit / (1024 * 1024))} MB. Trim or compress it, or use a YouTube link.`
          : `File is too large (max ${Math.round(typeLimit / (1024 * 1024))} MB).`,
        413,
      );
    }
    if (storedSize > getPlanUploadLimit(plan)) {
      return NextResponse.json(
        {
          error: `${plan === "basic" ? "Basic" : plan === "plus" ? "Plus" : "Pro"} supports files up to ${Math.round(getPlanUploadLimit(plan) / (1024 * 1024))} MB.${plan === "basic" ? " Upgrade to Plus or Pro for larger uploads." : plan === "plus" ? " Upgrade to Pro for larger uploads." : ""}`,
          code: "PLAN_UPLOAD_LIMIT",
        },
        { status: 402 },
      );
    }

    const { data: blob, error: downloadError } = await supabase.storage
      .from(SOURCE_FILE_BUCKET)
      .download(body.storage_path);
    if (downloadError || !blob) {
      return jsonError("Uploaded file was not found in storage.", 409);
    }

    const buffer = Buffer.from(await blob.arrayBuffer());
    const generation = parseGenerationOptionsFromJson({
      generate: body.generate,
      settings: body.settings,
      chunk_indices: body.chunk_indices,
      local_engine: body.local_engine,
    });

    const result = await persistStoredFileSource({
      supabase,
      userId: user!.id,
      projectId: body.project_id,
      filename: body.filename,
      mimeType: body.mime_type || "application/octet-stream",
      buffer,
      storagePath: body.storage_path,
      extractImages: body.extract_images !== false,
      creditIdempotencyKey: creditIdempotencyKey(
        user!.id,
        "video-transcription",
        request.headers.get("idempotency-key"),
      ),
      runGeneration: generation.generate
        ? (sourceId) =>
            runSourceGeneration(supabase, user!.id, sourceId, generation.options)
        : undefined,
    });
    await enqueueSourcePreviewJob(supabase, result.source);

    return NextResponse.json(
      {
        ...result.source,
        job: result.job ?? null,
        cards: result.cards ?? [],
        storage_warning: result.storageWarning,
      },
      { status: generation.generate ? 202 : 201 },
    );
  } catch (error) {
    if (isAiCreditsExhaustedError(error)) {
      return aiCreditsExhaustedResponse(error);
    }
    if (error instanceof GenerationCapacityError) {
      return jsonError(error.message, 429);
    }
    if (error instanceof z.ZodError) {
      return jsonError(error.issues[0]?.message ?? "Invalid request.", 400);
    }
    const message = error instanceof Error ? error.message : "File upload failed";
    const status = /extract|transcri|unsupported|too short|too large/i.test(message) ? 422 : 500;
    return jsonError(message, status);
  }
}, "POST /api/sources/file/from-storage");
