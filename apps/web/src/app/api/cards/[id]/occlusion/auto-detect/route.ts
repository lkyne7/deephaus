import { NextResponse } from "next/server";
import {
  assignOcclusionOrdinals,
  imageUrlForOcclusionSetup,
  isCardMediaUrlOnOrigin,
  parseImageOcclusionData,
  type ImageOcclusionData,
} from "@deephaus/shared";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { requirePlan } from "@/lib/billing/access";
import { aiCreditsExhaustedResponse, isAiCreditsExhaustedError } from "@/lib/credits/service";
import { detectOcclusionForUser } from "@/lib/occlusion/detect-for-user";
import { reconcileOcclusionStudyReviews } from "@/lib/occlusion/reconcile-reviews";
import { createClient } from "@/lib/supabase/server";

// OCR (tesseract.js) needs the Node runtime; OCR plus the model takes 5–10 s.
export const runtime = "nodejs";
export const maxDuration = 60;

const IMAGE_FETCH_TIMEOUT_MS = 15_000;

export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, response } = await requireUser({ rateLimit: "costly" });
  if (response) return response;
  const upgrade = await requirePlan(user!.id, "plus", "Automatic image occlusion");
  if (upgrade) return upgrade;

  const { id } = await params;
  const supabase = await createClient();

  let draftOcclusion: unknown;
  try {
    const body = await request.json();
    if (body && typeof body === "object" && "occlusion_data" in body) {
      draftOcclusion = (body as { occlusion_data?: unknown }).occlusion_data;
    }
  } catch {
    // Empty body is fine — use persisted card fields only.
  }

  const { data: card, error } = await supabase
    .from("cards")
    .select(
      "id, type, front, back, cloze_text, extra, occlusion_data, generation_jobs!inner(sources!inner(projects!inner(user_id)))",
    )
    .eq("id", id)
    .eq("generation_jobs.sources.projects.user_id", user!.id)
    .single();

  if (error || !card) {
    return NextResponse.json({ error: "Card not found" }, { status: 404 });
  }

  const draftParsed = parseImageOcclusionData(draftOcclusion);
  const existing = parseImageOcclusionData(card.occlusion_data);
  const imageUrl =
    draftParsed?.imageUrl ??
    existing?.imageUrl ??
    imageUrlForOcclusionSetup({
      type: card.type as "basic" | "cloze" | "image-occlusion",
      front: card.front,
      back: card.back,
      cloze_text: card.cloze_text,
      extra: card.extra,
      occlusion_data: card.occlusion_data,
    });
  if (!imageUrl) {
    return NextResponse.json({ error: "Add an image to this card first." }, { status: 400 });
  }
  // The server fetches this URL, so only allow images uploaded to our own card-media bucket.
  if (!isCardMediaUrlOnOrigin(imageUrl, process.env.NEXT_PUBLIC_SUPABASE_URL)) {
    return NextResponse.json(
      { error: "Automatic occlusion only works on images uploaded to DeepHaus." },
      { status: 400 },
    );
  }

  let imageBuffer: Buffer;
  try {
    // Do not follow redirects: a 3xx is treated as a failed load.
    const imageRes = await fetch(imageUrl, {
      redirect: "manual",
      signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS),
    });
    if (!imageRes.ok) {
      return NextResponse.json({ error: "Could not load the card image." }, { status: 400 });
    }
    imageBuffer = Buffer.from(await imageRes.arrayBuffer());
  } catch (err) {
    console.error(
      "[occlusion/auto-detect] image fetch failed:",
      err instanceof Error ? err.message : err,
    );
    return NextResponse.json({ error: "Could not load the card image." }, { status: 400 });
  }

  try {
    const detection = await detectOcclusionForUser(imageBuffer, {
      userId: user!.id,
      idempotencyHeader: request.headers.get("idempotency-key"),
      metadata: { card_id: id },
    });
    const rects = assignOcclusionOrdinals(detection.rects);
    // Auto-occlude returns a fresh detected set (replacing prior auto results),
    // but never wipes existing regions if detection comes back empty.
    const mode = draftParsed?.mode ?? existing?.mode;
    const occlusion_data: ImageOcclusionData = {
      imageUrl,
      rects: rects.length > 0 ? rects : (draftParsed?.rects ?? existing?.rects ?? []),
      ...(mode ? { mode } : {}),
    };

    const { data: updated, error: updateError } = await supabase
      .from("cards")
      .update({
        type: "image-occlusion",
        occlusion_data,
        user_edited: true,
        updated_at: new Date().toISOString(),
      })
      .eq("id", id)
      .select("occlusion_data, type")
      .single();

    if (updateError) {
      return NextResponse.json({ error: updateError.message }, { status: 500 });
    }

    try {
      await reconcileOcclusionStudyReviews(supabase, id, user!.id, occlusion_data);
    } catch (reconcileErr) {
      console.error("[occlusion/auto-detect] reconcile reviews:", reconcileErr);
    }

    return NextResponse.json({
      occlusion_data: updated?.occlusion_data ?? occlusion_data,
      type: updated?.type ?? "image-occlusion",
      added: rects.length,
      engine: detection.engine,
    });
  } catch (err) {
    if (isAiCreditsExhaustedError(err)) return aiCreditsExhaustedResponse(err);
    const message = err instanceof Error ? err.message : "Auto-detect failed";
    console.error("[occlusion/auto-detect] failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}, "POST /api/cards/[id]/occlusion/auto-detect");
