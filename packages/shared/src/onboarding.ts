/**
 * The first-run setup shared by web and phone: what a new learner is asked,
 * and how their answers become study settings.
 *
 * The daily question is asked in minutes, not cards. A new card is cheap on
 * the day it is learned and expensive later: each one keeps coming back for
 * months, so "20 cards a day" that takes ten minutes in the first week takes
 * close to an hour by the third month. Settings still store new cards per
 * day; this module turns a time budget into that number so the busy days of
 * month three still fit.
 */

export type OnboardingGoal = "exam" | "cert" | "school" | "lang" | "hobby" | "curious";

export const ONBOARDING_GOALS: ReadonlyArray<{
  id: OnboardingGoal;
  label: string;
  hint: string;
}> = [
  { id: "exam", label: "An exam", hint: "MCAT, bar, finals" },
  { id: "cert", label: "A certification", hint: "AWS, PMP, CFA" },
  { id: "school", label: "Keeping up at school", hint: "Lectures and slides" },
  { id: "lang", label: "A language", hint: "Vocabulary, grammar" },
  { id: "hobby", label: "A hobby", hint: "Chess, birds, wine" },
  { id: "curious", label: "Just curious", hint: "Show me around" },
];

/** Goals that come with a date, so setup asks for it and makes an exam. */
export function goalHasDate(goal: OnboardingGoal): boolean {
  return goal === "exam" || goal === "cert";
}

export const ONBOARDING_MINUTE_OPTIONS = [10, 20, 30, 45, 60] as const;
export const DEFAULT_ONBOARDING_MINUTES = 20;

/**
 * Minutes a day that one new card a day costs once a deck has settled
 * (about three months in), at 90% desired retention and 20 seconds a
 * review (the exam planner's default). Measured with the deck simulator in
 * apps/web/src/lib/fsrs/simulator.ts; a test there keeps this honest.
 */
export const MINUTES_PER_DAILY_NEW_CARD = 2.5;

/**
 * Daily time as a share of the settled (month-three) load, from the same
 * simulation. Reviews pile up for months before they level off.
 */
export const WORKLOAD_RAMP: ReadonlyArray<{ id: "week" | "month" | "quarter"; label: string; share: number }> = [
  { id: "week", label: "This week", share: 0.2 },
  { id: "month", label: "In a month", share: 0.52 },
  { id: "quarter", label: "In three months", share: 1 },
];

const MIN_NEW_PER_DAY = 2;
const MAX_NEW_PER_DAY = 200;

/** New cards a day that fit a daily time budget once reviews have built up. */
export function newCardsForMinutes(minutes: number): number {
  if (!Number.isFinite(minutes) || minutes <= 0) return MIN_NEW_PER_DAY;
  return Math.max(
    MIN_NEW_PER_DAY,
    Math.min(MAX_NEW_PER_DAY, Math.round(minutes / MINUTES_PER_DAILY_NEW_CARD)),
  );
}

/** Roughly how many minutes a day a time budget turns into as the deck grows. */
export function workloadRamp(minutes: number): Array<{ id: string; label: string; minutes: number; share: number }> {
  const settled = newCardsForMinutes(minutes) * MINUTES_PER_DAILY_NEW_CARD;
  return WORKLOAD_RAMP.map((step) => ({
    id: step.id,
    label: step.label,
    share: step.share,
    minutes: Math.max(1, Math.round(settled * step.share)),
  }));
}

/** Cards in the first session: short enough to end on a win. */
export const FIRST_SESSION_CARDS = 5;

/** A sample to study when the learner has nothing to hand, matched to the goal. */
export const ONBOARDING_SAMPLES: Record<OnboardingGoal, { title: string; text: string }> = {
  exam: {
    title: "The heart's electrical system",
    text: "The heart's electrical system starts at the sinoatrial (SA) node, the body's natural pacemaker. It fires impulses that travel through the atria, making them contract and push blood into the ventricles. The atrioventricular (AV) node briefly delays the signal so the atria can finish emptying. The impulse then passes down the bundle of His, splits into the left and right bundle branches, and spreads through the Purkinje fibers, which make the ventricles contract from the apex upward. If the SA node fails, the AV node can take over at a slower rate of about 40 to 60 beats a minute.",
  },
  cert: {
    title: "Core cloud computing terms",
    text: "Cloud providers group data centers into regions, and each region holds several availability zones: separate data centers with their own power and networking, so one can fail without taking down the others. Running an application in more than one availability zone makes it highly available. Elasticity means adding or removing capacity automatically as demand changes, while scalability is the ability to handle more load by adding resources. In the shared responsibility model, the provider secures the physical infrastructure and the customer secures their own data, identities and configuration.",
  },
  school: {
    title: "Photosynthesis",
    text: "Photosynthesis is how plants, algae and some bacteria turn light energy into chemical energy. It happens in chloroplasts, which contain the green pigment chlorophyll. In the light-dependent reactions, on the thylakoid membranes, light splits water, releasing oxygen and producing ATP and NADPH. In the Calvin cycle, in the stroma, the plant uses that ATP and NADPH to fix carbon dioxide into a three-carbon sugar, which it builds into glucose. Overall, six molecules of carbon dioxide and six of water make one molecule of glucose and six of oxygen.",
  },
  lang: {
    title: "Everyday Spanish",
    text: "Useful Spanish for a first conversation: hola means hello, buenos días means good morning, and buenas noches means good evening or good night. ¿Cómo estás? is how are you, said to a friend; ¿Cómo está usted? is the polite form. Muy bien, gracias means very well, thanks. Me llamo Ana means my name is Ana, and mucho gusto means nice to meet you. Por favor means please, de nada means you're welcome, and lo siento means I'm sorry. ¿Dónde está el baño? asks where the bathroom is.",
  },
  hobby: {
    title: "Chess opening principles",
    text: "Good chess openings follow a few principles. Control the center early, usually by moving the king's or queen's pawn two squares, because pieces in the center reach more squares. Develop knights before bishops, since knights take longer to reach useful squares. Avoid moving the same piece twice in the opening unless you must. Castle early to move the king to safety and connect the rooks. Don't bring the queen out too soon, where the opponent can chase it with minor pieces and gain time.",
  },
  curious: {
    title: "How memory works",
    text: "Memories fade along a forgetting curve: without review, most new information is lost within days. Each time you successfully recall something, the memory becomes more stable and fades more slowly, so the next review can wait longer. This is spaced repetition. Recalling an answer strengthens memory far more than rereading it, an effect called the testing effect. Reviews are most useful when recall has become a little difficult but is still possible. Sleep between study sessions helps consolidate what was learned.",
  },
};

