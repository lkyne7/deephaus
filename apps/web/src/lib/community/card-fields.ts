import type { PublicationCardContent } from "./types";

/** The fields a published card shares with a learner's copy, compared one by one. */
export const MERGE_FIELDS = [
  "type",
  "front",
  "back",
  "cloze_text",
  "extra",
  "tags",
  "occlusion_data",
  "sort_order",
] as const;

export type MergeField = (typeof MERGE_FIELDS)[number];

/**
 * The fields a learner can make their own. Position follows the deck quietly:
 * a learner's order is never reported as a personal edit.
 */
export const PERSONAL_FIELDS = [
  "type",
  "front",
  "back",
  "cloze_text",
  "extra",
  "tags",
  "occlusion_data",
] as const satisfies readonly MergeField[];

export type PersonalField = (typeof PERSONAL_FIELDS)[number];

const PERSONAL = new Set<string>(PERSONAL_FIELDS);

/** Just the shared fields of a card, with the defaults a database row would have. */
export function cardFields(card: PublicationCardContent): PublicationCardContent {
  return {
    type: card.type,
    front: card.front,
    back: card.back,
    cloze_text: card.cloze_text,
    extra: card.extra,
    occlusion_data: card.occlusion_data ?? null,
    tags: card.tags ?? [],
    sort_order: card.sort_order,
  };
}

/** A field's value in a form two copies can be compared by: empty text is no text. */
function normalized(field: MergeField, value: unknown): string {
  if (field === "tags") return JSON.stringify(Array.isArray(value) ? value : []);
  if (field === "occlusion_data") return JSON.stringify(value ?? null);
  if (field === "sort_order") return String(typeof value === "number" ? value : 0);
  return typeof value === "string" && value !== "" ? value : "";
}

export function sameField(field: MergeField, a: unknown, b: unknown): boolean {
  return normalized(field, a) === normalized(field, b);
}

export function sameCard(a: PublicationCardContent, b: PublicationCardContent): boolean {
  return MERGE_FIELDS.every((field) => sameField(field, a[field], b[field]));
}

/** True when the learner changed any field they can make their own since `base`. */
export function hasPersonalEdits(local: PublicationCardContent, base: PublicationCardContent): boolean {
  return PERSONAL_FIELDS.some((field) => !sameField(field, local[field], base[field]));
}

export type MergeResult = {
  /** What the learner's card should say after the update. */
  fields: PublicationCardContent;
  /** Fields that stay the learner's own because the learner changed them. */
  personal: PersonalField[];
  /** Whether the learner's card has to be written. */
  changed: boolean;
};

/**
 * Bring one card of a learner's copy up to date, field by field.
 *
 * `base` is what the deck said when this card was last synced. A field the
 * learner left as it was takes the deck's new value. A field the learner
 * changed stays theirs, unless the deck now says the same thing (for example
 * because their suggestion was accepted), and is reported as personal. With no
 * base, from a copy made before bases were kept, the deck's card wins, as
 * updates always worked before.
 */
export function mergeCard(
  local: PublicationCardContent,
  base: PublicationCardContent | null | undefined,
  incoming: PublicationCardContent,
): MergeResult {
  const next = cardFields(incoming);
  if (!base) return { fields: next, personal: [], changed: !sameCard(local, next) };

  const fields = { ...next } as Record<MergeField, unknown>;
  const personal: PersonalField[] = [];
  for (const field of MERGE_FIELDS) {
    const mine = local[field];
    if (sameField(field, mine, base[field]) || sameField(field, mine, incoming[field])) continue;
    fields[field] = mine;
    if (PERSONAL.has(field)) personal.push(field as PersonalField);
  }
  const merged = fields as PublicationCardContent;
  return { fields: merged, personal, changed: !sameCard(local, merged) };
}
