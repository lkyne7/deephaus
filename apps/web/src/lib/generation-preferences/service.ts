import type { SupabaseClient } from "@supabase/supabase-js";
import {
  EMPTY_GENERATION_PREFERENCES,
  generationPreferencesFromRow,
  newDeckSettingsFrom,
  type GenerationPreferences,
  type GenerationPreferencesPatch,
} from "@deephaus/shared";

/**
 * The learner's exam, region and new-deck options (user_study_settings).
 * Before the migration adds the columns, or without a row, everything is
 * unset, so generation behaves as it did before.
 */
export async function loadGenerationPreferences(
  supabase: SupabaseClient,
  userId: string,
): Promise<GenerationPreferences> {
  const { data, error } = await supabase
    .from("user_study_settings")
    .select("target_exam, card_region, new_deck_settings")
    .eq("user_id", userId)
    .maybeSingle();
  if (error || !data) return { ...EMPTY_GENERATION_PREFERENCES };
  return generationPreferencesFromRow(data);
}

export async function saveGenerationPreferences(
  supabase: SupabaseClient,
  userId: string,
  patch: GenerationPreferencesPatch,
): Promise<GenerationPreferences> {
  const row: Record<string, unknown> = { user_id: userId };
  if (patch.targetExam !== undefined) row.target_exam = patch.targetExam;
  if (patch.region !== undefined) row.card_region = patch.region;
  if (patch.newDeckSettings !== undefined) {
    row.new_deck_settings = patch.newDeckSettings === null ? null : newDeckSettingsFrom(patch.newDeckSettings);
  }
  const { error } = await supabase.from("user_study_settings").upsert(row, { onConflict: "user_id" });
  if (error) throw new Error(error.message);
  return loadGenerationPreferences(supabase, userId);
}
