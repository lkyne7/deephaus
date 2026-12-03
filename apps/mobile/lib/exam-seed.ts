import type { ExamDetailDto } from "@deephaus/api-client";

/**
 * An exam the server just made, handed from the create form to the exam's
 * page. The replica gets the exam at its next sync, which waits while writes
 * are queued, so a page reading locally would say "Exam not found" for an
 * exam that was created a moment ago.
 */

/** Long enough for the page to open; after that the exam is read as any other. */
const SEED_TTL_MS = 60_000;

let seed: { detail: ExamDetailDto; at: number } | null = null;

export function seedExamDetail(detail: ExamDetailDto, now = Date.now()): void {
  seed = { detail, at: now };
}

/** The exam just made, if `examId` is the one. */
export function seededExamDetail(examId: string, now = Date.now()): ExamDetailDto | null {
  if (!seed || seed.detail.exam.id !== examId) return null;
  if (now - seed.at > SEED_TTL_MS) {
    seed = null;
    return null;
  }
  return seed.detail;
}
