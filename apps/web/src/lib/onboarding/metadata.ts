import { readOnboardingAnswers, type OnboardingAnswers } from "@deephaus/shared";

export { isOnboardingCompleted, readOnboardingAnswers } from "@deephaus/shared";

type UserWithMetadata = { user_metadata?: Record<string, unknown> | null };

/**
 * The answers of an account that went through the current setup (on web or
 * phone), which saves the daily minutes. Null for accounts from before it, so
 * nothing made for new accounts reaches them.
 */
export function currentSetupAnswers(user: UserWithMetadata | null | undefined): OnboardingAnswers | null {
  const onboarding = user?.user_metadata?.onboarding;
  if (!onboarding || typeof onboarding !== "object") return null;
  const minutes = (onboarding as Record<string, unknown>).daily_minutes;
  return typeof minutes === "number" && Number.isFinite(minutes) ? readOnboardingAnswers(user) : null;
}
