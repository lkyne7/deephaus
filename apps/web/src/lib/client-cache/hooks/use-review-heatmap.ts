"use client";

import { reviewHeatmapKey } from "@/lib/client-cache/keys";
import { useSWRWithLastAnswer } from "@/lib/client-cache/last-answer";
import type { ReviewHeatmapData } from "@/lib/fsrs/stats";

/** One year of activity, for the whole account or a single deck. */
export function useReviewHeatmap(year: number, deckId?: string | null) {
  // Only the whole-account year is kept between visits (Home and Insights open on it).
  return useSWRWithLastAnswer<ReviewHeatmapData>(reviewHeatmapKey(year, deckId), {
    remember: !deckId,
  });
}
