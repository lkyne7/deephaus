import {
  EXAM_DATE_ONLY_HOUR,
  FIRST_SESSION_CARDS,
  goalHasDate,
  isOnboardingCompleted,
  newCardsForMinutes,
  type OnboardingAnswers,
  type OnboardingGoal,
} from "@deephaus/shared";

/**
 * The phone's first-run setup, the parts with no screen: where a signed-in
 * person goes, the answers as saved on the account, the exam's date, and when
 * the first session can start. The screens are app/onboarding.tsx and the
 * first session's plan in components/study/first-session-plan.tsx.
 */

type SignedInUser = Parameters<typeof isOnboardingCompleted>[0];

/** Where a signed-in person lands: setup once per account, then Home. */
export function signedInHref(user: SignedInUser): "/home" | "/onboarding" {
  return isOnboardingCompleted(user) ? "/home" : "/onboarding";
}

/** A day as YYYY-MM-DD in the phone's own zone, as setup saves the exam date. */
export function localDateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** The local day back from YYYY-MM-DD, at midnight. Null for anything else. */
export function dateFromKey(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * A date-only exam's instant: its usual hour on that day in the phone's zone,
 * the same rule as Exams' own screen, rounded to the minute.
 */
export function examInstant(dateKey: string): string | null {
  const day = dateFromKey(dateKey);
  if (!day) return null;
  day.setHours(EXAM_DATE_ONLY_HOUR, 0, 0, 0);
  return new Date(Math.floor(day.getTime() / 60_000) * 60_000).toISOString();
}

/** The date the picker starts on: four weeks out. */
export function defaultExamDate(now = new Date()): Date {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  date.setDate(date.getDate() + 28);
  return date;
}

/** What setup saves under user_metadata, the same shape the web saves. */
export function onboardingMetadata(input: {
  goal: OnboardingGoal;
  minutes: number;
  /** The picked date, or null for "Not sure yet" and goals without one. */
  examDate: string | null;
  platform: "ios" | "android";
  now?: Date;
}): {
  onboarding_completed: true;
  onboarding: OnboardingAnswers & { platform: "ios" | "android"; completed_at: string };
} {
  const examDate =
    goalHasDate(input.goal) && input.examDate && dateFromKey(input.examDate) ? input.examDate : null;
  return {
    onboarding_completed: true,
    onboarding: {
      goal: input.goal,
      daily_minutes: Math.round(input.minutes),
      exam_date: examDate,
      platform: input.platform,
      completed_at: (input.now ?? new Date()).toISOString(),
    },
  };
}

/**
 * The first session's queue options. A small time budget can give fewer new
 * cards a day than the first session asks for, so it raises today's limit to
 * the first session's size; otherwise the deck's own limit stands.
 */
export function firstSessionNewLimit(minutes: number): number | null {
  return newCardsForMinutes(minutes) < FIRST_SESSION_CARDS ? FIRST_SESSION_CARDS : null;
}

type WritingTask = { status: "running" | "ready" | "failed"; cardsAdded?: number };

/**
 * Whether the first session can start: once it has its five cards, or when
 * the run has ended with fewer (a short paste), as long as there is one.
 */
export function canStartFirstSession(task: WritingTask | null | undefined): boolean {
  if (!task) return false;
  const cards = task.cardsAdded ?? 0;
  if (cards >= FIRST_SESSION_CARDS) return true;
  // A run that ended early (stopped, or failed part way) still has its cards.
  return task.status !== "running" && cards > 0;
}

/** The writing screen's status line. */
export function writingStatus(
  task: (WritingTask & { phase?: string; error?: string | null }) | null | undefined,
): string {
  if (!task) return "Starting…";
  const cards = task.cardsAdded ?? 0;
  if (task.status === "failed") {
    return cards > 0 ? `Stopped after ${cardWord(cards)}` : "Those cards couldn't be written";
  }
  if (task.status === "ready") {
    if (cards === 0) return "No cards came out of that";
    return cards === 1 ? "1 card ready" : `All ${cardWord(cards)} ready`;
  }
  if (cards > 0) return `Writing the rest · ${cardWord(cards)} ready`;
  if (task.phase === "uploading") return "Uploading";
  if (task.phase === "extracting" || task.phase === "chunking") return "Reading it";
  return "Writing your cards";
}

function cardWord(cards: number): string {
  return `${cards.toLocaleString("en-US")} card${cards === 1 ? "" : "s"}`;
}

/** How the grades read while cards are written, the same lines as the web. */
export const GRADE_LINES = [
  { id: "again", label: "Again", line: "You didn't get it. It comes back in a minute, then tomorrow." },
  { id: "hard", label: "Hard", line: "You got it, with a struggle. A shorter wait than Good." },
  { id: "good", label: "Good", line: "You got it. Most of your answers should be this one." },
  { id: "easy", label: "Easy", line: "Instant, no effort. The longest wait, so save it for sure things." },
] as const;

export const GRADING_TIP =
  "Be honest rather than kind to yourself: a card you mark Good too early is the one you forget on the day.";

export const FIRST_CARD_COACH =
  "Did you get it before you looked? Again if not, Good if you did. Swipe right for Good, left for Again.";
