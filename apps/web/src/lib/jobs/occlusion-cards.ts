import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assignOcclusionOrdinals,
  buildOcclusionCardFront,
  type ImageOcclusionData,
  type OcclusionRect,
} from "@deephaus/shared";
import type { GenerationKeys } from "@deephaus/llm";
import { detectOcclusionRegions } from "@/lib/occlusion/detect";
import { detectOcclusionRectsByOcr } from "@/lib/occlusion/ocr";
import type { ExtractedImage } from "@/lib/sources/extract-images";

/** A ready-to-insert image-occlusion card row for the cards table. */
export type OcclusionCardRow = {
  job_id: string;
  type: "image-occlusion";
  front: string;
  back: null;
  cloze_text: null;
  extra: null;
  occlusion_data: ImageOcclusionData;
  tags: string[];
  sort_order: number;
  /** Source segment label (the image ref, e.g. "Page 4"); chunk id filled by the processor. */
  source_ref: string | null;
  source_chunk_id: string | null;
  /** Occlusion cards are image-based, so they never carry a text evidence quote. */
  source_quote: null;
};

/** Outcome counts so callers can tell users what auto-occlusion produced. */
export type OcclusionBuildStats = {
  /** Images handed to detection. */
  scanned: number;
  /** Cards whose regions came from OCR heuristics alone. */
  ocrCards: number;
  /** Cards whose regions the occlusion model picked. */
  visionCards: number;
};

export type OcclusionBuildResult = {
  rows: OcclusionCardRow[];
  stats: OcclusionBuildStats;
};

export type OcclusionBuildOptions = {
  /** When set, the occlusion model picks the labels (OCR heuristics otherwise). */
  keys?: GenerationKeys;
  onProgress?: (completed: number, total: number) => void;
};

const CARD_MEDIA_BUCKET = "card-media";

function extensionForMime(mime: string): string {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/gif") return "gif";
  if (mime === "image/webp") return "webp";
  return "png";
}

async function uploadImage(
  supabase: SupabaseClient,
  userId: string,
  jobId: string,
  image: ExtractedImage,
  index: number,
): Promise<string | null> {
  const path = `${userId}/auto-occlusion/${jobId}/${index}.${extensionForMime(image.mime)}`;
  const { error } = await supabase.storage
    .from(CARD_MEDIA_BUCKET)
    .upload(path, image.bytes, {
      contentType: image.mime,
      upsert: true,
      cacheControl: "31536000",
    });
  if (error) {
    console.warn("[occlusion-cards] upload failed:", error.message);
    return null;
  }
  return supabase.storage.from(CARD_MEDIA_BUCKET).getPublicUrl(path).data.publicUrl;
}

/**
 * Detect occlusion regions for one image: OCR words picked by the occlusion
 * model when keys are set, OCR heuristics otherwise (or if the model fails).
 */
async function detectRegions(
  image: ExtractedImage,
  keys: GenerationKeys | undefined,
): Promise<{ rects: OcclusionRect[]; source: "ocr" | "vision" | "none" }> {
  try {
    if (keys?.anthropicApiKey || keys?.openaiApiKey) {
      const detection = await detectOcclusionRegions(image.bytes, { keys });
      if (detection.rects.length === 0) return { rects: [], source: "none" };
      return { rects: detection.rects, source: detection.engine === "model" ? "vision" : "ocr" };
    }
    const ocrRects = await detectOcclusionRectsByOcr(image.bytes);
    return { rects: ocrRects, source: ocrRects.length > 0 ? "ocr" : "none" };
  } catch (err) {
    console.warn("[occlusion-cards] detection failed for image:", err);
    return { rects: [], source: "none" };
  }
}

/**
 * Turn extracted document images into image-occlusion card rows. Images that
 * yield no label regions are skipped. Best-effort:
 * any per-image failure is swallowed so text-card generation is never blocked.
 */
export async function buildOcclusionCardsFromImages(
  supabase: SupabaseClient,
  userId: string,
  jobId: string,
  images: ExtractedImage[],
  startSortOrder: number,
  options?: OcclusionBuildOptions,
): Promise<OcclusionBuildResult> {
  const rows: OcclusionCardRow[] = [];
  const stats: OcclusionBuildStats = { scanned: images.length, ocrCards: 0, visionCards: 0 };
  let sortOrder = startSortOrder;

  for (let i = 0; i < images.length; i += 1) {
    const image = images[i];
    try {
      const { rects: detected, source } = await detectRegions(image, options?.keys);
      const rects = assignOcclusionOrdinals(detected);
      if (rects.length === 0) continue;

      const imageUrl = await uploadImage(supabase, userId, jobId, image, i);
      if (!imageUrl) continue;

      const occlusion_data: ImageOcclusionData = { imageUrl, rects };
      rows.push({
        job_id: jobId,
        type: "image-occlusion",
        front: buildOcclusionCardFront(imageUrl, image.ref),
        back: null,
        cloze_text: null,
        extra: null,
        occlusion_data,
        tags: ["Image Occlusion", image.ref].filter(Boolean),
        sort_order: sortOrder,
        source_ref: image.ref || null,
        source_chunk_id: null,
        source_quote: null,
      });
      sortOrder += 1;
      if (source === "vision") stats.visionCards += 1;
      else stats.ocrCards += 1;
    } catch (err) {
      console.warn("[occlusion-cards] image failed:", err);
    } finally {
      options?.onProgress?.(i + 1, images.length);
    }
  }

  return { rows, stats };
}
