import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * What setup keeps on this phone: whether the first card's coach has been
 * seen, and the exam setup made for its first deck, so the first session's
 * plan can show that exam's forecast.
 */

const COACH_KEY = "dekki.onboarding.coach-seen";
const EXAM_KEY = "dekki.onboarding.exam";

export async function coachSeen(): Promise<boolean> {
  return (await AsyncStorage.getItem(COACH_KEY).catch(() => null)) === "1";
}

export function markCoachSeen(): void {
  void AsyncStorage.setItem(COACH_KEY, "1").catch(() => undefined);
}

export type OnboardingExam = { deckId: string; examId: string };

export function saveOnboardingExam(exam: OnboardingExam): void {
  void AsyncStorage.setItem(EXAM_KEY, JSON.stringify(exam)).catch(() => undefined);
}

/** The exam setup made for this deck, if it made one. */
export async function onboardingExamFor(deckId: string): Promise<string | null> {
  const raw = await AsyncStorage.getItem(EXAM_KEY).catch(() => null);
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Partial<OnboardingExam>;
    return saved.deckId === deckId && typeof saved.examId === "string" ? saved.examId : null;
  } catch {
    return null;
  }
}
