import { normalizeGeneratedTags, MAX_CLOZE_DELETIONS } from "@deephaus/shared";
import { normalizeClozeText } from "./generate.js";

/**
 * Rules for applying a model's edit to an existing card. The Create agent's
 * tools run every proposed change through `sanitizeEditedCard`, which keeps
 * the card type fixed, keeps at least one deletion on cloze cards, and so on.
 */

export type EditableCardType = "basic" | "cloze" | "image-occlusion";

export interface EditableCard {
  id: string;
  type: EditableCardType;
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  tags: string[];
}

/** Fields the model may return for a card. All optional/nullable. */
export interface EditedCardPatch {
  id: string;
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  tags: string[] | null;
}

/** Fields that may change on a card as a result of an assistant edit. */
export interface SanitizedCardUpdate {
  front?: string | null;
  back?: string | null;
  cloze_text?: string | null;
  extra?: string | null;
  tags?: string[];
}

const MAX_FIELD_LENGTH = 10_000;

function cleanField(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_FIELD_LENGTH ? trimmed.slice(0, MAX_FIELD_LENGTH) : trimmed;
}

function sameText(a: string | null, b: string | null): boolean {
  return (a ?? "").trim() === (b ?? "").trim();
}

function sameTags(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((tag, i) => tag === b[i]);
}

const MAX_TAGS = 20;

/**
 * Build the new tag list from a model patch. Tags the card already had are
 * kept verbatim (including hierarchical `A::B` tags the user chose), while
 * newly added tags go through `normalizeGeneratedTags` so they stay topical.
 */
function mergeEditedTags(originalTags: string[], patchTags: string[]): string[] {
  const existing = new Set(originalTags.map((tag) => tag.trim()));
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (tag: string) => {
    const key = tag.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(tag);
  };
  for (const raw of patchTags) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (existing.has(trimmed)) {
      push(trimmed);
      continue;
    }
    for (const tag of normalizeGeneratedTags([trimmed])) push(tag);
  }
  return out.slice(0, MAX_TAGS);
}

/**
 * Validate a model patch against the original card. Returns only the fields
 * that legitimately changed, or `null` when the patch is invalid or a no-op.
 * Card type is immutable, so only fields valid for the original type are kept.
 */
export function sanitizeEditedCard(
  original: EditableCard,
  patch: EditedCardPatch,
): SanitizedCardUpdate | null {
  if (patch.id !== original.id) return null;

  const update: SanitizedCardUpdate = {};

  if (patch.tags !== null && patch.tags !== undefined) {
    const tags = mergeEditedTags(original.tags, patch.tags);
    if (!sameTags(tags, original.tags)) update.tags = tags;
  }

  if (original.type === "basic") {
    const front = cleanField(patch.front);
    const back = cleanField(patch.back);
    // A basic card needs both a prompt and an answer; emptying either is invalid.
    if (patch.front !== null && front === null) return null;
    if (patch.back !== null && back === null && (original.back ?? "").trim()) return null;
    if (front !== null && !sameText(front, original.front)) update.front = front;
    if (back !== null && !sameText(back, original.back)) update.back = back;
  } else if (original.type === "cloze") {
    if (patch.cloze_text !== null) {
      const clozeText = normalizeClozeText(patch.cloze_text ?? "");
      const clozeNumbers = [...clozeText.matchAll(/\{\{c(\d+)::/g)].map((m) => Number(m[1]));
      if (!clozeText || clozeNumbers.length === 0 || Math.max(...clozeNumbers) > MAX_CLOZE_DELETIONS) {
        return null;
      }
      if (!sameText(clozeText, original.cloze_text)) update.cloze_text = clozeText;
    }
    if (patch.extra !== null) {
      // An explicit empty string clears the extra field; null leaves it alone.
      const extra = cleanField(patch.extra);
      if (!sameText(extra, original.extra)) update.extra = extra;
    }
  } else {
    // image-occlusion: only the title/prompt and tags are editable.
    const front = cleanField(patch.front);
    if (front !== null && !sameText(front, original.front)) update.front = front;
  }

  return Object.keys(update).length > 0 ? update : null;
}
