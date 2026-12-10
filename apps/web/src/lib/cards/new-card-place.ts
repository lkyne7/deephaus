import type { SupabaseClient } from "@supabase/supabase-js";
import type { NewCardPlacement } from "@deephaus/shared";
import { loadDeckSettings } from "@/lib/fsrs/settings";

/**
 * Where a deck's next cards go. Study takes new cards lowest `sort_order`
 * first, so the end is after the deck's highest and the start before its lowest.
 */
export type NewCardPlace = {
  placement: NewCardPlacement;
  /** The deck's highest (end) or lowest (start) position; null for an empty deck. */
  edge: number | null;
};

/** The deck's "Add new cards" setting (its own, or the study default) and the position it starts from. */
export async function newCardPlace(
  supabase: SupabaseClient,
  projectId: string,
  userId: string | undefined,
  /** Put the cards here whatever the setting says. */
  fixed?: NewCardPlacement,
): Promise<NewCardPlace> {
  const placement =
    fixed ?? (await loadDeckSettings(supabase, projectId, userId)).reviewOrder.newCardPlacement;
  const { data } = await supabase
    .from("cards")
    .select("sort_order, generation_jobs!inner(sources!inner(project_id))")
    .eq("generation_jobs.sources.project_id", projectId)
    .order("sort_order", { ascending: placement === "start" })
    .limit(1)
    .maybeSingle();
  return { placement, edge: (data as { sort_order?: number } | null)?.sort_order ?? null };
}

/** The first of `count` positions in a row for cards added at `place`. */
export function firstNewPosition(place: NewCardPlace, count: number): number {
  if (place.edge === null) return 0;
  return place.placement === "start" ? place.edge - count : place.edge + 1;
}
