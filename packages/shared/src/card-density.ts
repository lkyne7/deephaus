import { DETAIL_LEVEL_CARDS_PER_1K } from "./card-labels.js";
import type { DetailLevel } from "./schemas.js";

/**
 * How many times the usual cards-per-1,000-words rate a piece of dense
 * material can get. Bounds what a run costs: lecture slides are nearly all
 * bullets, and a card for each one would be ten times the usual count.
 */
export const DENSE_CARD_SCALE_MAX = 3;

/**
 * A row of facts is treated as this many words of prose when working out how
 * many cards a text should get: at the High detail level (10 cards per 1,000
 * words) that is one card per row, at Medium one for every two.
 */
const WORDS_PER_FACT_ROW = 100;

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

/**
 * How much more than the usual rate this text should get: 1 for prose, up to
 * DENSE_CARD_SCALE_MAX for text that is mostly rows of facts.
 */
export function cardDensityScale(text: string | null | undefined): number {
  const words = wordCount(text ?? "");
  if (words === 0) return 1;
  const scale = (countFactRows(text!) * WORDS_PER_FACT_ROW) / words;
  return Math.min(DENSE_CARD_SCALE_MAX, Math.max(1, scale));
}

/**
 * Cards to aim for from a piece of source text at a detail level (not
 * rounded): the words-based rate, raised for dense material.
 */
export function cardTargetForText(text: string | null | undefined, detailLevel: DetailLevel): number {
  return (wordCount(text ?? "") / 1000) * DETAIL_LEVEL_CARDS_PER_1K[detailLevel] * cardDensityScale(text);
}
