import { goalHasDate, type OnboardingAnswers } from "@deephaus/shared";
import { localDateKey } from "@/lib/calendar-month";

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** The exam date given in setup (YYYY-MM-DD), while it is still to come. */
export function setupExamDate(setup: OnboardingAnswers | null | undefined, now = new Date()): string | null {
  if (!setup?.exam_date || !goalHasDate(setup.goal)) return null;
  return setup.exam_date > localDateKey(now) ? setup.exam_date : null;
}

/** The new-exam form, started with a deck and a date when they are known. */
export function newExamHref({ deckId, date }: { deckId?: string | null; date?: string | null }): string {
  const query = new URLSearchParams();
  if (deckId) query.set("deck", deckId);
  if (date) query.set("date", date);
  const search = query.toString();
  return search ? `/exams/new?${search}` : "/exams/new";
}

/** A date from the address: a real calendar day, or nothing. */
export function parseDateParam(value: unknown): string | undefined {
  if (typeof value !== "string" || !DATE_KEY.test(value)) return undefined;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value) ? value : undefined;
}
