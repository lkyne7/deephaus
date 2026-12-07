import { MAX_CLOZE_DELETIONS } from "@deephaus/shared";

/** Deletions a card can hold (c1–c99), each its own study card. */
export const MAX_CLOZE_ID = MAX_CLOZE_DELETIONS;

export const CLOZE_IDS = Array.from(
  { length: MAX_CLOZE_ID },
  (_, index) => `c${index + 1}`,
) as readonly string[];

export type ClozeId = (typeof CLOZE_IDS)[number];

export function clozeNumber(id: string): number {
  const n = Number.parseInt(String(id).replace(/^c/i, ""), 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/** The colours repeat every nine numbers: c10 looks like c1, c11 like c2. */
export const CLOZE_TONES = 9;

export function clozeTone(id: string): number {
  const n = Math.min(Math.max(clozeNumber(id), 1), MAX_CLOZE_ID);
  return ((n - 1) % CLOZE_TONES) + 1;
}

export function clozeClassName(id: string): string {
  return `dh-cloze dh-cloze--c${clozeTone(id)}`;
}

export function isValidClozeId(id: string): id is ClozeId {
  return CLOZE_IDS.includes(id as ClozeId);
}
