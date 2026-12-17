"use server";

import { goalHasDate, newCardsForMinutes, targetExamSchema, type OnboardingAnswers } from "@deephaus/shared";
import { formatAuthNetworkError } from "@/lib/auth-errors";
import type { ProductTourOutcome } from "@/lib/onboarding/product-tour";
import type { OnboardingPreferences } from "@/lib/onboarding/types";
import { createClient } from "@/lib/supabase/server";

type ActionResult<T = void> = { error?: string; ok?: boolean; data?: T };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The daily time picked in onboarding becomes the account's new-cards-per-day
 * default, which is what decks on global settings study by. Best effort: a
 * failed write must not keep someone out of the app, and Settings can fix it.
 */
async function applyDailyMinutes(
  supabase: Awaited<ReturnType<typeof createClient>>,
  minutes: unknown,
): Promise<void> {
  if (typeof minutes !== "number" || !Number.isFinite(minutes)) return;
  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;
    // Only this column, so other study settings (and their defaults) stay as they are.
    const { error } = await supabase
      .from("user_study_settings")
      .upsert({ user_id: user.id, new_cards_per_day: newCardsForMinutes(minutes) }, { onConflict: "user_id" });
    if (error) console.error("[onboarding] daily minutes not saved:", error.message);
  } catch (err) {
    console.error("[onboarding] daily minutes not saved:", err instanceof Error ? err.message : err);
  }
}

/**
 * The exam picked for the "An exam" goal becomes the account's exam in
 * Settings → Card generation. Best effort, like the daily minutes.
 */
async function applyTargetExam(
  supabase: Awaited<ReturnType<typeof createClient>>,
  preferences: OnboardingPreferences,
): Promise<void> {
  const exam = preferences.goal === "exam" ? targetExamSchema.safeParse(preferences.targetExam).data : undefined;
  if (!exam) return;
  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;
    const { error } = await supabase
      .from("user_study_settings")
      .upsert({ user_id: user.id, target_exam: exam }, { onConflict: "user_id" });
    if (error) console.error("[onboarding] exam not saved:", error.message);
  } catch (err) {
    console.error("[onboarding] exam not saved:", err instanceof Error ? err.message : err);
  }
}

/** The answers as saved on the account: the same shape the phone saves. */
export async function onboardingAnswersFor(preferences: OnboardingPreferences): Promise<OnboardingAnswers> {
  const examDate =
    goalHasDate(preferences.goal) && preferences.examDate && DATE_RE.test(preferences.examDate)
      ? preferences.examDate
      : null;
  return {
    goal: preferences.goal,
    daily_minutes: Math.round(preferences.minutes),
    exam_date: examDate,
  };
}

export async function completeOnboardingAction(
  preferences: OnboardingPreferences,
): Promise<ActionResult> {
  const supabase = await createClient();

  try {
    await applyDailyMinutes(supabase, preferences.minutes);
    await applyTargetExam(supabase, preferences);
    const answers = await onboardingAnswersFor(preferences);
    const { error } = await supabase.auth.updateUser({
      data: {
        onboarding_completed: true,
        onboarding: {
          ...answers,
          platform: "web",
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

/**
 * Records that the account has seen the product tour, finished or skipped, so
 * it does not start on its own again on any browser. A separate top-level key:
 * updateUser merges top-level metadata, so the setup answers stay as they are.
 */
export async function finishProductTourAction(outcome: ProductTourOutcome): Promise<ActionResult> {
  const supabase = await createClient();
  try {
    const { error } = await supabase.auth.updateUser({
      data: {
        product_tour: {
          status: outcome === "completed" ? "completed" : "skipped",
          at: new Date().toISOString(),
          platform: "web",
        },
      },
    });
    if (error) return { error: error.message };
    return { ok: true };
  } catch (err) {
    return { error: formatAuthNetworkError(err) };
  }
}
