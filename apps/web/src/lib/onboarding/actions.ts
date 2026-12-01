"use server";

import { mergeGenerationSettingsPatch } from "@deephaus/shared";
import { formatAuthNetworkError } from "@/lib/auth-errors";
import { createTextSource, runGenerationJob } from "@/lib/jobs/run-generation";
import type { OnboardingDeckResult, OnboardingPreferences } from "@/lib/onboarding/types";
import { createClient } from "@/lib/supabase/server";

type ActionResult<T = void> = { error?: string; ok?: boolean; data?: T };

const GOAL_DECK_LABEL: Record<OnboardingPreferences["goal"], string> = {
  exam: "Exam Prep",
  lang: "Language",
  school: "School Notes",
  cert: "Certification",
  hobby: "Hobby",
  curious: "Getting Started",
};

/** The limits PATCH /api/fsrs/settings puts on new cards per day. */
const MIN_NEW_CARDS_PER_DAY = 0;
const MAX_NEW_CARDS_PER_DAY = 200;

/**
 * The daily goal picked in onboarding becomes the account's new-cards-per-day
 * default, which is what decks on global settings study by. Best effort: a
 * failed write must not keep someone out of the app, and Settings can fix it.
 */
async function applyDailyGoal(
  supabase: Awaited<ReturnType<typeof createClient>>,
  daily: unknown,
): Promise<void> {
  if (typeof daily !== "number" || !Number.isFinite(daily)) return;
  const newCardsPerDay = Math.max(
    MIN_NEW_CARDS_PER_DAY,
    Math.min(MAX_NEW_CARDS_PER_DAY, Math.round(daily)),
  );
  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;
    // Only this column, so other study settings (and their defaults) stay as they are.
    const { error } = await supabase
      .from("user_study_settings")
      .upsert({ user_id: user.id, new_cards_per_day: newCardsPerDay }, { onConflict: "user_id" });
    if (error) console.error("[onboarding] daily goal not saved:", error.message);
  } catch (err) {
    console.error("[onboarding] daily goal not saved:", err instanceof Error ? err.message : err);
  }
}

export async function completeOnboardingAction(
  preferences: OnboardingPreferences,
): Promise<ActionResult> {
  const supabase = await createClient();

  try {
    await applyDailyGoal(supabase, preferences.daily);
    const { error } = await supabase.auth.updateUser({
      data: {
        onboarding_completed: true,
        onboarding: {
          ...preferences,
          completed_at: new Date().toISOString(),
        },
      },
    });
    if (error) return { error: error.message };
    return { ok: true };
  } catch (err) {
    return { error: formatAuthNetworkError(err) };
  }
}

export async function generateOnboardingDeckAction(
  preferences: OnboardingPreferences,
  sourceText: string,
): Promise<ActionResult<OnboardingDeckResult>> {
  const trimmed = sourceText.trim();
  if (!trimmed) return { error: "Paste some text to generate a deck." };

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Not signed in." };

  const deckLabel = GOAL_DECK_LABEL[preferences.goal] ?? "Starter";
  const deckName = `${deckLabel} starter`;
  let createdProjectId: string | null = null;
  // A run that produced nothing would otherwise leave an empty starter deck
  // behind, and another one for every retry.
  const discardEmptyDeck = async () => {
    if (!createdProjectId) return;
    try {
      await supabase.from("projects").delete().eq("id", createdProjectId).eq("user_id", user.id);
    } catch {
      // The deck stays; it can be deleted from the Decks page.
    }
  };

  try {
    const { data: project, error: projectError } = await supabase
      .from("projects")
      .insert({
        user_id: user.id,
        name: deckName,
        deck_name: deckName,
        settings: { cardMix: "both", density: 5 },
      })
      .select("id, deck_name")
      .single();

    if (projectError || !project) {
      return { error: projectError?.message ?? "Could not create deck." };
    }
    createdProjectId = project.id;

    const source = await createTextSource(supabase, project.id, trimmed);
    const { job, cards } = await runGenerationJob(
      supabase,
      source.id,
      mergeGenerationSettingsPatch({ cardMix: "both", detailLevel: "medium" }),
    );

    if (job.status === "failed") {
      await discardEmptyDeck();
      return { error: job.error ?? "Generation failed." };
    }

    const first = cards[0];
    if (!first) {
      await discardEmptyDeck();
      return { error: "No cards were generated. Try pasting more text." };
    }

    return {
      ok: true,
      data: {
        projectId: project.id,
        deckName: project.deck_name ?? deckName,
        cardCount: cards.length,
        firstCard: {
          id: first.id,
          type: first.type,
          front: first.front,
          back: first.back,
          clozeText: first.cloze_text,
        },
      },
    };
  } catch (err) {
    await discardEmptyDeck();
    return { error: formatAuthNetworkError(err) };
  }
}
