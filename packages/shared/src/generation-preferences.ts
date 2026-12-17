/**
 * Card-generation preferences that belong to the learner, not to one deck:
 * the exam they are preparing for, where they train, and the options a new
 * deck starts with. Stored on the account (user_study_settings) so every
 * device and browser shares them; Settings → Card generation edits them.
 *
 * A deck can still name its own exam (a Step 2 deck beside Step 1 decks), so
 * the deck's exam wins over the account's. Region left the deck's options:
 * where someone trains does not change between decks, so the account's region
 * wins, and a region saved on a deck before it moved here is only a fallback.
 */
import { z } from "zod";
import {
  cardRegionSchema,
  parseGenerationSettings,
  targetExamSchema,
  type CardRegion,
  type GenerationSettings,
  type TargetExam,
} from "./schemas.js";

/** The generation options a new deck starts with, in the deck-settings shape. */
export type NewDeckSettings = Pick<
  GenerationSettings,
  | "cardTypes"
  | "autoImageOcclusion"
  | "clozeHints"
  | "clozeOneByOne"
  | "autoTags"
  | "detailLevel"
  | "extraDetail"
  | "qualityLevel"
  | "focusPreset"
>;

export interface GenerationPreferences {
  /** The exam every deck is made for unless it names its own; null for none. */
  targetExam: TargetExam | null;
  /** Units, drug names and spelling; null to follow each source. */
  region: CardRegion | null;
  /** What a new deck starts with; null until the learner saves some. */
  newDeckSettings: NewDeckSettings | null;
}

export const EMPTY_GENERATION_PREFERENCES: GenerationPreferences = {
  targetExam: null,
  region: null,
  newDeckSettings: null,
};

/** The new-deck fields of any deck settings, normalized. */
export function newDeckSettingsFrom(raw: unknown): NewDeckSettings {
  const parsed = parseGenerationSettings(raw ?? {});
  return {
    cardTypes: parsed.cardTypes,
    autoImageOcclusion: parsed.autoImageOcclusion,
    clozeHints: parsed.clozeHints,
    clozeOneByOne: parsed.clozeOneByOne,
    autoTags: parsed.autoTags,
    detailLevel: parsed.detailLevel,
    extraDetail: parsed.extraDetail,
    qualityLevel: parsed.qualityLevel,
    ...(parsed.focusPreset ? { focusPreset: parsed.focusPreset } : {}),
  };
}

/** A user_study_settings row's preference columns. Unknown values read as unset. */
export function generationPreferencesFromRow(
  row: { target_exam?: unknown; card_region?: unknown; new_deck_settings?: unknown } | null | undefined,
): GenerationPreferences {
  if (!row) return { ...EMPTY_GENERATION_PREFERENCES };
  const stored = row.new_deck_settings;
  return {
    targetExam: targetExamSchema.safeParse(row.target_exam).data ?? null,
    region: cardRegionSchema.safeParse(row.card_region).data ?? null,
    newDeckSettings:
      stored && typeof stored === "object" && !Array.isArray(stored) ? newDeckSettingsFrom(stored) : null,
  };
}

/** PATCH body: each field optional; null clears it. */
export const generationPreferencesPatchSchema = z
  .object({
    targetExam: targetExamSchema.nullable().optional(),
    region: cardRegionSchema.nullable().optional(),
    newDeckSettings: z.record(z.string(), z.unknown()).nullable().optional(),
  })
  .strict();
export type GenerationPreferencesPatch = z.infer<typeof generationPreferencesPatchSchema>;

/**
 * The exam and region a run writes for: the deck's exam over the account's,
 * the account's region over a deck's older one.
 */
export function learnerFor(
  deck: { targetExam?: TargetExam | null; region?: CardRegion | null },
  account: Pick<GenerationPreferences, "targetExam" | "region"> | null | undefined,
): { targetExam: TargetExam | null; region: CardRegion | null } {
  return {
    targetExam: deck.targetExam ?? account?.targetExam ?? null,
    region: account?.region ?? deck.region ?? null,
  };
}

/** Deck settings with the learner's exam and region filled in for a run. */
export function withLearner<T extends { targetExam?: TargetExam | null; region?: CardRegion | null }>(
  settings: T,
  account: Pick<GenerationPreferences, "targetExam" | "region"> | null | undefined,
): T {
  const learner = learnerFor(settings, account);
  return {
    ...settings,
    targetExam: learner.targetExam ?? undefined,
    region: learner.region ?? undefined,
  };
}
