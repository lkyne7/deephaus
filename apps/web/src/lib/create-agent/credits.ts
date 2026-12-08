import { creditsForCards, QUALITY_LEVEL_CREDITS_PER_CARD, type QualityLevel } from "@deephaus/shared";

/** Credits held while a card-assistant message runs; the charge never exceeds it. */
export const AGENT_TURN_CREDIT_HOLD = 5;

/**
 * Two credits per message (a conductor turn reads the whole conversation and
 * deck summary), plus one for every 10 cards it tagged, deleted, or changed
 * with text the person gave, capped at the hold. Cards the card writer
 * writes or rewrites, and generation runs, are charged on their own.
 */
export function agentTurnCredits(changedCards: number): number {
  return Math.min(AGENT_TURN_CREDIT_HOLD, 2 + Math.ceil(Math.max(0, changedCards) / 10));
}

/**
 * Rewriting a card costs this share of writing a new one: the writer reads the
 * card and returns a few changed fields, and most rewrites are small.
 */
export const REWRITE_RATE_FACTOR = 0.5;

/** Credits for cards the card writer writes, at the quality level's per-card rate. */
export function writeCredits(cards: number, level: QualityLevel): number {
  return creditsForCards(cards, level);
}

/** Credits for cards the card writer rewrites. */
export function rewriteCredits(cards: number, level: QualityLevel): number {
  if (cards <= 0) return 0;
  return Math.ceil(cards * QUALITY_LEVEL_CREDITS_PER_CARD[level] * REWRITE_RATE_FACTOR);
}

/**
 * Checking a card costs this share of writing one: the writer reads it (and
 * its source passage) and returns a short verdict, not new card text.
 */
export const AUDIT_RATE_FACTOR = 0.2;

/** Credits for cards the card writer checks in an audit. */
export function auditCredits(cards: number, level: QualityLevel): number {
  if (cards <= 0) return 0;
  return Math.ceil(cards * QUALITY_LEVEL_CREDITS_PER_CARD[level] * AUDIT_RATE_FACTOR);
}

/**
 * Reading one stretch of a source for terms, exam topics, tables or worked
 * examples costs about what writing two cards does.
 */
export const SCAN_CARDS_PER_WINDOW = 2;

/** Credits for scanning `windows` stretches of a source. */
export function scanCredits(windows: number, level: QualityLevel): number {
  if (windows <= 0) return 0;
  return Math.ceil(windows * SCAN_CARDS_PER_WINDOW * QUALITY_LEVEL_CREDITS_PER_CARD[level]);
}

/** Credits for judging syllabus objectives against the deck: a short verdict each, like a card check. */
export function coverageCredits(objectives: number, level: QualityLevel): number {
  return auditCredits(objectives, level);
}

/**
 * Filing a card under a tag costs this share of writing one: the model reads
 * a line of the card and answers with a number.
 */
export const CLASSIFY_RATE_FACTOR = 0.05;

/** Credits for filing cards under tags (or study levels), plus planning the tree when asked. */
export function classifyCredits(cards: number, level: QualityLevel): number {
  if (cards <= 0) return 0;
  return Math.ceil(cards * QUALITY_LEVEL_CREDITS_PER_CARD[level] * CLASSIFY_RATE_FACTOR);
}

/** Credits for proposing a tag tree from a sample of the deck. */
export function tagTreeCredits(level: QualityLevel): number {
  return scanCredits(1, level);
}

/**
 * Drawing one picture for a card costs about what writing four Medium cards
 * does (a low-quality square image from the image model, about 1¢). Pictures
 * found in the deck's sources or on Wikimedia Commons cost nothing extra.
 */
export const IMAGE_GENERATION_CREDITS = 4;

/** Credits for drawing `images` pictures. */
export function imageCredits(images: number): number {
  return Math.max(0, images) * IMAGE_GENERATION_CREDITS;
}
