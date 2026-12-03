import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { assignOcclusionOrdinals, type ImageOcclusionData } from "@deephaus/shared";
import { getEffectivePlan, planIncludes } from "@/lib/billing/access";
import { findOrCreateDeckJob } from "@/lib/cards/deck-job";
import { isAiCreditsExhaustedError } from "@/lib/credits/service";
import { detectOcclusionForUser } from "@/lib/occlusion/detect-for-user";
import { getSourceFigures, ownedImageDownloadUrl, scanSourceFigures } from "@/lib/occlusion/figure-finder";
import type { OcclusionCardsResult } from "@/lib/create-agent/workspace-tools";

/** Pictures larger than this aren't sent to the occlusion model. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** How long one call may spend looking for diagrams in a source not looked at yet. */
const FIND_BUDGET_MS = 25_000;

/**
 * Make image-occlusion cards from a source's labelled diagrams, for the card
 * assistant: the first `max` diagrams the deck has no card for yet. Each
 * picture goes through the same automatic occlusion the editor's button uses
 * (one AI credit a picture, charged by that helper).
 */
export async function makeOcclusionCards(
  supabase: SupabaseClient,
  options: { userId: string; deckId: string; sourceId: string; max: number; requestId: string; signal?: AbortSignal },
): Promise<OcclusionCardsResult> {
  const { userId, deckId, sourceId, max } = options;
  if (!planIncludes(await getEffectivePlan(userId), "plus")) {
    return { created: 0, found: 0, message: "Automatic image occlusion is part of the Plus plan. Tell the person; don't retry." };
  }
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  let figures = await getSourceFigures(supabase, sourceId, userId);
  if (!figures) return { created: 0, found: 0, message: "That source isn't available." };
  if (!figures.done && figures.figures.length < max) {
    figures = (await scanSourceFigures(supabase, sourceId, userId, { budgetMs: FIND_BUDGET_MS, supabaseUrl, signal: options.signal })) ?? figures;
  }
  if (figures.figures.length === 0) {
    return {
      created: 0,
      found: 0,
      ...(figures.done ? {} : { message: `Still looking through the source's ${figures.total} pictures for labelled diagrams (${figures.scanned} read so far). Ask the person to try again in a minute.` }),
    };
  }

  // Diagrams the deck already has a card for are left alone.
  const { data: existing } = await supabase
    .from("cards")
    .select("occlusion_data, generation_jobs!inner(sources!inner(project_id))")
    .eq("generation_jobs.sources.project_id", deckId)
    .eq("type", "image-occlusion")
    .limit(2000);
  const used = new Set(
    ((existing ?? []) as Array<{ occlusion_data: { imageUrl?: string } | null }>).map((row) => row.occlusion_data?.imageUrl).filter(Boolean),
  );
  const wanted = figures.figures.filter((figure) => !used.has(figure.imageUrl)).slice(0, max);
  if (wanted.length === 0) {
    return { created: 0, found: figures.figures.length, message: "Every labelled diagram in that source already has a picture card." };
  }

  const cards: Array<{ occlusion_data: ImageOcclusionData; title: string | null }> = [];
  let outOfUsage = false;
  for (const [index, figure] of wanted.entries()) {
    if (options.signal?.aborted) break;
    const url = ownedImageDownloadUrl(figure.imageUrl, userId, supabaseUrl);
    if (!url) continue;
    try {
      const response = await fetch(url, { redirect: "error", signal: options.signal });
      if (!response.ok) continue;
      const image = Buffer.from(await response.arrayBuffer());
      if (image.byteLength === 0 || image.byteLength > MAX_IMAGE_BYTES) continue;
      const detection = await detectOcclusionForUser(image, {
        userId,
        idempotencyHeader: `${options.requestId}:${index}`,
        metadata: { source_id: sourceId, assistant_action: "deck-occlusion" },
      });
      const rects = assignOcclusionOrdinals(detection.rects);
      if (rects.length === 0) continue;
      cards.push({ occlusion_data: { imageUrl: figure.imageUrl, rects }, title: null });
    } catch (error) {
      if (isAiCreditsExhaustedError(error)) {
        outOfUsage = true;
        break;
      }
      console.error("[deck-agent occlusion] picture failed", error instanceof Error ? error.message : error);
    }
  }
  if (cards.length === 0) {
    return {
      created: 0,
      found: figures.figures.length,
      message: outOfUsage
        ? "The person has reached their usage limit, so no picture cards were made. Tell them; don't retry."
        : "Couldn't find label areas to hide on those diagrams.",
    };
  }

  const job = await findOrCreateDeckJob(supabase, deckId, sourceId, { handWritten: true });
  if ("error" in job) return { created: 0, found: figures.figures.length, message: "Couldn't save the picture cards." };
  const { data: edgeRow } = await supabase
    .from("cards")
    .select("sort_order, generation_jobs!inner(sources!inner(project_id))")
    .eq("generation_jobs.sources.project_id", deckId)
    .order("sort_order", { ascending: true })
    .limit(1)
    .maybeSingle();
  const top = (edgeRow as { sort_order?: number } | null)?.sort_order ?? 0;
  const { data, error } = await supabase.from("cards").insert(
    cards.map((card, index) => ({
      job_id: job.jobId,
      type: "image-occlusion",
      front: card.title,
      back: null,
      cloze_text: null,
      extra: null,
      occlusion_data: card.occlusion_data,
      tags: [],
      sort_order: top - cards.length + index,
      // Made by the model, so later edits teach adaptive generation like any generated card.
      user_edited: false,
    })),
  ).select("id, created_at, sort_order");
  if (error || !data) return { created: 0, found: figures.figures.length, message: "Couldn't save the picture cards." };
  return {
    created: cards.length,
    found: figures.figures.length,
    cards: (data as Array<{ id: string; created_at: string; sort_order: number | null }>).map((row) => ({
      id: row.id,
      created_at: row.created_at,
      sort_order: row.sort_order ?? 0,
    })),
  };
}