/** What setup saves on the account, under user_metadata.onboarding. */
export interface OnboardingAnswers {
  goal: OnboardingGoal;
  /** Daily time budget the new-cards setting was worked out from. */
  daily_minutes: number;
  /** Exam date picked during setup (YYYY-MM-DD), when there was one. */
  exam_date?: string | null;
}

/** Analytics event names for setup, the same on web and phone. */
export const ONBOARDING_EVENTS = {
  stepViewed: "onboarding_step_viewed",
  answered: "onboarding_answered",
  skipped: "onboarding_skipped",
  sourcePicked: "onboarding_source_picked",
  completed: "onboarding_completed",
  firstReviewSaved: "first_review_saved",
  reminderOptIn: "reminder_opt_in",
  tourStarted: "product_tour_started",
  tourCompleted: "product_tour_completed",
  tourSkipped: "product_tour_skipped",
} as const;

// Onboarding shipped on July 4, 2026. Accounts created before then cannot have
// the completion flag unless they were later forced through the new flow.
const ONBOARDING_ROLLOUT_AT = Date.parse("2026-07-04T22:42:02Z");

type UserWithMetadata = {
  created_at?: string | null;
  user_metadata?: Record<string, unknown> | null;
};

/** Whether an account has been through setup (on any device). */
export function isOnboardingCompleted(user: UserWithMetadata | null | undefined): boolean {
  if (!user) return false;

  const completionFlag = user.user_metadata?.onboarding_completed;
  if (typeof completionFlag === "boolean") return completionFlag;

  const createdAt = user.created_at ? Date.parse(user.created_at) : Number.NaN;
  return Number.isFinite(createdAt) && createdAt < ONBOARDING_ROLLOUT_AT;
}

const GOAL_IDS = new Set<string>(ONBOARDING_GOALS.map((goal) => goal.id));

/** The answers saved by setup, or null for accounts that skipped it. */
export function readOnboardingAnswers(user: UserWithMetadata | null | undefined): OnboardingAnswers | null {
  const raw = user?.user_metadata?.onboarding;
  if (!raw || typeof raw !== "object") return null;
  const saved = raw as Record<string, unknown>;
  const goal = typeof saved.goal === "string" && GOAL_IDS.has(saved.goal) ? (saved.goal as OnboardingGoal) : "curious";
  const minutes =
    typeof saved.daily_minutes === "number" && Number.isFinite(saved.daily_minutes)
      ? saved.daily_minutes
      : DEFAULT_ONBOARDING_MINUTES;
  const examDate =
    typeof saved.exam_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(saved.exam_date) ? saved.exam_date : null;
  return { goal, daily_minutes: minutes, exam_date: examDate };
}

/**
 * The exam setup makes once the first deck exists: that deck, the date picked,
 * the default 90% target, and the daily time as its cap. `examAt` is the
 * exam's instant (a date-only exam's usual hour in the learner's zone).
 */
export function onboardingExamBody(input: {
  deckId: string;
  deckName: string;
  examAt: string;
  timezone: string;
  minutes: number;
}): {
  name: string;
  exam_at: string;
  timezone: string;
  has_time: false;
  target_recall: number;
  daily_minutes_cap: number;
  deck_ids: string[];
} {
  return {
    name: input.deckName.trim().slice(0, 120) || "My exam",
    exam_at: input.examAt,
    timezone: input.timezone,
    has_time: false,
    target_recall: 0.9,
    daily_minutes_cap: Math.max(1, Math.min(720, Math.round(input.minutes))),
    deck_ids: [input.deckId],
  };
}
