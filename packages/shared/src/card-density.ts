import { DETAIL_LEVEL_CARDS_PER_1K } from "./card-labels.js";
import { looksLikeMedicine } from "./medical-material.js";
import type { DetailChoice } from "./schemas.js";

/**
 * How many times the usual cards-per-1,000-words rate a piece of dense
 * material can get. Bounds what a run costs: lecture slides are nearly all
 * bullets, and a card for each one would be ten times the usual count.
 */
export const DENSE_CARD_SCALE_MAX = 3;

/**
 * The same bound at Extra high. High already asks for a card per row of facts
 * at its bound; Extra high starts from four times the rate, and the full scale
 * would ask for four cards per row.
 */
export const EXTRA_DETAIL_DENSE_SCALE_MAX = 1.5;

/**
 * A row of facts is treated as this many words of prose when working out how
 * many cards a text should get: at the High detail level (10 cards per 1,000
 * words) that is one card per row, at Medium one for every two.
 */
const WORDS_PER_FACT_ROW = 100;

/**
 * The least that medical text gets, prose included. A page of a clinical
 * textbook or protocol states far more that is examined, or acted on, than its
 * length suggests: graders found 12 to 20 such points in 700 words, where the
 * usual rate gives about four cards at Medium.
 */
export const MEDICAL_CARD_SCALE = 1.5;

const TABLE_RULE = /^\|?[\s:|-]+\|[\s:|-]*$/;
const LIST_ROW = /^(?:[-*•–]|\d{1,2}[.)]|\(?[a-z0-9]{1,2}\))\s+\S/;
const LABELLED_ROW = /^[^.:]{2,60}(?::| [—–-] | = )\s*\S/;
const EQUATION = /->|→|⇌|<=>|=/;

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * Rows that each state a fact of their own: list items, table rows, one-line
 * "term: meaning" entries and short equations. Prose has few; revision notes,
 * reaction sheets, vocabulary lists and slides are mostly these.
 */
export function countFactRows(text: string): number {
  let rows = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || TABLE_RULE.test(line)) continue;
    const words = wordCount(line);
    if ((line.match(/\|/g) ?? []).length >= 2) rows += 1;
    // A two-word bullet is a label, not something to ask about.
    else if (LIST_ROW.test(line)) rows += words >= 4 ? 1 : 0;
    else if (words <= 40 && LABELLED_ROW.test(line)) rows += 1;
    else if (words <= 25 && EQUATION.test(line)) rows += 1;
  }
  return rows;
}

/** How far rows of facts alone raise the rate: 1 for prose, up to DENSE_CARD_SCALE_MAX. */
export function factRowScale(text: string | null | undefined): number {
  const words = wordCount(text ?? "");
  if (words === 0) return 1;
  const scale = (countFactRows(text!) * WORDS_PER_FACT_ROW) / words;
  return Math.min(DENSE_CARD_SCALE_MAX, Math.max(1, scale));
}

/**
 * How much more than the usual rate this text should get: 1 for prose
 * (MEDICAL_CARD_SCALE if it is medical), up to DENSE_CARD_SCALE_MAX for text
 * that is mostly rows of facts.
 */
export function cardDensityScale(text: string | null | undefined): number {
  const rows = factRowScale(text);
  return rows < MEDICAL_CARD_SCALE && looksLikeMedicine(text) ? MEDICAL_CARD_SCALE : rows;
}

/** Cards per 1,000 words of this text at a detail level: the usual rate, raised for dense material. */
export function cardsPer1kWords(text: string | null | undefined, detail: DetailChoice): number {
  const scale = cardDensityScale(text);
  return DETAIL_LEVEL_CARDS_PER_1K[detail] * (detail === "extra" ? Math.min(EXTRA_DETAIL_DENSE_SCALE_MAX, scale) : scale);
}

/** Cards to aim for from a piece of source text at a detail level (not rounded). */
export function cardTargetForText(text: string | null | undefined, detail: DetailChoice): number {
  return (wordCount(text ?? "") / 1000) * cardsPer1kWords(text, detail);
}
