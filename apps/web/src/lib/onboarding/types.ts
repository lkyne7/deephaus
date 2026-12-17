import type { OnboardingGoal, TargetExam } from "@deephaus/shared";

export type { OnboardingGoal };

/** The questions asked before the app opens. What to study is asked by Home itself. */
export type OnboardingStepId = "welcome" | "goal" | "minutes";

export type OnboardingPreferences = {
  goal: OnboardingGoal;
  /** Daily time budget; new cards a day are worked out from it. */
  minutes: number;
  /** The exam's date (YYYY-MM-DD) for goals that have one, when known. */
  examDate: string | null;
  /** Which exam, for the "An exam" goal, when it is one Dekki writes medical cards for. */
  targetExam?: TargetExam | null;
};

export const ONBOARDING_STEPS: OnboardingStepId[] = ["welcome", "goal", "minutes"];

/** Steps that show progress in the top bar. */
export const ONBOARDING_TRACKED_STEPS: OnboardingStepId[] = ["goal", "minutes"];

/** Steps the user can skip forward from. */
export const ONBOARDING_OPTIONAL_STEPS = new Set<OnboardingStepId>(["goal", "minutes"]);

/** Where setup sends someone once the questions are answered. */
export const AFTER_SETUP_PATH = "/dashboard";
