import type { SupabaseClient } from "@supabase/supabase-js";
import { deckDayCounts } from "@deephaus/scheduling";
import { cache } from "react";
import { fetchUserProjects, type UserProjectRow } from "@/lib/data/server-auth";
import { createClient } from "@/lib/supabase/server";
import { settingsFromRecord, resolveEffectiveDeckSettings } from "@/lib/fsrs/settings";
import type { GlobalStudySettings } from "@/lib/fsrs/user-study-settings";
import { loadGlobalStudySettings } from "@/lib/fsrs/user-study-settings";
import { startOfStudyDayIso } from "@/lib/study/day-start";
import {
  countTotalUserCards,
  fetchStateBreakdown,
  type CardStateBreakdown,
} from "@/lib/fsrs/card-counts";
import {
  fetchStudyDeckSummaries,
  type StudyDeckSummaryRow,
} from "@/lib/study/deck-summaries";
import { getStudyDeckOptions } from "@/lib/study/decks";
import {
  fetchCommunitySubscriptionIds,
  fetchPublishedProjectIds,
} from "@/lib/community/deck-origin";

export { fetchCommunitySubscriptionIds, fetchPublishedProjectIds };

export type { CardStateBreakdown };

export type DashboardDeckRow = {
  deck_id: string;
  name: string;
  due: number;
  new: number;
  last_reviewed: string | null;
  total: number;
  /** Cards still new (never studied, not suspended) — used for the progress meter. */
  new_card_count: number;
  /** Cards suspended as a whole, kept out of the meter's "on track". */
  suspended_card_count?: number;
  /** Cards with a review due now (due_count counts each cloze gap). */
  due_card_count?: number;
  /** True when this deck is a community publication the user subscribed to (cloned locally). */
  is_community?: boolean;
  /** True when this deck is published/shared to the community by the user. */
  is_published?: boolean;
  /** Paused decks keep their counts but are left out of the totals. */
  paused?: boolean;
};

export type DashboardMetricsBundle = {
  projects: UserProjectRow[];
  summaries: StudyDeckSummaryRow[];
  totalCards: number;
  stateBreakdown: CardStateBreakdown;
  perDeck: DashboardDeckRow[];
};

export function buildPerDeck(
  projects: UserProjectRow[],
  summaries: StudyDeckSummaryRow[],
  global?: GlobalStudySettings,
  communityIds?: Set<string>,
  publishedIds?: Set<string>,
): DashboardDeckRow[] {
  const byDeck = new Map(summaries.map((s) => [s.project_id, s]));

  return projects.map((deck) => {
    const row = byDeck.get(deck.id);
    const settings = resolveEffectiveDeckSettings(settingsFromRecord(deck.settings), global);
    const counts = row
      ? deckDayCounts(row, settings)
      : { due: 0, new: 0 };

    return {
      deck_id: deck.id,
      name: deck.deck_name || deck.name,
      due: counts.due,
      new: counts.new,
      last_reviewed: row?.last_review ?? null,
      total: row?.card_count ?? 0,
      new_card_count: row?.new_card_count ?? 0,
      ...(row?.suspended_card_count != null ? { suspended_card_count: row.suspended_card_count } : {}),
      ...(row?.due_card_count != null ? { due_card_count: row.due_card_count } : {}),
      is_community: communityIds?.has(deck.id) ?? false,
      is_published: publishedIds?.has(deck.id) ?? false,
      paused: settings.paused === true,
    };
  });
}

export function totalsFromPerDeck(perDeck: DashboardDeckRow[]) {
  let dueNow = 0;
  let newTodayRemaining = 0;
  for (const deck of perDeck) {
    if (deck.paused) continue;
    dueNow += deck.due;
    newTodayRemaining += deck.new;
  }
  return { dueNow, newTodayRemaining };
}

export async function loadDashboardMetricsBundle(
  supabase: SupabaseClient,
  userId: string,
): Promise<DashboardMetricsBundle> {
  const [projects, global] = await Promise.all([
    fetchUserProjects(supabase, userId),
    loadGlobalStudySettings(supabase, userId),
  ]);
  const deckIds = projects.map((p) => p.id);
  const startOfDayIso = startOfStudyDayIso(new Date(), global.dayStartHour, global.timezone);

  const [summaries, totalCards, stateBreakdown, communityIds, publishedIds] =
    await Promise.all([
      fetchStudyDeckSummaries(supabase, userId, startOfDayIso),
      countTotalUserCards(supabase, userId, deckIds),
      fetchStateBreakdown(supabase, userId, deckIds),
      fetchCommunitySubscriptionIds(supabase, userId),
      fetchPublishedProjectIds(supabase, userId),
    ]);

  let perDeck: DashboardDeckRow[];
  if (summaries) {
    perDeck = buildPerDeck(projects, summaries, global, communityIds, publishedIds);
  } else {
    const options = await getStudyDeckOptions(supabase, userId, projects);
    const optionsById = new Map(options.map((o) => [o.id, o]));
    perDeck = projects.map((deck) => ({
      deck_id: deck.id,
      name: deck.deck_name || deck.name,
      due: optionsById.get(deck.id)?.due ?? 0,
      new: optionsById.get(deck.id)?.new ?? 0,
      last_reviewed: null,
      total: 0,
      new_card_count: 0,
      is_community: communityIds.has(deck.id),
      is_published: publishedIds.has(deck.id),
      paused: settingsFromRecord(deck.settings).paused === true,
    }));
  }

  return {
    projects,
    summaries: summaries ?? [],
    totalCards,
    stateBreakdown,
    perDeck,
  };
}

/** Per-request memo — safe inside RSC (uses cookie auth). */
export const loadDashboardMetricsBundleForRequest = cache(
  async (userId: string): Promise<DashboardMetricsBundle> => {
    const supabase = await createClient();
    return loadDashboardMetricsBundle(supabase, userId);
  },
);
